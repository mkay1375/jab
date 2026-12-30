//! Column definitions and task placement are local board state. Custom columns
//! also set the existing indexed "later" flag so deferred tasks stay visible
//! across days and reuse the auto-resolution exclusions for On Hold.
use crate::{
    board::{enabled_profile, text, Board},
    lifecycle::cancel,
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const CATALOG: &str = "columns";
const BUILTINS: [(&str, &str); 3] = [
    ("open", "Open"),
    ("later", "On Hold"),
    ("resolved", "Resolved"),
];

#[derive(Deserialize, Serialize, PartialEq)]
pub struct Column {
    pub id: String,
    pub(crate) name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
}

#[derive(Deserialize)]
struct Assignment {
    id: String,
    from: String,
    to: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    columns: Vec<Column>,
    previous_columns: Vec<Column>,
    delete_to: Option<String>,
    #[serde(default)]
    assignments: Vec<Assignment>,
}

pub fn custom_id(id: &str) -> bool {
    id.len() <= 80
        && id.strip_prefix("custom-").is_some_and(|suffix| {
            !suffix.is_empty()
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn validate(columns: &[Column]) -> Result<()> {
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for c in columns {
        ensure!(ids.insert(c.id.as_str()), "Duplicate column ID.");
        let name = c.name.split_whitespace().collect::<Vec<_>>().join(" ");
        ensure!(
            !name.is_empty() && !c.name.contains('\0') && c.name.encode_utf16().count() <= 40,
            "Enter a column name of 1 to 40 characters."
        );
        ensure!(
            names.insert(name.to_lowercase()),
            "This column name is already in use."
        );
        if let Some((_, builtin)) = BUILTINS.iter().find(|(id, _)| *id == c.id) {
            ensure!(
                c.name == *builtin && c.color.is_none(),
                "Cannot edit built-in columns."
            );
        } else {
            ensure!(custom_id(&c.id), "Invalid column ID.");
            ensure!(
                matches!(
                    c.color.as_deref(),
                    Some(
                        "Amber"
                            | "Coral"
                            | "Rose"
                            | "Violet"
                            | "Indigo"
                            | "Blue"
                            | "Teal"
                            | "Slate"
                    )
                ),
                "Choose a column color."
            );
        }
    }
    ensure!(
        BUILTINS.iter().all(|(id, _)| ids.contains(id)),
        "Cannot delete built-in columns."
    );
    Ok(())
}

pub fn place(task: &mut Value, to: &str) {
    task["manualDone"] = json!(to == "resolved");
    task["later"] = json!(to != "resolved" && to != "open");
    task["reopened"] = json!(to != "resolved");
    if custom_id(to) {
        task["columnId"] = json!(to);
    } else if let Some(map) = task.as_object_mut() {
        map.remove("columnId");
    }
    cancel(task);
}

#[derive(Default)]
pub struct Changes {
    pub checks: Vec<String>,
    pub moved_task_ids: Option<Vec<String>>,
}

impl Board {
    pub fn columns(&self) -> Result<Vec<Column>> {
        let saved = self.store.setting(CATALOG)?;
        if saved.is_null() {
            return Ok(BUILTINS
                .into_iter()
                .map(|(id, name)| Column {
                    id: id.into(),
                    name: name.into(),
                    color: None,
                })
                .collect());
        }
        let columns: Vec<Column> = serde_json::from_value(saved)?;
        validate(&columns)?;
        Ok(columns)
    }

    pub(crate) fn task_column<'a>(&self, t: &'a Value) -> &'a str {
        if t["manualDone"] == true
            || t["autoResolve"]["state"] == "resolved"
            || (self.settings.resolve_pulls
                && t["codexGenerated"] != true
                && !t["columnId"].is_string()
                && t["pullState"] == "merged"
                && t["reopened"] != true
                && t["autoResolve"]["state"] != "pending")
        {
            "resolved"
        } else if let Some(id) = t["columnId"].as_str() {
            id
        } else if t["later"] == true {
            "later"
        } else {
            "open"
        }
    }

    fn relocate(&self, old: &Value, to: &str, checks: &mut Vec<String>) -> Result<()> {
        let mut task = old.clone();
        place(&mut task, to);
        crate::board::record_edit(&mut task, false);
        if self.write(old, task)? {
            checks.push(text(&old["id"]).to_owned());
        }
        Ok(())
    }

    pub fn change_columns(&self, change: Change) -> Result<Changes> {
        let tx = self.store.db.unchecked_transaction()?;
        let prior = self.columns()?;
        ensure!(
            prior == change.previous_columns,
            "Conflict: columns changed. Try again."
        );
        validate(&change.columns)?;
        let ids: HashSet<_> = change.columns.iter().map(|c| c.id.as_str()).collect();
        let mut changes = Changes::default();
        let mut assigned = HashSet::new();
        for assignment in &change.assignments {
            ensure!(
                assigned.insert(&assignment.id) && ids.contains(assignment.to.as_str()),
                "Invalid column assignment."
            );
            let old = self
                .store
                .row(&assignment.id)?
                .context("Task was not found.")?;
            // Keep local monitor cards editable even after revocation. Codex
            // still requires an enabled instance except when undoing deletion.
            if crate::harnesses::kind(&old) == "codex"
                && prior.iter().any(|c| c.id == assignment.to)
            {
                enabled_profile(&self.profiles, &old["instanceId"])?;
            }
            ensure!(
                self.task_column(&old) == assignment.from,
                "Conflict: task moved. Try again."
            );
            self.relocate(&old, &assignment.to, &mut changes.checks)?;
        }
        let removed: HashSet<_> = prior
            .iter()
            .map(|c| c.id.as_str())
            .filter(|id| !ids.contains(id))
            .collect();
        if !removed.is_empty() {
            let to = change
                .delete_to
                .as_deref()
                .context("Choose a destination.")?;
            ensure!(to != "resolved" && ids.contains(to), "Invalid destination.");
            // Include tasks outside loaded history and disabled profiles.
            let mut moved = vec![];
            for old in self.store.tasks()? {
                if removed.contains(text(&old["columnId"])) {
                    self.relocate(&old, to, &mut changes.checks)?;
                    moved.push(text(&old["id"]).to_owned());
                }
            }
            changes.moved_task_ids = Some(moved);
            let mut layout = self.store.setting("column-layout")?;
            if let Some(collapsed) = layout["collapsedColumns"].as_array_mut() {
                let len = collapsed.len();
                collapsed.retain(|id| !removed.contains(text(id)));
                if collapsed.len() != len {
                    self.layout(&layout)?;
                }
            }
        }
        if prior != change.columns {
            self.store.save_setting(CATALOG, &json!(change.columns))?;
        }
        tx.commit()?;
        Ok(changes)
    }
}
