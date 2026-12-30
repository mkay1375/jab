use super::{native::*, Page, Session};
use anyhow::{ensure, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

pub(crate) fn scan(profile: &Value, page: Option<&str>, changes: &Value) -> Result<Page> {
    let home = root(profile)?;
    let mut tree = Tree::default();
    let store = home.file_name().and_then(|v| v.to_str());
    let metadata_only = matches!(store, Some("acp-sessions" | "chats"));
    let mut chats = Vec::new();
    if store == Some("acp-sessions") {
        chats = tree.entries(&home)?;
    } else {
        let buckets = if metadata_only {
            home.clone()
        } else {
            home.join("chats")
        };
        for bucket in tree.entries(&buckets)? {
            if bucket.is_dir() {
                chats.extend(tree.entries(&bucket)?)
            }
        }
    }

    if !metadata_only {
        let folders = workspaces(&home, &mut tree)?;
        for project in tree.entries(&home.join("projects"))? {
            if !project.is_dir() {
                continue;
            }
            let slug = project.file_name().unwrap_or_default().to_string_lossy();
            for entry in tree.entries(&project.join("agent-transcripts"))? {
                let paths = if entry.is_dir() {
                    tree.entries(&entry)?
                } else {
                    vec![entry]
                };
                for path in paths {
                    if path.extension().is_none_or(|ext| ext != "jsonl") {
                        continue;
                    }
                    tree.add(path.clone())?;
                    if let Some(file) = path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .and_then(|id| tree.files.get_mut(id))
                    {
                        file.cwd = folders.get(slug.as_ref()).cloned().flatten();
                    }
                }
            }
        }
    }
    let mut indexed = HashMap::new();
    let mut limited = false;
    ensure!(chats.len() <= 2000, "Cursor metadata limit exceeded");
    for chat in chats {
        if !chat.is_dir() {
            continue;
        }
        let Some(id) = chat.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let path = chat.join("meta.json");
        if info(&path)?.is_none() {
            continue;
        }
        let Some(data) = read(&home, &path, 64 * 1024)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .filter(|data| data.is_object() && data.get("chatId").is_none_or(|value| value == id))
        else {
            limited = true;
            continue;
        };
        indexed
            .entry(id.to_owned())
            .and_modify(|previous| *previous = None)
            .or_insert(Some(data));
    }
    for (id, data) in indexed {
        let Some(data) = data else {
            limited = true;
            if let Some(file) = tree.files.get_mut(&id) {
                file.cwd = None
            }
            continue;
        };
        let file = tree.files.entry(id).or_default();
        if let Some(cwd) = data["cwd"].as_str().filter(|s| !s.is_empty()) {
            file.cwd = Some(cwd.to_owned())
        }
        file.title = data["title"]
            .as_str()
            .or_else(|| data["name"].as_str())
            .map(|s| s.chars().take(256).collect());
        file.created = data["createdAtMs"].as_i64();
        file.updated = data["updatedAtMs"].as_i64();
    }
    let mut out = transcripts(
        &home,
        tree,
        page,
        changes,
        if metadata_only {
            "cursor-metadata"
        } else {
            "cursor-project-jsonl"
        },
        consume,
    )?;
    if metadata_only {
        out.capabilities.history = false;
    }
    if limited {
        out.warning = Some("Missing or ambiguous Cursor metadata".into())
    }
    Ok(out)
}

fn workspaces(home: &Path, tree: &mut Tree) -> Result<HashMap<String, Option<String>>> {
    let mut folders = HashMap::new();
    let mut stores = vec![home.join("workspaceStorage")];
    let user = home.join("User");
    if info(&user)?.is_some() {
        stores.push(user.join("workspaceStorage"))
    }
    for store in stores {
        let entries = tree.entries(&store)?;
        ensure!(entries.len() <= 2000, "Workspace limit exceeded");
        for entry in entries {
            if !entry.is_dir() {
                continue;
            }
            let path = entry.join("workspace.json");
            if info(&path)?.is_none() {
                continue;
            }
            let Ok(data) = serde_json::from_slice::<Value>(&read(home, &path, 64 * 1024)?) else {
                continue;
            };
            let Some(folder) = data["folder"]
                .as_str()
                .and_then(|uri| url::Url::parse(uri).ok())
                .filter(|url| url.scheme() == "file" && url.host().is_none())
                .and_then(|url| url.to_file_path().ok())
            else {
                continue;
            };
            let cwd = folder.to_string_lossy().to_string();
            let slug = cwd
                .split(|c: char| !c.is_ascii_alphanumeric())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("-");
            folders
                .entry(slug)
                .and_modify(|previous: &mut Option<String>| {
                    if previous.as_ref() != Some(&cwd) {
                        *previous = None
                    }
                })
                .or_insert(Some(cwd));
        }
    }
    Ok(folders)
}

fn consume(session: &mut Session, row: &Value) -> Result<()> {
    let Some(role @ ("user" | "assistant")) = row["role"].as_str() else {
        return Ok(());
    };
    if let Some(version) = row.get("schemaVersion") {
        ensure!(version == 1, "Unsupported Cursor transcript schema");
    }
    let mut text = content(row["message"].get("content").unwrap_or(&row["content"]));
    if role == "user" {
        if let Some(body) = text
            .strip_prefix("<user_query>")
            .and_then(|s| s.strip_suffix("</user_query>"))
        {
            text = body.trim().to_owned();
        }
        if text.starts_with("<timestamp>") {
            if let Some((_, body)) = text.split_once("</timestamp>") {
                text = body.trim().to_owned()
            }
        }
    }
    push(session, role, text, timestamp(row));
    Ok(())
}
