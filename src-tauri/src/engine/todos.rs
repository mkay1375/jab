use super::*;
use crate::{
    board::drafts::{destination, Draft, Status},
    platform::handoff,
};
use serde::Deserialize;
use std::path::Path;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum TodoChange {
    Save {
        id: String,
        title: String,
        instance_id: String,
        cwd: String,
        prompt: String,
        #[serde(default)]
        note: String,
    },
    Delete {
        id: String,
    },
    Send {
        id: String,
    },
    Wake {
        id: String,
    },
}

// The only native operations permitted by this flow. In tests these are
// substituted with deterministic functions that never access live profiles.
pub(super) struct Handoff {
    prepare: fn(&[Value], &Value, &str) -> Result<()>,
    prepare_wake: fn(&[Value], &Value) -> Result<()>,
    create: fn(&Value, &str, &str) -> Result<String>,
    queue: fn(&Value, &str, &str, &str, &str) -> Result<()>,
    wake: fn(&Value, &str) -> Result<()>,
}

pub(super) const DESKTOP: Handoff = Handoff {
    prepare: handoff::prepare,
    prepare_wake: handoff::prepare_wake,
    create: handoff::create,
    queue: handoff::queue,
    wake: handoff::wake,
};

fn valid(s: &str, max: usize) -> bool {
    !s.contains('\0') && s.encode_utf16().count() <= max
}

impl Engine {
    pub(super) fn todo(&self, change: TodoChange, desktop: &Handoff) -> Result<Value> {
        let mut b = self.lock();
        match change {
            TodoChange::Save {
                id,
                title,
                instance_id,
                cwd,
                prompt,
                note,
            } => {
                let key = Uuid::parse_str(&id)?;
                ensure!(
                    key.to_string() == id && key.get_version_num() == 4,
                    "Invalid Todo ID."
                );
                ensure!(
                    b.store.row(&id)?.is_none()
                        && Draft::load(&b, &id)?.is_none_or(|d| d.status == Status::Draft),
                    "Conflict: this Todo can no longer be edited."
                );
                let title = title.trim();
                ensure!(
                    !title.is_empty() && valid(title, 240),
                    "Enter a title up to 240 characters."
                );
                ensure!(
                    !prompt.trim().is_empty() && valid(&prompt, 32000),
                    "Enter a prompt up to 32000 characters."
                );
                ensure!(valid(&note, 4000), "Notes must be at most 4000 characters.");
                let p = profile(&b.profiles, &json!(instance_id))?;
                ensure!(
                    valid(&cwd, 4096)
                        && if p["distro"].is_string() {
                            cwd.starts_with('/')
                        } else {
                            Path::new(&cwd).is_absolute()
                        },
                    "Choose an absolute project folder."
                );
                Draft {
                    id,
                    title: title.into(),
                    instance_id,
                    cwd,
                    note: note.trim().into(),
                    target: destination(p),
                    status: Status::Draft,
                    thread_id: None,
                    started_at: None,
                    error: None,
                }
                .save(&b, &prompt)?;
            }
            TodoChange::Delete { id } => {
                let draft = Draft::find(&b, &id)?;
                ensure!(
                    draft.status != Status::Sending,
                    "Conflict: this Todo is being sent."
                );
                // Deleting a local draft never cancels a submission in Codex.
                draft.remove(&b)?;
            }
            TodoChange::Send { id } => {
                drop(b);
                return self.handoff(&id, false, desktop);
            }
            TodoChange::Wake { id } => {
                drop(b);
                return self.handoff(&id, true, desktop);
            }
        }
        self.publish(&mut b);
        b.snapshot()
    }

    fn handoff(&self, id: &str, wake_only: bool, desktop: &Handoff) -> Result<Value> {
        let mut b = self.lock();
        let mut d = Draft::find(&b, id)?;
        let p = d.profile(&b)?.clone();
        let profiles = b.profiles.clone();
        let mut outcome = d.status;
        let prompt = if wake_only {
            ensure!(
                matches!(d.status, Status::Queued | Status::Uncertain) && d.thread_id.is_some(),
                "Conflict: no pending chat to wake."
            );
            None
        } else {
            ensure!(
                d.status == Status::Draft && d.thread_id.is_none(),
                "Conflict: this Todo has already been submitted."
            );
            Some(d.prompt(&b)?)
        };

        // This reservation also prevents profile changes during external I/O.
        // No process needs the board's mutex or a SQLite transaction held open.
        d.status = Status::Sending;
        d.error = None;
        d.persist(&b)?;
        self.publish(&mut b);
        drop(b);
        let result = (|| -> Result<()> {
            if let Some(prompt) = prompt {
                (desktop.prepare)(&profiles, &p, &d.cwd)?;
                d.started_at = Some(now() / 1000);
                let thread = (desktop.create)(&p, &d.cwd, &d.title)?;
                {
                    let b = self.lock();
                    ensure!(
                        b.store
                            .task_id(&environment(&p), &d.instance_id, &thread)?
                            .is_none()
                            && !b
                                .drafts()?
                                .iter()
                                .any(|other| other.instance_id == d.instance_id
                                    && other.thread_id.as_ref() == Some(&thread)),
                        "This chat is already linked. Check Codex before trying again."
                    );
                    // Keep the native ID durable *before* attempting to queue.
                    // A missing acknowledgement can never authorize a resend.
                    d.thread_id = Some(thread.clone());
                    d.persist(&b)?;
                }
                outcome = Status::Uncertain;
                (desktop.queue)(&p, &d.cwd, &thread, &d.id, &prompt)?;
                outcome = Status::Queued;
            } else {
                (desktop.prepare_wake)(&profiles, &p)?;
            }
            (desktop.wake)(&p, d.thread_id.as_deref().context("Missing chat ID.")?)
        })();

        let mut b = self.lock();
        if outcome == Status::Draft {
            d.thread_id = None;
            d.started_at = None;
        }
        d.status = outcome;
        d.error = result.err().map(|e| e.to_string());
        d.persist(&b)?;
        self.publish(&mut b);
        self.refresh();
        b.snapshot()
    }
}

#[cfg(test)]
mod tests;
