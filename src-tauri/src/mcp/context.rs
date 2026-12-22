//! Conversation reads run outside the board lock, only for already scoped tasks.
use anyhow::{anyhow, ensure, Context, Result};
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

type Row = (Value, Value);
pub(super) const PAGE_LIMIT: usize = 6;
const TEXT_LIMIT: usize = 24 * 1024;
const MAX_HITS: usize = 20;

// A source page can contain more text than fits in one tool result. Resume
// backwards from its newest message, including within a single large message.
#[derive(Default, Deserialize, Serialize)]
struct Cursor {
    task: String,
    before: Option<String>,
    skipped: usize,
    bytes: usize,
}

impl Cursor {
    fn parse(args: &Value, row: &Row) -> Result<Self> {
        let task = row.0["id"].as_str().context("Missing task ID.")?;
        let Some(input) = args.get("before").filter(|s| !s.is_null()) else {
            return Ok(Self {
                task: task.to_owned(),
                ..Self::default()
            });
        };
        let invalid = "Invalid message cursor. Restart pagination.";
        let text = input.as_str().context(invalid)?;
        ensure!(text.len() <= 8192, invalid);
        let cursor: Self = serde_json::from_str(text).map_err(|_| anyhow!(invalid))?;
        ensure!(
            cursor.task == task && cursor.before.as_ref().is_none_or(|s| s.len() <= 2048),
            invalid
        );
        Ok(cursor)
    }

    fn advance(&mut self, page: &Value) -> bool {
        self.skipped = 0;
        self.bytes = 0;
        let next = page["nextCursor"].as_str().filter(|s| !s.is_empty());
        if next.is_none() || next == self.before.as_deref() {
            return false;
        }
        self.before = next.map(str::to_owned);
        true
    }
}

fn read((task, profile): &Row, before: Option<&str>) -> Result<Value> {
    let thread = task["threadId"]
        .as_str()
        .context("No conversation attached.")?;
    let reader = if profile["distro"].is_string() {
        crate::wsl::conversation
    } else {
        crate::discovery::conversation
    };
    reader(profile, thread, before).map_err(|_| anyhow!("Conversation unavailable."))
}

fn messages(page: &Value) -> impl Iterator<Item = (&str, &str)> {
    page["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .filter_map(|m| {
            let role = match m["role"].as_str()? {
                "You" => "user",
                "Codex" => "assistant",
                _ => return None,
            };
            Some((role, m["text"].as_str()?))
        })
}

fn context(row: &Row) -> Value {
    let start = Instant::now();
    let mut cursor = Cursor::default();
    let mut original = None;
    let mut latest = None;
    let mut reply = None;
    let mut complete = false;
    for _ in 0..PAGE_LIMIT {
        let Ok(page) = read(row, cursor.before.as_deref()) else {
            break;
        };
        for (role, text) in messages(&page) {
            if role == "user" {
                let excerpt = text.chars().take(600).collect::<String>();
                latest.get_or_insert_with(|| excerpt.clone());
                original = Some(excerpt);
            } else if reply.is_none() {
                reply = Some(text.chars().take(600).collect::<String>());
            }
        }
        if !cursor.advance(&page) {
            complete = page["nextCursor"].as_str().is_none_or(str::is_empty);
            break;
        }
        if start.elapsed() >= Duration::from_secs(3) {
            break;
        }
    }
    // Never call a mid-conversation request the original.
    json!({"originalRequest":original.filter(|_|complete),"latestRequest":latest,
        "latestReply":reply,"partial":!complete || (latest.is_none() && reply.is_none())})
}

fn transcript(row: &Row, args: &Value) -> Result<Value> {
    let mut cursor = Cursor::parse(args, row)?;
    let page = read(row, cursor.before.as_deref())?;
    let mut output = vec![];
    let mut remaining = TEXT_LIMIT;
    let mut partial = false;
    for (role, text) in messages(&page).skip(cursor.skipped) {
        if output.len() == 50 || remaining < 4 {
            partial = true;
            break;
        }
        let end = text
            .len()
            .checked_sub(cursor.bytes)
            .context("Invalid cursor.")?;
        let start = text.ceil_char_boundary(end.saturating_sub(remaining));
        let fragment = text.get(start..end).context("Invalid cursor.")?;
        output.push(json!({"role":role,"text":fragment,"fragment":start>0 || cursor.bytes>0}));
        remaining -= fragment.len();
        if start > 0 {
            cursor.bytes += fragment.len();
            partial = true;
            break;
        }
        cursor.skipped += 1;
        cursor.bytes = 0;
    }
    output.reverse();
    let next = (partial || cursor.advance(&page))
        .then(|| serde_json::to_string(&cursor))
        .transpose()?;
    Ok(json!({"messages":output,"nextCursor":next}))
}

fn search(rows: &[Row], args: &Value) -> Result<Value> {
    let query = args["query"].as_str().unwrap_or_default().trim();
    ensure!(
        !query.is_empty() && query.chars().count() <= 256,
        "Enter a search term of 1–256 characters."
    );
    let pattern = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()?;
    let mut offset = usize::try_from(args["offset"].as_u64().unwrap_or(0))?;
    let mut matches = vec![];
    let mut unavailable = vec![];
    let mut cursor = rows
        .get(offset)
        .map(|row| Cursor::parse(args, row))
        .transpose()?;
    let start = Instant::now();

    for _ in 0..PAGE_LIMIT {
        let Some(row) = rows.get(offset) else { break };
        let current = cursor.get_or_insert_with(|| Cursor {
            task: row.0["id"].as_str().unwrap_or_default().into(),
            ..Cursor::default()
        });
        ensure!(current.bytes == 0, "Invalid search cursor.");
        let mut more = false;
        if let Ok(page) = read(row, current.before.as_deref()) {
            for (role, text) in messages(&page).skip(current.skipped) {
                if matches.len() == MAX_HITS {
                    more = true;
                    break;
                }
                current.skipped += 1;
                if let Some(hit) = pattern.find(text) {
                    let from = text.ceil_char_boundary(hit.start().saturating_sub(200));
                    let to = text.floor_char_boundary((hit.end() + 200).min(text.len()));
                    matches
                        .push(json!({"taskId":row.0["id"],"role":role,"snippet":&text[from..to]}));
                }
            }
            more = more || current.advance(&page);
        } else {
            unavailable.push(row.0["id"].clone());
        }
        if !more {
            offset += 1;
            cursor = None;
        }
        if matches.len() == MAX_HITS || start.elapsed() >= Duration::from_secs(3) {
            break;
        }
    }
    let next = cursor.as_ref().map(serde_json::to_string).transpose()?;
    Ok(
        json!({"matches":matches,"unavailable":unavailable,"nextOffset":(offset<rows.len()).then_some(offset),"nextCursor":next}),
    )
}

pub(super) fn query(
    name: &str,
    args: &Value,
    rows: Vec<Row>,
    excerpts: bool,
    chats: bool,
) -> Result<Value> {
    let first = || rows.first().context("Task unavailable.");
    if name == "get_task_context" {
        return Ok(if excerpts || chats {
            context(first()?)
        } else {
            json!({})
        });
    }
    ensure!(chats, "Conversation access is disabled.");
    match name {
        "get_task_messages" => transcript(first()?, args),
        "search_messages" => search(&rows, args),
        _ => anyhow::bail!("Unknown conversation tool."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn fixture() -> Result<(tempfile::TempDir, Connection, Row)> {
        let home = tempfile::tempdir()?;
        let db = Connection::open(home.path().join("thread_history_1.sqlite"))?;
        db.execute_batch("CREATE TABLE thread_items(thread_id,rollout_ordinal INTEGER PRIMARY KEY,item_type,item_json);")?;
        let row = (
            json!({"id":"task","threadId":"thread"}),
            json!({"home":home.path()}),
        );
        Ok((home, db, row))
    }

    fn add(db: &Connection, item: Value) -> Result<()> {
        db.execute(
            "INSERT INTO thread_items(thread_id,item_type,item_json) VALUES ('thread',?,?)",
            [item["type"].as_str().unwrap(), &item.to_string()],
        )?;
        Ok(())
    }

    #[test]
    fn excerpts_are_separate_from_full_chat_grants() -> Result<()> {
        let (_home, db, row) = fixture()?;
        add(
            &db,
            json!({"type":"userMessage","content":[{"type":"text","text":"Original"}]}),
        )?;
        for _ in 0..50 {
            add(&db, json!({"type":"agentMessage","text":"Middle"}))?;
        }
        add(
            &db,
            json!({"type":"userMessage","content":[{"type":"text","text":"Latest"}]}),
        )?;
        add(&db, json!({"type":"agentMessage","text":"🙂".repeat(900)}))?;
        let run = |name, excerpts| query(name, &json!({}), vec![row.clone()], excerpts, false);
        assert_eq!(run("get_task_context", false)?, json!({}));
        assert!(run("get_task_messages", true).is_err());
        assert!(run("search_messages", true).is_err());
        let result = run("get_task_context", true)?;
        assert_eq!(result["originalRequest"], "Original");
        assert_eq!(result["latestRequest"], "Latest");
        assert_eq!(result["latestReply"], "🙂".repeat(600));
        assert_eq!(result["partial"], false);
        Ok(())
    }

    #[test]
    fn full_message_pages_preserve_long_unicode_text() -> Result<()> {
        let (_home, db, row) = fixture()?;
        let text = "🌷".repeat(8000) + "!";
        add(&db, json!({"type":"agentMessage","text":text}))?;
        let page = transcript(&row, &json!({}))?;
        let args = json!({"before":page["nextCursor"]});
        let older = transcript(&row, &args)?;
        assert!(older["nextCursor"].is_null());
        assert_eq!(
            older["messages"][0]["text"].as_str().unwrap().to_string()
                + page["messages"][0]["text"].as_str().unwrap(),
            text
        );
        let mut other = row;
        other.0["id"] = json!("another");
        assert!(transcript(&other, &args).is_err());
        Ok(())
    }

    #[test]
    fn literal_search_continues_across_pages_and_tasks() -> Result<()> {
        let (_home, db, row) = fixture()?;
        for i in 0..51 {
            add(
                &db,
                json!({"type":"agentMessage","text":format!("A.* {i}")}),
            )?;
        }
        add(&db, json!({"type":"agentMessage","text":"Absent"}))?;
        let mut other = row.clone();
        other.0["id"] = json!("second");
        other.0["threadId"] = json!("second");
        db.execute("INSERT INTO thread_items(thread_id,item_type,item_json) VALUES ('second','agentMessage',?)",[json!({"type":"agentMessage","text":"A.* last"}).to_string()])?;
        let rows = [row, other];
        let mut args = json!({"query":"a.*"});
        let mut hits = vec![];
        for _ in 0..3 {
            let result = search(&rows, &args)?;
            hits.extend(result["matches"].as_array().unwrap().iter().cloned());
            args["offset"] = result["nextOffset"].clone();
            args["before"] = result["nextCursor"].clone();
        }
        assert_eq!(hits.len(), 52);
        assert_eq!(hits[0]["snippet"], "A.* 50");
        assert_eq!(hits[50]["snippet"], "A.* 0");
        assert_eq!(hits[51]["taskId"], "second");
        assert!(args["offset"].is_null());
        Ok(())
    }
}
