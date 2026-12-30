//! Local profile discovery does not start Codex or require GitHub credentials.
use anyhow::{Context, Result};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{LazyLock, Mutex},
    time::Instant,
};
#[path = "discovery/creations.rs"]
mod creations;
#[path = "discovery/evidence.rs"]
mod evidence;
#[path = "discovery/github.rs"]
mod github;
#[path = "discovery/rollout.rs"]
pub(crate) mod rollout;
#[path = "discovery/socket.rs"]
mod socket;
pub use github::{parse_pull, pull_url, refresh_pull, repo_key};
fn s(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn arr(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn timestamp(v: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s(v))
        .ok()
        .map(|t| t.timestamp_millis())
}

#[cfg(windows)]
fn local_drive(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(path.components().next(),Some(Component::Prefix(p))
        if matches!(p.kind(),Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
}

fn db(profile: &Value, prefix: &str) -> Result<Option<Connection>> {
    let dir = Path::new(s(&profile["home"]));
    anyhow::ensure!(dir.is_absolute(), "Set an absolute Codex home in Settings.");
    #[cfg(windows)]
    anyhow::ensure!(
        local_drive(dir)
            && local_drive(
                &dir.canonicalize()
                    .context("Check the Codex home and read permissions.")?
            ),
        "Choose a local Windows profile or select its WSL distro."
    );
    let latest = dir
        .read_dir()
        .context("Check the Codex home path and read permissions.")?
        .filter_map(|entry| {
            let file = entry.ok()?;
            let version = file
                .file_name()
                .to_str()?
                .strip_prefix(prefix)?
                .strip_suffix(".sqlite")?
                .parse::<u64>()
                .ok()?;
            file.file_type()
                .ok()?
                .is_file()
                .then_some((version, file.path()))
        })
        .max_by_key(|e| e.0);
    let Some((_, path)) = latest else {
        return Ok(None);
    };
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    Ok(Some(conn))
}

pub fn project_roots(profile: &Value) -> Result<Vec<(String, Option<String>)>> {
    let Some(state) = db(profile, "state_")? else {
        return Ok(vec![]);
    };
    // Older Codex versions only saved projects in global state.
    if !state.table_exists(None, "project_roots")? || !state.table_exists(None, "projects")? {
        return Ok(vec![]);
    }
    let mut query = state.prepare(
        "SELECT r.path, p.name FROM project_roots r JOIN projects p ON p.id = r.project_id
         WHERE typeof(r.path) = 'text' ORDER BY p.id, r.path",
    )?;
    let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn project_activity(profile: &Value) -> Result<Vec<(String, i64)>> {
    let Some(state) = db(profile, "state_")? else {
        return Ok(vec![]);
    };
    let mut query = state.prepare(
        "SELECT cwd, MAX(updated_at) FROM threads
         WHERE typeof(cwd) = 'text' AND typeof(updated_at) = 'integer'
         GROUP BY cwd",
    )?;
    let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn chat(item: &Value) -> Option<Value> {
    match s(&item["type"]) {
        "agentMessage" => {
            let mut paragraphs = vec![item["text"].as_str()?.to_owned()];
            for q in arr(&item["questions"]) {
                let mut lines = vec![s(&q["title"]).to_string()];
                for opt in arr(&q["options"]) {
                    lines.push(
                        [s(&opt["label"]), s(&opt["description"])]
                            .into_iter()
                            .filter(|x| !x.is_empty())
                            .collect::<Vec<_>>()
                            .join(" — "),
                    )
                }
                paragraphs.push(lines.join("\n").trim().to_owned())
            }
            Some(
                json!({"role":"Codex","text":paragraphs.into_iter().filter(|p|!p.is_empty()).collect::<Vec<_>>().join("\n\n")}),
            )
        }
        "userMessage" => {
            let text = arr(&item["content"])
                .iter()
                .filter(|p| p["type"] == "text")
                .map(|p| s(&p["text"]))
                .collect::<Vec<_>>()
                .join("\n");
            Some(json!({"role":"You","text":if text.is_empty(){"Attachment"}else{&text}}))
        }
        _ => None,
    }
}

// A malformed message must still occupy its position. An empty placeholder
// cannot be quoted or cause an adjacent message to take its place.
fn conversation_message(item: &Value, kind: &str) -> Option<Value> {
    let role = match kind {
        "userMessage" => "You",
        "agentMessage" => "Codex",
        _ => return None,
    };
    if item["type"] == kind {
        if let Some(message) = chat(item) {
            return Some(message);
        }
    }
    Some(json!({"role":role,"text":""}))
}

pub fn conversation(profile: &Value, thread: &str, cursor: Option<&str>) -> Result<Value> {
    if profile["socket"].is_string() {
        match socket::conversation(profile, thread, cursor) {
            Ok(result) => return Ok(result),
            Err(error) if db(profile, "thread_history_")?.is_none() => return Err(error),
            Err(_) => {}
        }
    }
    let Some(history) = db(profile, "thread_history_")? else {
        return Ok(json!({"messages":[],"nextCursor":null}));
    };
    history_page(&history, thread, cursor)
}

// Excerpts depend on exact message positions. A local index can lag
// behind the socket, even when it reports the end of the conversation.
pub(crate) fn project_conversation(
    profile: &Value,
    thread: &str,
    cursor: Option<&str>,
) -> Result<Value> {
    socket::conversation(profile, thread, cursor)
}

// Read the completion marker and all pages on the same SQLite snapshot.
// The index may be advancing concurrently with a project briefing.
pub(crate) fn project_history(
    profile: &Value,
    thread: &str,
    turn: &str,
    consume: impl FnOnce(&mut dyn FnMut(Option<&str>) -> Result<Value>, u64) -> bool,
) -> Result<(bool, bool)> {
    let history = db(profile, "thread_history_")?.context("Conversation history unavailable.")?;
    let transaction = history.unchecked_transaction()?;
    // Validate the unfiltered index before using item_type to page through
    // messages. Otherwise, a corrupt index entry could silently move an older
    // message into a permitted position. Ambiguous ordering is unsafe too.
    let (consistent, requests): (bool, u64) = transaction.query_row(
        "SELECT COUNT(*) = COUNT(DISTINCT rollout_ordinal)
           AND COUNT(*) = COUNT(CASE WHEN
               typeof(rollout_ordinal)='integer' AND rollout_ordinal BETWEEN 0 AND 9007199254740990
               AND typeof(item_type)='text' AND length(item_type)>0
               AND item_type NOT GLOB '*[^a-zA-Z0-9_]*'
               AND json_extract(item_json, '$.type')=item_type
             THEN 1 END), COUNT(CASE WHEN item_type='userMessage' THEN 1 END)
         FROM thread_items WHERE thread_id=?1",
        [thread],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    anyhow::ensure!(consistent, "Inconsistent conversation index.");
    // Both discovery and the SQLite index can lag a newly appended request.
    // Check the current rollout against this read snapshot before using it.
    let state = db(profile, "state_")?.context("Conversation state unavailable.")?;
    let path: String = state.query_row(
        "SELECT rollout_path FROM threads WHERE id=?1 AND archived=0",
        [thread],
        |row| row.get(0),
    )?;
    let scan = rollout::scan(Path::new(s(&profile["home"])), Path::new(&path))
        .filter(|scan| {
            !scan.incomplete && scan.session_id.as_deref() == Some(thread) && scan.count == requests
        })
        .context("Conversation counts unavailable or out of date.")?;
    let verified = scan.turn_id.as_deref() == Some(turn)
        && current_project_reply(&transaction, thread, turn).unwrap_or(false);
    let complete = consume(
        &mut |cursor| history_page(&transaction, thread, cursor),
        scan.replies,
    );
    transaction.commit()?;
    Ok((complete, verified))
}

fn current_project_reply(history: &Connection, thread: &str, turn: &str) -> Result<bool> {
    if turn.is_empty() {
        return Ok(false);
    }
    Ok(history.query_row(
        "SELECT EXISTS(SELECT 1 FROM
            (SELECT turn_id,status,final_agent_item_id FROM thread_turns
             WHERE thread_id=?1 ORDER BY rollout_ordinal DESC LIMIT 1)
         WHERE turn_id=?2 AND status='completed' AND final_agent_item_id =
            (SELECT item_id FROM thread_items WHERE thread_id=?1 AND item_type='agentMessage'
             ORDER BY rollout_ordinal DESC LIMIT 1))
         AND NOT EXISTS (
            SELECT 1 FROM thread_turns t
            WHERE t.thread_id=?1 AND (t.status='completed' OR t.final_agent_item_id IS NOT NULL)
              AND NOT EXISTS (
                SELECT 1 FROM thread_items i WHERE i.thread_id=t.thread_id
                  AND i.item_id=t.final_agent_item_id AND i.item_type='agentMessage'
              ))",
        (thread, turn),
        |row| row.get(0),
    )?)
}

fn history_page(history: &Connection, thread: &str, cursor: Option<&str>) -> Result<Value> {
    let empty = json!({"messages":[],"nextCursor":null});
    let Ok(before) = cursor.unwrap_or("9007199254740991").parse::<i64>() else {
        return Ok(empty);
    };
    let mut query=history.prepare("SELECT rollout_ordinal,item_json,item_type FROM thread_items WHERE thread_id=?1 AND rollout_ordinal<?2 AND item_type IN ('userMessage','agentMessage') ORDER BY rollout_ordinal DESC LIMIT 51")?;
    let mut rows = query.query((thread, before))?;
    let mut messages = Vec::new();
    let mut next = None;
    let mut last = None;
    for i in 0..51 {
        let Some(row) = rows.next()? else { break };
        if i == 50 {
            next = last;
            break;
        }
        last = Some(row.get::<_, i64>(0)?.to_string());
        let item = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
        messages.push(
            conversation_message(&item, row.get_ref(2)?.as_str()?)
                .context("Unknown conversation message type.")?,
        );
    }
    messages.reverse();
    Ok(json!({"messages":messages,"nextCursor":next}))
}

#[derive(Default)]
struct History {
    turn_id: Option<String>,
    status: String,
    turn: Value,
    count: Option<u64>,
    messages: Vec<String>,
}

struct HistoryQueries<'a> {
    count: rusqlite::Statement<'a>,
    turns: rusqlite::Statement<'a>,
}

fn history_queries(db: &Connection) -> Result<HistoryQueries<'_>> {
    // Modern Codex keys items by (thread_id, turn_id, item_id). Omitting
    // turn_id makes SQLite search every item in the thread for each turn.
    let turn = if db.column_exists(None, "thread_items", "turn_id")?
        && db.column_exists(None, "thread_turns", "turn_id")?
    {
        "AND i.turn_id = t.turn_id"
    } else {
        ""
    };
    Ok(HistoryQueries {
        count: db.prepare(
            "SELECT count(*) FROM thread_items WHERE thread_id=? AND item_type='userMessage'",
        )?,
        turns: db.prepare(&format!(
            "SELECT t.*, i.item_json FROM thread_turns t
             LEFT JOIN thread_items i ON i.thread_id = t.thread_id {turn}
                 AND i.item_id = t.final_agent_item_id
             WHERE t.thread_id=? ORDER BY t.rollout_ordinal DESC LIMIT 3"
        ))?,
    })
}

fn history(queries: &mut HistoryQueries<'_>, id: &str) -> Result<History> {
    let mut out = History {
        count: Some(queries.count.query_row([id], |r| r.get(0))?),
        ..History::default()
    };
    let mut rows = queries.turns.query([id])?;
    let mut first = true;
    while let Some(row) = rows.next()? {
        let item: Value = row
            .get::<_, String>("item_json")
            .ok()
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default();
        let text = s(&item["text"]).trim();
        if !text.is_empty() && item["type"] == "agentMessage" {
            out.messages.push(text.to_string())
        }
        if !first {
            continue;
        }
        first = false;
        out.status = row.get("status")?;
        out.turn_id = row.get("turn_id").ok();
        if let Ok(start) = row.get::<_, f64>("started_at") {
            let id = row.get::<_, String>("turn_id").unwrap_or_else(|_| {
                row.get::<_, i64>("rollout_ordinal")
                    .unwrap_or_default()
                    .to_string()
            });
            let mut turn = json!({"id":id,"startedAt":(start*1000.) as i64});
            if matches!(
                out.status.as_str(),
                "inProgress" | "failed" | "waitingForInput" | "waitingForApproval"
            ) {
                out.turn = turn
            } else if out.status == "completed" && !text.is_empty() {
                if let Ok(end) = row.get::<_, f64>("completed_at") {
                    turn["completedAt"] = json!((end * 1000.) as i64);
                    if let Ok(duration) = row.get::<_, i64>("duration_ms") {
                        turn["durationMs"] = json!(duration)
                    }
                    out.turn = turn;
                }
            }
        }
    }
    Ok(out)
}
fn label(status: &str) -> &'static str {
    match status {
        "completed" => "Last turn completed",
        "failed" => "Last turn failed",
        "interrupted" => "Last turn interrupted",
        "inProgress" => "Last recorded turn is in progress",
        "waitingForInput" => "Waiting for input",
        "waitingForApproval" => "Waiting for approval",
        _ => "Activity unavailable",
    }
}

fn collect_pulls(value: &Value, pulls: &mut Vec<Value>) {
    match value {
        Value::Object(map) => map.values().for_each(|v| collect_pulls(v, pulls)),
        Value::Array(list) => list.iter().for_each(|v| collect_pulls(v, pulls)),
        Value::String(url) => {
            if let Some(p) = parse_pull(url) {
                add(pulls, p)
            }
        }
        _ => (),
    }
}
pub(crate) fn same_pull(a: &Value, b: &Value) -> bool {
    a["number"] == b["number"] && repo_key(a) == repo_key(b)
}
fn add(pulls: &mut Vec<Value>, pull: Value) {
    if !pulls.iter().any(|p| same_pull(p, &pull)) {
        pulls.push(pull)
    }
}
fn attachments(state: &Connection, id: &str) -> Result<Vec<Value>> {
    let mut q=state.prepare_cached("SELECT identity_key,payload FROM thread_attachments WHERE thread_id=? AND attachment_type='pull_request'")?;
    let mut rows = q.query([id])?;
    let mut pulls = vec![];
    while let Some(row) = rows.next()? {
        if let Ok(key) = row.get::<_, String>(0) {
            collect_pulls(&json!(key), &mut pulls)
        }
        if let Ok(payload) = row.get::<_, String>(1) {
            if let Ok(value) = serde_json::from_str(&payload) {
                collect_pulls(&value, &mut pulls)
            }
        }
    }
    Ok(pulls)
}

fn mentioned_pulls(text: &str) -> impl Iterator<Item = Value> + '_ {
    static URL: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#"https://[^\s<>()\[\]"'`]+"#).unwrap());
    URL.find_iter(text)
        .filter_map(|m| parse_pull(m.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?'])))
}

fn link(task: &mut Value, attached: &[Value], created: &[Value], messages: &[String]) {
    let mut suggestions = vec![];
    for p in messages.iter().flat_map(|msg| mentioned_pulls(msg)) {
        if task["repo"].is_null() || repo_key(&task["repo"]) == repo_key(&p) {
            add(&mut suggestions, p)
        }
    }
    task["pullSuggestions"] = json!(suggestions);
    task["match"] = Value::Null;
    for (pulls, source, multiple) in [
        (attached, "attachment", "Multiple attached PRs"),
        (created, "creation", "Multiple PRs created in chat"),
    ] {
        match pulls {
            [] => continue,
            [p] => {
                task["pull"] = p.clone();
                task["linkSource"] = json!(source)
            }
            _ => task["match"] = json!(multiple),
        }
        break;
    }
}
type Checkout = (Option<String>, Option<Value>);
fn checkout(cwd: &str) -> Checkout {
    #[cfg(windows)]
    if !local_drive(Path::new(cwd)) {
        return (None, None);
    }
    static CACHE: LazyLock<Mutex<HashMap<String, (Instant, Checkout)>>> =
        LazyLock::new(Default::default);
    if let Some((at, pair)) = CACHE.lock().unwrap().get(cwd) {
        if at.elapsed().as_secs() < 60 {
            return pair.clone();
        }
    }
    let result = github::checkout(cwd);
    let mut cache = CACHE.lock().unwrap();
    if cache.len() >= 512 {
        cache.clear()
    }
    cache.insert(cwd.to_owned(), (Instant::now(), result.clone()));
    result
}
// thread_source is separate from the transport (cli, vscode, appServer).
// Keep unknown internal sources, guardian reviews and subagents off the board.
fn generated_source(source: Option<&str>) -> Option<bool> {
    match source {
        None | Some("" | "user") => Some(false),
        Some("agent_created_thread" | "agent" | "automation" | "automation_run" | "scheduled") => {
            Some(true)
        }
        _ => None,
    }
}

// Codex may record the initiating prompt as a user message. A second user
// message is evidence of a continuation; never infer origin from prompt text.
fn apply_origin(task: &mut Value, generated: bool) {
    task["generatedOrigin"] = json!(generated);
    task["codexGenerated"] =
        json!(generated && task["userMessageCount"].as_u64().unwrap_or_default() <= 1);
}

pub fn discover(
    profile: &Value,
    since: i64,
    outstanding: &[&str],
) -> Result<(Vec<Value>, Option<String>)> {
    if profile["socket"].is_string() {
        match socket::discover(profile, since) {
            Ok(tasks) => return Ok(include_outstanding(profile, tasks, outstanding)),
            Err(error) if db(profile, "state_")?.is_none() => return Err(error),
            Err(_) => {}
        }
    }
    let tasks = local(profile, Scope::Since(since))?;
    Ok(include_outstanding(profile, tasks, outstanding))
}

// A name alone is not evidence that Desktop started a turn. In particular,
// a socket can report an active turn without loading message counts.
pub fn started(task: &Value) -> bool {
    task["hasLocalActivity"] == true
        || task["hasFirstUserMessage"] == true
        || task["userMessageCount"].as_u64().unwrap_or_default() > 0
        || task["turn"]["id"].is_string()
        || matches!(
            s(&task["codexStatus"]),
            "Codex running"
                | "Last recorded turn is in progress"
                | "Waiting for input"
                | "Waiting for approval"
                | "Last turn interrupted"
                | "Last turn failed"
                | "Last turn completed"
        )
}

pub fn exact_threads(profile: &Value, ids: &[&str]) -> Result<Vec<Value>> {
    local(profile, Scope::Exact(ids))
}

// Read only outstanding IDs missing from the scan or lacking activity
// evidence. An idle socket listing can be missing its turn history.
fn include_outstanding(
    profile: &Value,
    mut tasks: Vec<Value>,
    outstanding: &[&str],
) -> (Vec<Value>, Option<String>) {
    let missing: Vec<_> = outstanding
        .iter()
        .copied()
        .filter(|&id| {
            !tasks
                .iter()
                .any(|task| task["threadId"] == id && started(task))
        })
        .collect();
    if !missing.is_empty() {
        match exact_threads(profile, &missing) {
            Ok(rows) => {
                for row in rows {
                    if let Some(existing) =
                        tasks.iter_mut().find(|t| t["threadId"] == row["threadId"])
                    {
                        if started(&row) {
                            existing["hasLocalActivity"] = json!(true);
                            // Only supplement activity. Keep live metadata,
                            // including explicit pull links and branch names.
                            for key in [
                                "hasFirstUserMessage",
                                "userMessageCount",
                                "turn",
                                "codexStatus",
                            ] {
                                if key == "codexStatus"
                                    && existing[key] == "Codex reported an error"
                                {
                                    continue;
                                }
                                if !row[key].is_null() {
                                    existing[key] = row[key].clone();
                                }
                            }
                        }
                    } else {
                        tasks.push(row);
                    }
                }
            }
            // Preserve a successful live scan if a supplementary local
            // database is temporarily unavailable or incompatible.
            Err(_) => {
                return (
                    tasks,
                    Some("Could not check pending Todos in local Codex history.".into()),
                )
            }
        }
    }
    (tasks, None)
}

// Limit the chooser to metadata for five chats. No project, rollout,
// attachment or evidence traversal before the profile has been added.
pub(crate) fn preview(profile: &Value) -> Result<Vec<Value>> {
    local(profile, Scope::Preview)
}

enum Scope<'a> {
    Preview,
    Since(i64),
    Exact(&'a [&'a str]),
}

fn local(profile: &Value, scope: Scope) -> Result<Vec<Value>> {
    let Some(state) = db(profile, "state_")? else {
        if matches!(scope, Scope::Exact(_)) {
            return Ok(vec![]);
        }
        anyhow::bail!(
            "No state database. Initialize Codex or check this profile's home in Settings."
        );
    };
    let history_db = db(profile, "thread_history_")?;
    let mut queries = None;
    let (predicate, value) = match scope {
        Scope::Preview => ("updated_at>=?", json!(0)),
        Scope::Since(since) => ("updated_at>=?", json!(since)),
        Scope::Exact(ids) => ("id IN (SELECT value FROM json_each(?))", json!(ids)),
    };
    let limit = if matches!(scope, Scope::Preview) {
        " LIMIT 5"
    } else {
        ""
    };
    let mut query = state.prepare(&format!(
        "SELECT * FROM threads WHERE archived=0 AND {predicate}
         AND source IN ('cli','vscode','appServer','unknown') ORDER BY updated_at DESC{limit}"
    ))?;
    let mut rows = query.query([value])?;
    let mut tasks = Vec::new();
    while let Some(row) = rows.next()? {
        let field = |key: &str| row.get::<_, String>(key).ok().filter(|v| !v.is_empty());
        let Some(generated) = generated_source(field("thread_source").as_deref()) else {
            continue;
        };
        let id: String = row.get("id")?;
        let instance = s(&profile["id"]);
        let cwd = field("cwd");
        if matches!(scope, Scope::Preview) {
            let title = field("name")
                .or_else(|| field("title"))
                .or_else(|| field("preview"))
                .unwrap_or_else(|| "Untitled Codex chat".into());
            tasks.push(json!({"threadId":id,"instanceId":instance,"title":title.chars().take(240).collect::<String>(),
                "projectFolder":cwd,"createdAt":row.get::<_,i64>("created_at")?,"updatedAt":row.get::<_,i64>("updated_at")?}));
            continue;
        }
        let (main, origin) = checkout(cwd.as_deref().unwrap_or_default());
        let project = main
            .as_deref()
            .or(cwd.as_deref())
            .and_then(|p| Path::new(p).file_name()?.to_str())
            .unwrap_or("Codex");
        let mut activity = if let Some(db) = &history_db {
            let queries = match &mut queries {
                Some(queries) => queries,
                None => queries.insert(history_queries(db)?),
            };
            history(queries, &id)?
        } else {
            History::default()
        };
        let mut created = vec![];
        let repo = github::remote_repo(&json!(field("git_origin_url")), &origin);
        let mut unverified = !activity.status.is_empty() || activity.turn_id.is_some();
        if let Some(path) = field("rollout_path") {
            if let Some(scan) = rollout::scan(Path::new(s(&profile["home"])), Path::new(&path)) {
                unverified |= scan.incomplete
                    || scan.has_content
                    || scan.session_id.as_deref() != Some(id.as_str());
                activity.count = activity.count.max(Some(scan.count));
                if !scan.status.is_empty() {
                    activity.status = scan.status;
                    activity.turn = scan.turn;
                    activity.turn_id = scan.turn_id;
                }
                if activity.messages.is_empty() {
                    activity.messages = scan.messages
                }
                created = scan.created;
                for pull in scan.helper_pulls {
                    if repo_key(&repo) == repo_key(&pull) {
                        add(&mut created, pull)
                    }
                }
            } else {
                unverified = true;
            }
        }
        let parent = field("attached_thread_parent_id");
        let empty_child =
            parent.is_some() && activity.count == Some(0) && activity.status.is_empty();
        let name = field("name").filter(|n| !n.trim().is_empty());
        let unnamed = name.is_none();
        let title = name.or_else(|| {
            if empty_child {
                Some("Untitled thread".into())
            } else {
                field("preview")
                    .or_else(|| field("first_user_message"))
                    .or_else(|| field("title"))
            }
        });
        let title = title.as_deref().unwrap_or_default().trim();
        let mut task = json!({"threadId":id,"instanceId":instance,"attachedParentId":parent.map(|p|format!("{instance}-{p}")),
 "unnamedThread":unnamed,"title":if title.is_empty(){"Untitled Codex chat".to_owned()}else{title.chars().take(240).collect::<String>()},"titlePending":title.is_empty(),
 "project":project,"projectFolder":cwd,"mainProjectFolder":main,
 "repo":repo,"branch":field("git_branch"),
 "createdAt":row.get::<_,i64>("created_at")?,"updatedAt":row.get::<_,i64>("updated_at")?,
 "codexStatus":label(&activity.status),"turn":activity.turn,"userMessageCount":activity.count});
        if matches!(scope, Scope::Exact(_)) {
            unverified |= row.get::<_, bool>("has_user_event").unwrap_or(false);
            if let Some(db) = &history_db {
                unverified |= db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM thread_items WHERE thread_id=?)",
                    [&id],
                    |row| row.get::<_, bool>(0),
                )?;
            }
            task["unverifiedEmpty"] = json!(unverified);
            // Carry evidence, never the first prompt or an invented count.
            if let Ok(first) = row.get::<_, String>("first_user_message") {
                task["hasFirstUserMessage"] = json!(!first.trim().is_empty());
            }
        }
        apply_origin(&mut task, generated);
        // A successful automation may intentionally have no final reply.
        if task["codexGenerated"] == true && task["turn"].is_null() {
            if let Some(id) = activity.turn_id {
                task["turn"] = json!({"id":id});
            }
        }
        link(
            &mut task,
            &attachments(&state, &id).unwrap_or_default(),
            &created,
            &activity.messages,
        );
        tasks.push(task)
    }
    if let (Scope::Since(_), Some(db)) = (scope, history_db.as_ref()) {
        // Optional evidence must never prevent ordinary chat discovery.
        let _ = creations::collect(db, &mut tasks);
    }
    Ok(tasks)
}
#[cfg(test)]
#[path = "discovery/tests.rs"]
mod tests;

pub(crate) fn indexed_history(profile: &Value) -> bool {
    db(profile, "thread_history_")
        .ok()
        .flatten()
        .is_some_and(|db| db.table_exists(None, "thread_items").unwrap_or(false))
}
