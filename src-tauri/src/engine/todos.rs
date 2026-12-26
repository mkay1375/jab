use super::*;
use crate::{
    board::drafts::{Draft, Status},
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
        #[serde(default)]
        title: String,
        instance_id: String,
        #[serde(default)]
        model: String,
        #[serde(default)]
        reasoning: String,
        cwd: String,
        #[serde(default)]
        browsed: bool,
        #[serde(default)]
        skills: Vec<drafts::Skill>,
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
    Queue {
        id: String,
    },
    Wake {
        id: String,
    },
    Open {
        id: String,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Operation {
    Start,
    Queue,
    Wake,
    Open,
}

fn initial_title(prompt: &str) -> String {
    let words = prompt
        .split_whitespace()
        .take(7)
        .collect::<Vec<_>>()
        .join(" ");
    use unicode_segmentation::UnicodeSegmentation;
    let title = words.graphemes(true).take(60).collect::<String>();
    // A single grapheme can exceed the normal title limit.
    title.chars().take(120).collect()
}

type Queue = fn(&Value, &str, &str, &str, Vec<Value>, handoff::Reserve) -> Result<()>;

// The only native operations permitted by this flow. In tests these are
// substituted with deterministic functions that never access live profiles.
pub(super) struct Handoff {
    improve_title: fn(Arc<Engine>, Draft, String, String, String),
    skills: fn(&Value, &str, bool) -> Result<Vec<Value>>,
    prepare: fn(&[Value], &Value, &str, bool) -> Result<()>,
    require_empty: fn(&Value, &str, &str) -> Result<()>,
    prepare_wake: fn(&[Value], &Value) -> Result<()>,
    create: fn(&Value, &str, &str, &str, &str, handoff::Created) -> Result<String>,
    queue: Queue,
    wake: fn(&Value, &str) -> Result<()>,
    open: fn(&Value, &str) -> Result<()>,
}

pub(super) const DESKTOP: Handoff = Handoff {
    #[cfg(any(target_os = "macos", windows))]
    improve_title,
    #[cfg(not(any(target_os = "macos", windows)))]
    improve_title: |_, _, _, _, _| {},
    skills: platform::skills,
    prepare: handoff::prepare,
    prepare_wake: handoff::prepare_wake,
    require_empty: handoff::require_empty,
    create: handoff::create,
    queue: handoff::queue,
    wake: handoff::wake,
    open: handoff::open,
};

fn valid(s: &str, max: usize) -> bool {
    !s.contains('\0') && s.encode_utf16().count() <= max
}

pub(super) fn check_folder(b: &Board, id: &str, p: &Value, cwd: &str) -> Result<()> {
    let picked = drafts::PickedFolder::new(id, p, cwd);
    let unchanged = Draft::load(b, id)?.is_some_and(|d| {
        d.browsed
            && p["id"] == d.instance_id
            && d.cwd == cwd
            && d.target == picked.target
            && d.project == picked.project
    });
    ensure!(
        p["distro"].is_null()
            && Path::new(cwd).is_dir()
            && (unchanged || b.picked_folder.as_ref() == Some(&picked)),
        "Select this folder again with Browse folder."
    );
    Ok(())
}

impl Engine {
    pub(super) fn todo(self: &Arc<Self>, change: TodoChange, desktop: &Handoff) -> Result<Value> {
        let mut b = self.lock();
        match change {
            TodoChange::Save {
                id,
                title,
                instance_id,
                model,
                reasoning,
                cwd,
                browsed,
                skills,
                prompt,
                note,
            } => {
                let key = Uuid::parse_str(&id)?;
                ensure!(
                    key.to_string() == id && key.get_version_num() == 4,
                    "Invalid Todo ID."
                );
                let previous = Draft::load(&b, &id)?;
                ensure!(
                    !b.active_handoffs.contains_key(&id)
                        && b.store.row(&id)?.is_none()
                        && previous.as_ref().is_none_or(|d| d.status == Status::Draft),
                    "Conflict: this Todo can no longer be edited."
                );
                ensure!(
                    model.is_empty() || crate::briefing::valid_model(&model),
                    "Invalid model ID."
                );
                ensure!(
                    crate::briefing::valid_effort(&reasoning),
                    "Invalid reasoning effort."
                );
                let title = title.trim();
                ensure!(valid(title, 240), "Enter a title up to 240 characters.");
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
                let picked = drafts::PickedFolder::new(&id, p, &cwd);
                if browsed {
                    check_folder(&b, &id, p, &cwd)?;
                }
                ensure!(
                    skills.len() <= 50
                        && skills.iter().enumerate().all(|(i, s)| {
                            !s.name.trim().is_empty()
                                && valid(&s.name, 256)
                                && valid(&s.path, 4096)
                                && Path::new(&s.path).is_absolute()
                                && !skills[..i].iter().any(|other| other.path == s.path)
                        }),
                    "Invalid Todo skills."
                );
                Draft {
                    skills,
                    browsed,
                    id,
                    title: title.into(),
                    saved_at: Some(now()),
                    preview: title.is_empty().then(|| drafts::preview(&prompt)),
                    instance_id,
                    model,
                    reasoning,
                    project: picked.project,
                    cwd,
                    note: note.trim().into(),
                    target: picked.target,
                    status: Status::Draft,
                    thread_id: None,
                    error: None,
                }
                .save(&b, &prompt)?;
                b.picked_folder = None;
            }
            TodoChange::Delete { id } => {
                let draft = Draft::find(&b, &id)?;
                ensure!(
                    !b.active_handoffs.contains_key(&id),
                    "Conflict: this Todo is being sent."
                );
                // Deleting a local draft never cancels a submission in Codex.
                draft.remove(&b)?;
            }
            TodoChange::Send { id } => {
                drop(b);
                return self.handoff(&id, Operation::Start, desktop);
            }
            TodoChange::Queue { id } => {
                drop(b);
                return self.handoff(&id, Operation::Queue, desktop);
            }
            TodoChange::Wake { id } => {
                drop(b);
                return self.handoff(&id, Operation::Wake, desktop);
            }
            TodoChange::Open { id } => {
                drop(b);
                return self.handoff(&id, Operation::Open, desktop);
            }
        }
        self.publish(&mut b);
        b.snapshot()
    }

    fn record_thread(&self, id: &str, attempt: Uuid, thread: &str) -> Result<()> {
        let b = self.lock();
        // A timed-out helper must never modify a later attempt.
        ensure!(
            b.active_handoffs.get(id) == Some(&attempt),
            "Todo start expired."
        );
        let mut d = Draft::find(&b, id)?;
        let p = d.profile(&b)?;
        ensure!(
            d.status == Status::Draft
                && d.thread_id.is_none()
                && b.store
                    .task_id(&environment(p), &d.instance_id, thread)?
                    .is_none()
                && !b
                    .drafts()?
                    .iter()
                    .any(|other| other.instance_id == d.instance_id
                        && other.thread_id.as_deref() == Some(thread)),
            "This chat is already linked. Check Codex before trying again."
        );
        // Persist the native ID as soon as thread/start replies. Naming or
        // shutting down the creator can still fail before a queue attempt.
        d.status = Status::Created;
        d.thread_id = Some(thread.into());
        d.error = None;
        d.persist(&b)
    }

    fn handoff(self: &Arc<Self>, id: &str, op: Operation, desktop: &Handoff) -> Result<Value> {
        let mut b = self.lock();
        let d = Draft::find(&b, id)?;
        ensure!(
            !b.active_handoffs.contains_key(id),
            "Conflict: this Todo is being sent."
        );
        let p = d.profile(&b)?.clone();
        let profiles = b.profiles.clone();
        let prompt = if matches!(op, Operation::Open | Operation::Wake) {
            ensure!(
                (matches!(d.status, Status::Queued | Status::Uncertain)
                    || (op == Operation::Open && d.status == Status::Review))
                    && d.thread_id.is_some(),
                "Conflict: this chat is no longer pending."
            );
            None
        } else {
            ensure!(
                matches!(
                    (op, d.status, d.thread_id.is_some()),
                    (Operation::Start, Status::Draft, false)
                        | (Operation::Queue, Status::Created, true)
                ),
                "Conflict: this Todo changed. Check its current status."
            );
            Some(d.prompt(&b)?)
        };

        // Don't persist a busy flag. The last durable state always describes
        // the next safe action even if the final write fails or JAB quits.
        let attempt = Uuid::new_v4();
        b.active_handoffs.insert(id.to_owned(), attempt);
        self.publish(&mut b);
        drop(b);
        let mut queued = false;
        let mut suggestion = None;
        let result = (|| -> Result<()> {
            let thread = if let Some(prompt) = prompt {
                (desktop.prepare)(&profiles, &p, &d.cwd, d.browsed)?;
                let mut input = vec![json!({"type":"text","text":prompt})];
                if !d.skills.is_empty() {
                    let available = (desktop.skills)(&p, &d.cwd, d.browsed)?;
                    for skill in &d.skills {
                        ensure!(available.iter().any(|s| s["name"] == skill.name && s["path"] == skill.path),
                            "A selected skill is no longer available. Restore it or remove it from the draft.");
                        input.push(json!({"type":"skill","name":skill.name,"path":skill.path}));
                    }
                }
                d.profile(&self.lock())?;
                let title = if d.title.is_empty() {
                    initial_title(&prompt)
                } else {
                    d.title.clone()
                };
                let thread = if let Some(thread) = &d.thread_id {
                    thread.clone()
                } else {
                    let engine = self.clone();
                    let key = id.to_owned();
                    (desktop.create)(
                        &p,
                        &d.cwd,
                        &title,
                        &d.model,
                        &d.reasoning,
                        Arc::new(move |thread| engine.record_thread(&key, attempt, thread)),
                    )?
                };
                let engine = self.clone();
                let key = id.to_owned();
                let expected = thread.clone();
                let require_empty = desktop.require_empty;
                let (profile, cwd) = (p.clone(), d.cwd.clone());
                let reserve = Box::new(move || {
                    // A fresh chat is already visible to other clients during
                    // creator shutdown. Check both new and recovered threads.
                    require_empty(&profile, &cwd, &expected)?;
                    let b = engine.lock();
                    ensure!(
                        b.active_handoffs.get(&key) == Some(&attempt),
                        "Todo start expired."
                    );
                    let mut created = Draft::find(&b, &key)?;
                    let current = created.profile(&b)?;
                    ensure!(
                        b.store
                            .task_id(&environment(current), &created.instance_id, &expected)?
                            .is_none(),
                        "This chat is already linked. Check Codex before trying again."
                    );
                    ensure!(
                        created.status == Status::Created
                            && created.thread_id.as_ref() == Some(&expected),
                        "Conflict: the new chat could not be verified."
                    );
                    created.status = Status::Uncertain;
                    created.error = None;
                    created.persist(&b)
                });
                (desktop.queue)(&p, &d.cwd, &thread, &d.id, input, reserve)?;
                queued = true;
                // A restart while waking Desktop must retain the receipt.
                let b = self.lock();
                let mut delivered = Draft::find(&b, id)?;
                delivered.status = Status::Queued;
                delivered.persist(&b)?;
                if d.title.is_empty() {
                    suggestion = Some((thread.clone(), title, prompt.chars().take(1200).collect()));
                }
                thread
            } else {
                (desktop.prepare_wake)(&profiles, &p)?;
                d.thread_id.clone().context("Missing chat ID.")?
            };
            d.profile(&self.lock())?;
            if op == Operation::Open {
                (desktop.open)(&p, &thread)
            } else {
                (desktop.wake)(&p, &thread)
            }
        })();

        let mut b = self.lock();
        b.active_handoffs.remove(id);
        if op == Operation::Open {
            self.publish(&mut b);
            self.refresh();
            result?;
            return b.snapshot();
        }
        let saved = Draft::find(&b, id).and_then(|mut latest| {
            if queued {
                latest.status = Status::Queued;
            }
            let error = result.err();
            // Older helpers could exit without ever persisting an untitled
            // thread. Only release the ID before a queue attempt, and require
            // another explicit Start action to create a replacement.
            if latest.status == Status::Created
                && latest.title.is_empty()
                && error
                    .as_ref()
                    .is_some_and(|e| e.is::<platform::MissingTodoThread>())
            {
                latest.thread_id = None;
                latest.status = Status::Draft;
            }
            latest.error = error.map(|e| e.to_string());
            latest.persist(&b)
        });
        self.publish(&mut b);
        self.refresh();
        saved?;
        let snapshot = b.snapshot();
        drop(b);
        if let Some((thread, title, prompt)) = suggestion {
            (desktop.improve_title)(self.clone(), d, thread, title, prompt);
        }
        snapshot
    }
}

#[cfg(any(target_os = "macos", windows))]
fn improve_title(
    engine: Arc<Engine>,
    draft: Draft,
    thread: String,
    initial: String,
    prompt: String,
) {
    // Naming is best effort. Never retry a submission or delay Desktop wake.
    let _ = thread::Builder::new()
        .name("todo-title".into())
        .spawn(move || {
            let current = || -> Result<Value> {
                let b = engine.lock();
                let profile = draft.profile(&b)?;
                if let Some(row) = b.store.row(&draft.id)? {
                    ensure!(
                        row["threadId"] == thread
                            && row["instanceId"] == draft.instance_id
                            && row["customTitle"].is_null(),
                        "Task changed"
                    );
                } else {
                    let pending = Draft::find(&b, &draft.id)?;
                    ensure!(
                        pending.thread_id.as_ref() == Some(&thread)
                            && pending.status == Status::Queued,
                        "Todo changed"
                    );
                }
                Ok(profile.clone())
            };
            let Ok(cli) = handoff::verified_cli() else {
                return;
            };
            if handoff::titles::improve(&cli, &draft.cwd, &thread, &initial, &prompt, current)
                .is_ok()
            {
                engine.refresh();
            }
        });
}

#[cfg(test)]
mod tests;
