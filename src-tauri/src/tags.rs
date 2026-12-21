//! The board owns one tag catalog. Assignments live with the task's local
//! metadata so they follow the same stable identity as notes and custom titles.
use crate::board::Board;
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

const CATALOG: &str = "task-tags";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotTag {
    #[serde(flatten)]
    tag: Tag,
    task_count: usize,
    overlaps: HashMap<String, usize>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Tag {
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
    Save {
        id: Option<String>,
        name: String,
        color: String,
        add: Vec<String>,
        remove: Vec<String>,
    },
    Merge {
        id: String,
        target: String,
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
    // Only change_tag writes assignments. Reuse counts on routine syncs so
    // publishing a snapshot doesn't repeatedly scan all unloaded history.
    pub fn tags(&self) -> Result<Vec<SnapshotTag>> {
        if let Some(tags) = self.tag_cache.get() {
            return Ok(tags.clone());
        }
        let mut tags: Vec<_> = self
            .catalog()?
            .into_iter()
            .map(|tag| SnapshotTag {
                tag,
                task_count: 0,
                overlaps: HashMap::new(),
            })
            .collect();
        if !tags.is_empty() {
            let mut by_id: HashMap<_, _> = tags
                .iter_mut()
                .map(|tag| (tag.tag.id.clone(), tag))
                .collect();
            let mut query = self.store.db.prepare(
                "SELECT json_extract(payload,'$.tagIds') FROM tasks WHERE json_array_length(payload,'$.tagIds') > 0"
            )?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                let ids: HashSet<String> = serde_json::from_str(&row.get::<_, String>(0)?)?;
                for id in &ids {
                    if let Some(tag) = by_id.get_mut(id) {
                        tag.task_count += 1;
                        for other in ids.iter().filter(|other| *other != id) {
                            *tag.overlaps.entry(other.clone()).or_default() += 1;
                        }
                    }
                }
            }
        }
        let _ = self.tag_cache.set(tags.clone());
        Ok(tags)
    }

    fn catalog(&self) -> Result<Vec<Tag>> {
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

    pub fn change_tag(&mut self, change: Change) -> Result<()> {
        let tx = self.store.db.unchecked_transaction()?;
        let mut tags = self.catalog()?;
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
                tx.commit()?;
                self.tag_cache.take();
                return Ok(());
            }
            Change::Update { id, name, color } => {
                let pos = tags
                    .iter()
                    .position(|tag| tag.id == id)
                    .context("Tag was not found.")?;
                tags[pos] = validated(&tags, id, name, color)?;
            }
            Change::Save {
                id,
                name,
                color,
                add,
                remove,
            } => {
                let (id, index) = if let Some(id) = id {
                    let pos = tags
                        .iter()
                        .position(|tag| tag.id == id)
                        .context("Tag was not found.")?;
                    (id, Some(pos))
                } else {
                    ensure!(remove.is_empty(), "A new tag cannot remove assignments.");
                    (Uuid::new_v4().to_string(), None)
                };
                let tag = validated(&tags, id, name, color)?;
                let additions: HashSet<_> = add.iter().collect();
                ensure!(
                    remove.iter().all(|id| !additions.contains(id)),
                    "Conflicting task assignments."
                );
                for task in add {
                    self.set_tag(&task, &tag.id, true)?;
                }
                for task in remove {
                    self.set_tag(&task, &tag.id, false)?;
                }
                if let Some(pos) = index {
                    tags[pos] = tag;
                } else {
                    tags.push(tag);
                }
            }
            Change::Delete { id } => self.remove_tag(&mut tags, &id, None)?,
            Change::Merge { id, target } => {
                ensure!(
                    id != target && tags.iter().any(|tag| tag.id == target),
                    "Choose another existing tag."
                );
                self.remove_tag(&mut tags, &id, Some(&target))?;
            }
        }
        self.store.save_setting(CATALOG, &json!(tags))?;
        tx.commit()?;
        self.tag_cache.take();
        Ok(())
    }

    fn remove_tag(&self, tags: &mut Vec<Tag>, id: &str, target: Option<&str>) -> Result<()> {
        let pos = tags
            .iter()
            .position(|tag| tag.id == id)
            .context("Tag was not found.")?;
        tags.remove(pos);
        // Include unloaded history and tasks from disabled profiles.
        let mut query = self.store.db.prepare(
            "SELECT id FROM tasks WHERE ?1 IN (SELECT value FROM json_each(payload, '$.tagIds'))",
        )?;
        let affected = query
            .query_map([id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for task_id in affected {
            let mut task = self.store.row(&task_id)?.context("Task was not found.")?;
            let ids = task["tagIds"]
                .as_array_mut()
                .context("Invalid task tags.")?;
            // Keep the original display position unless the destination
            // already has its own position on this task.
            let mut replacement = target.filter(|to| !ids.iter().any(|value| value == *to));
            ids.retain_mut(|value| {
                if value != id {
                    return true;
                }
                if let Some(to) = replacement.take() {
                    *value = json!(to);
                    return true;
                }
                false
            });
            self.store.put(&task)?;
        }
        Ok(())
    }
}
