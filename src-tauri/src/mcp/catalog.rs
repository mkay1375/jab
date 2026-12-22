use serde_json::{json, Value};

fn tool(name: &str, description: &str, keys: &str, required: &[&str]) -> Value {
    let mut props = json!({});
    for key in keys.split_whitespace() {
        props[key] = match key {
            "limit" => {
                json!({"type":"integer","minimum":1,"maximum":50,"description":"Page size, default 20"})
            }
            "offset" => json!({"type":"integer","minimum":0,"maximum":2147483647}),
            "since" | "until" => {
                json!({"type":"integer","minimum":0,"maximum":253402300799_i64,"description":"Inclusive updatedAt in Unix seconds"})
            }
            "attention" | "generated" => json!({"type":"boolean"}),
            "sort" => json!({"type":"string","enum":["recent","oldest","title"]}),
            "threads" => {
                json!({"type":"string","enum":["parents","children","all"],"description":"Defaults to parents for board counts and task lists, all for messages"})
            }
            "query" => json!({"type":"string","minLength":1,"maxLength":256}),
            "project" => {
                json!({"type":"string","minLength":1,"maxLength":256,"description":"Project ID from list_projects"})
            }
            _ => json!({"type":"string","minLength":1,"maxLength":8192}),
        }
    }
    json!({"name":name,"description":description,
        "annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false},
        "inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}})
}

pub(super) fn tools() -> Vec<Value> {
    let filters="project repository instanceId column status attention tag pullState generated threads parentId since until";
    let page = format!("{filters} sort offset limit");
    vec![
        tool("get_board_summary","Counts by project, column and Codex status across the authorized cache. Check sync and history coverage.",filters,&[]),
        tool("list_projects","Project IDs, names, repositories and task counts.","offset limit",&[]),
        tool("list_columns","Board columns including custom columns.","",&[]),
        tool("list_tags","Tags assigned to accessible tasks and scoped counts.","offset limit",&[]),
        tool("list_tasks","List tasks. Exact column or tag name, status (e.g. Waiting for input), pullState (open, merged, closed, none). Newest first.",&page,&[]),
        tool("search_tasks","Case-insensitive substring in titles, tags and permitted notes. For conversation content use search_messages.",&format!("{page} query"),&["query"]),
        tool("get_task","One task with PR and permitted note.","taskId",&["taskId"]),
        tool("get_task_activity","Recorded resolution events (Unix milliseconds) and linked PR evidence.","taskId",&["taskId"]),
        tool("get_task_context","Task details and, if enabled, bounded original request, latest request and latest reply.","taskId",&["taskId"]),
        tool("get_task_messages","Read a page of chat messages. Pass nextCursor as before for older history.","taskId before",&["taskId"]),
        tool("search_messages","Search authorized conversation text. Continue with nextOffset as offset and nextCursor as before if present, even on empty pages, until nextOffset is null.",&format!("{filters} taskId query before offset"),&["query"]),
        tool("get_daily_briefing","Read a saved report for all projects or a project ID. Optional local date YYYY-MM-DD. Defaults to newest.","project date",&[])
    ]
}

// Validate against the same small schema vocabulary advertised to the client.
pub(super) fn valid(name: &str, args: &Value) -> bool {
    let Some(t) = tools().into_iter().find(|t| t["name"] == name) else {
        return false;
    };
    let schema = &t["inputSchema"];
    let Some(map) = args.as_object() else {
        return false;
    };
    schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .all(|v| map.contains_key(v.as_str().unwrap()))
        && map.iter().all(|(key, v)| {
            let rule = &schema["properties"][key];
            match rule["type"].as_str() {
                Some("integer") => v.as_u64().is_some_and(|n| {
                    n >= rule["minimum"].as_u64().unwrap() && n <= rule["maximum"].as_u64().unwrap()
                }),
                Some("boolean") => v.is_boolean(),
                Some("string") => v.as_str().is_some_and(|s| {
                    !s.trim().is_empty()
                        && s.chars().count() <= rule["maxLength"].as_u64().unwrap_or(8192) as usize
                        && rule["enum"].as_array().is_none_or(|a| a.contains(v))
                }),
                _ => false,
            }
        })
}
