//! The board owns one tag catalog. Assignments live with the task's local
//! metadata so they follow the same stable identity as notes and custom titles.
use crate::board::Board;
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

const CATALOG: &str = "task-tags";

#[derive(Deserialize, Serialize)]
pub struct Tag {
    id: String,
    name: String,
    color: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Create {
        task_id: String,
        name: String,
        color: String,
    },
    Update {
        id: String,
        name: String,
        color: String,
    },
    Delete {
        id: String,
    },
    Assign {
        task_id: String,
        id: String,
        assigned: bool,
    },
}

fn validated(tags: &[Tag], id: String, name: String, color: String) -> Result<Tag> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    ensure!(
        !name.is_empty() && name.encode_utf16().count() <= 32 && !name.contains('\0'),
        "Enter a tag name of 1 to 32 characters."
    );
    let key = name.to_lowercase();
    ensure!(
        key != "untagged"
            && !tags
                .iter()
                .any(|tag| tag.id != id && tag.name.to_lowercase() == key),
        "This tag name is already in use."
    );
    ensure!(
        matches!(
            color.as_str(),
            "Red" | "Amber" | "Green" | "Teal" | "Blue" | "Violet" | "Pink" | "Gray"
        ),
        "Choose a tag color."
    );
    Ok(Tag { id, name, color })
}

impl Board {
    pub fn tags(&self) -> Result<Vec<Tag>> {
        let saved = self.store.setting(CATALOG)?;
        Ok(serde_json::from_value::<Option<Vec<Tag>>>(saved)?.unwrap_or_default())
    }

    fn set_tag(&self, task_id: &str, id: &str, assigned: bool) -> Result<()> {
        let mut task = self.store.row(task_id)?.context("Task was not found.")?;
        if task["tagIds"].is_null() {
            task["tagIds"] = json!([]);
        }
        let ids = task["tagIds"]
            .as_array_mut()
            .context("Invalid task tags.")?;
        if ids.iter().any(|value| value == id) == assigned {
            return Ok(());
        }
        if assigned {
            ids.push(json!(id));
        } else {
            ids.retain(|value| value != id);
        }
        self.store.put(&task)
    }

    pub fn change_tag(&self, change: Change) -> Result<()> {
        let tx = self.store.db.unchecked_transaction()?;
        let mut tags = self.tags()?;
        match change {
            Change::Create {
                task_id,
                name,
                color,
            } => {
                let tag = validated(&tags, Uuid::new_v4().to_string(), name, color)?;
                self.set_tag(&task_id, &tag.id, true)?;
                tags.push(tag);
            }
            Change::Assign {
                task_id,
                id,
                assigned,
            } => {
                ensure!(tags.iter().any(|tag| tag.id == id), "Tag was not found.");
                self.set_tag(&task_id, &id, assigned)?;
                return Ok(tx.commit()?);
            }
            Change::Update { id, name, color } => {
                let pos = tags
                    .iter()
                    .position(|tag| tag.id == id)
                    .context("Tag was not found.")?;
                tags[pos] = validated(&tags, id, name, color)?;
            }
            Change::Delete { id } => {
                let pos = tags
                    .iter()
                    .position(|tag| tag.id == id)
                    .context("Tag was not found.")?;
                tags.remove(pos);
                // Include unloaded history and tasks from disabled profiles.
                let mut query = tx.prepare(
                    "SELECT id FROM tasks WHERE ?1 IN (SELECT value FROM json_each(payload, '$.tagIds'))"
                )?;
                let affected = query
                    .query_map([&id], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                for task_id in affected {
                    self.set_tag(&task_id, &id, false)?;
                }
            }
        }
        self.store.save_setting(CATALOG, &json!(tags))?;
        tx.commit()?;
        Ok(())
    }
}
