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
type Version = (i64, i64, i64);
type Cache = Mutex<HashMap<(String, String), (Version, Children)>>;

// Read a batch restricted to the discovery window. Use only indexed item
// metadata to find unchanged threads; reading past item_json can page in MB
// of unrelated tool output. Never cache an in-flight creation as a miss.
pub(super) fn collect(db: &Connection, tasks: &mut [Value]) -> Result<()> {
    static CACHE: LazyLock<Cache> = LazyLock::new(Default::default);
    let path = db.path().unwrap_or_default().to_owned();
    let mut pending = HashMap::new();
    let mut found = HashMap::<String, Children>::new();
    let updated: HashMap<_, _> = tasks
        .iter()
        .map(|t| {
            (
                s(&t["threadId"]),
                t["updatedAt"].as_i64().unwrap_or_default(),
            )
        })
        .collect();
    if updated.is_empty() {
        return Ok(());
    }
    let tx = db.unchecked_transaction()?;
    {
        let mut query = tx.prepare(
            "SELECT thread_id, count(*), max(rollout_ordinal) FROM thread_items
             WHERE thread_id IN (SELECT value FROM json_each(?))
             AND item_type='mcpToolCall' GROUP BY thread_id",
        )?;
        let mut rows = query.query([json!(updated.keys().collect::<Vec<_>>())])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let Some(&at) = updated.get(id.as_str()) else {
                continue;
            };
            let version = (at, row.get(1)?, row.get(2)?);
            if let Some((cached, children)) = CACHE.lock().unwrap().get(&(path.clone(), id.clone()))
            {
                if version == *cached {
                    found.insert(id, children.clone());
                    continue;
                }
            }
            pending.insert(id, version);
        }
    }
    if !pending.is_empty() {
        let mut query = tx.prepare(
            "SELECT thread_id,item_json FROM thread_items
             WHERE thread_id IN (SELECT value FROM json_each(?)) AND item_type='mcpToolCall'
             AND octet_length(item_json)<=262144",
        )?;
        let mut rows = query.query([json!(pending.keys().collect::<Vec<_>>())])?;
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
                pending.remove(&parent);
            }
            if let Some(id) = child(&item).filter(|id| id != &parent) {
                found.entry(parent).or_default().insert(id);
            }
        }
    }
    tx.commit()?;
    let mut cache = CACHE.lock().unwrap();
    for (id, version) in pending {
        if cache.len() >= 4096 {
            cache.clear();
        }
        let children = found.get(&id).cloned().unwrap_or_default();
        cache.insert((path.clone(), id), (version, children));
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
