//! Creation evidence comes only from Codex's own completed tool results.
//! Keep the native IDs private until the board can match both visible tasks.
use super::*;
use std::collections::BTreeSet;

pub(super) fn child(item: &Value) -> Option<String> {
    let result = &item["result"];
    if (!item["type"].is_null() && item["type"] != "mcpToolCall")
        || item["server"] != "codex_app"
        || item["tool"] != "create_thread"
        || item["status"] != "completed"
        || !item["error"].is_null()
        || !matches!(result["isError"], Value::Null | Value::Bool(false))
    {
        return None;
    }
    let [content] = arr(&result["content"]) else {
        return None;
    };
    if !content["type"].is_null() && content["type"] != "text" {
        return None;
    }
    let response: Value = serde_json::from_str(content["text"].as_str()?).ok()?;
    if !response["error"].is_null() || response["success"] == false {
        return None;
    }
    let id = response["threadId"].as_str()?;
    (!id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
    .then(|| id.to_owned())
}

type Children = BTreeSet<String>;
type Version = (String, i64, i64);
const MAX_ENTRIES: usize = 4096;

struct Entry {
    version: Version,
    children: Children,
    seen: Instant,
}
type Cache = Mutex<HashMap<(String, String), Entry>>;

// Codex writes the item revision and its checkpoint in the same transaction as
// the items. Older writers can advance the checkpoint alone. Never trust a
// revision whose offset no longer matches, even for an empty set of children.
fn item_versions(db: &Connection, ids: &[&str]) -> rusqlite::Result<HashMap<String, Version>> {
    let mut query = db.prepare(
        "SELECT thread_id, items_revision, next_rollout_byte_offset, next_rollout_ordinal
         FROM thread_history_projection_state
         WHERE thread_id IN (SELECT value FROM json_each(?))
         AND items_revision_byte_offset = next_rollout_byte_offset
         AND length(items_revision) > 0",
    )?;
    let rows = query.query_map([json!(ids)], |row| {
        Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
    })?;
    rows.collect()
}

pub(super) fn collect(db: &Connection, tasks: &mut [Value]) -> Result<()> {
    static CACHE: LazyLock<Cache> = LazyLock::new(Default::default);
    if tasks.is_empty() {
        return Ok(());
    }
    let path = db.path().unwrap_or_default().to_owned();
    let mut pending: Vec<_> = tasks.iter().map(|t| s(&t["threadId"])).collect();
    let mut found = HashMap::<String, Children>::new();
    let tx = db.unchecked_transaction()?;
    // Missing tables, columns or rows fall back to reading the affected items
    // directly. Keep both reads in one snapshot, including committed WAL data.
    let mut cacheable = item_versions(&tx, &pending).unwrap_or_default();
    {
        let mut cache = CACHE.lock().unwrap();
        pending.retain(|&id| {
            let key = (path.clone(), id.to_owned());
            if let Some(entry) = cache.get_mut(&key) {
                if cacheable.get(id) == Some(&entry.version) {
                    entry.seen = Instant::now();
                    if !entry.children.is_empty() {
                        found.insert(id.to_owned(), entry.children.clone());
                    }
                    cacheable.remove(id);
                    return false;
                }
                cache.remove(&key);
            }
            true
        });
    }
    if !pending.is_empty() {
        let mut query = tx.prepare(
            "SELECT thread_id,item_json FROM thread_items
             WHERE thread_id IN (SELECT value FROM json_each(?)) AND item_type='mcpToolCall'
             AND octet_length(item_json)<=262144",
        )?;
        let mut rows = query.query([json!(pending)])?;
        while let Some(row) = rows.next()? {
            let Ok(raw) = row.get_ref(1)?.as_str() else {
                continue;
            };
            if !raw.contains("\"create_thread\"") {
                continue;
            }
            let Ok(item) = serde_json::from_str::<Value>(raw) else {
                continue;
            };
            let parent: String = row.get(0)?;
            if item["status"] == "inProgress" {
                // Retry unfinished calls even if the revision stays the same.
                cacheable.remove(&parent);
            }
            if let Some(id) = child(&item).filter(|id| id != &parent) {
                found.entry(parent).or_default().insert(id);
            }
        }
    }
    tx.commit()?;
    let mut cache = CACHE.lock().unwrap();
    // Like the rollout cache, keep the current window warm even at capacity.
    if cache.len() >= MAX_ENTRIES {
        cache.retain(|_, entry| entry.seen.elapsed().as_secs() < 120);
    }
    for (id, version) in cacheable {
        if path.is_empty() || cache.len() >= MAX_ENTRIES {
            break;
        }
        let children = found.get(&id).cloned().unwrap_or_default();
        cache.insert(
            (path.clone(), id),
            Entry {
                version,
                children,
                seen: Instant::now(),
            },
        );
    }
    drop(cache);
    for task in tasks {
        if let Some(children) = found
            .get(s(&task["threadId"]))
            .filter(|ids| !ids.is_empty())
        {
            task["createdThreadIds"] = json!(children);
        }
    }
    Ok(())
}
