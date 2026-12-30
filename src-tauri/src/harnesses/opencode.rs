//! OpenCode v1 stores message headers and text parts separately.
use super::{native::*, Page, Session, Status};
use anyhow::{ensure, Context, Result};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;

const STORE: &str = "opencode.db";
const WAL: &str = "opencode.db-wal";

fn revision(home: &Path) -> Result<Value> {
    info(&home.join("opencode.db-shm"))?;
    ensure!(
        info(&home.join("opencode.db-journal"))?.is_none(),
        "OpenCode database has an active rollback journal"
    );
    let db = info(&home.join(STORE))?.context("OpenCode database not found")?;
    let wal = info(&home.join(WAL))?;
    Ok(json!([stamp(&db), wal.as_ref().map(stamp)]))
}

pub(crate) fn scan(profile: &Value, page: Option<&str>, changes: &Value) -> Result<Page> {
    let home = root(profile)?;
    let before = revision(&home)?;
    if page.is_none() && changes["revision"] == before {
        let mut out = super::native::page(true);
        out.changes = changes.clone();
        return Ok(out);
    }
    // Even SQLITE_OPEN_READONLY can create a shared-memory file. Give SQLite
    // only private copies. immutable=1 on the original would miss WAL commits.
    let mut temp_builder = tempfile::Builder::new();
    temp_builder.prefix("jab-history-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp_builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let temp = temp_builder
        .tempdir()
        .ok()
        .context("Cannot allocate database snapshot")?;
    let mut remaining = 512 * MIB as u64;
    for name in [STORE, WAL] {
        let path = home.join(name);
        if info(&path)?.is_none() {
            continue;
        }
        let mut file = open(&home, &path)?.take(remaining + 1);
        let mut copy = std::fs::File::create(temp.path().join(name))
            .ok()
            .context("Cannot create database snapshot")?;
        let copied = std::io::copy(&mut file, &mut copy)
            .ok()
            .context("Cannot read OpenCode snapshot")?;
        remaining = remaining
            .checked_sub(copied)
            .context("OpenCode snapshot exceeds 512 MiB")?;
    }
    ensure!(
        revision(&home)? == before,
        "OpenCode changed during snapshot. Retry"
    );
    let db = Connection::open_with_flags(temp.path().join(STORE), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .ok()
        .context("Cannot open OpenCode snapshot")?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")
        .ok()
        .context("Cannot initialize OpenCode reader")?;
    let mut out = history(&db, page).map_err(|_| {
        anyhow::anyhow!(
            "Unsupported or unreadable OpenCode v1 history. Check schema, version and size limits."
        )
    })?;
    // A write between pages requires another complete cycle for earlier IDs.
    let first = if page.is_none() {
        before.clone()
    } else {
        changes["pending"].clone()
    };
    out.changes = if out.next.is_some() {
        json!({"pending":first})
    } else if first == before {
        json!({"revision":before})
    } else {
        Value::Null
    };
    Ok(out)
}

fn history(db: &Connection, after: Option<&str>) -> Result<Page> {
    let tables: i64 = db.query_row(
        "SELECT count(*) FROM sqlite_schema
         WHERE type='table' AND name IN ('session','message','part')",
        [],
        |row| row.get(0),
    )?;
    // Check both layouts even for an empty session list.
    db.prepare("SELECT id, session_id, time_created, data FROM message LIMIT 0")?;
    db.prepare("SELECT id, session_id, message_id, data FROM part LIMIT 0")?;
    ensure!(tables == 3, "Missing tables");
    let mut stmt = db.prepare(
        "SELECT id,title,directory,time_created,time_updated,version FROM session
        WHERE id>?1 AND parent_id IS NULL AND time_archived IS NULL ORDER BY id LIMIT 51",
    )?;
    let mut rows = stmt.query([after.unwrap_or_default()])?;
    let mut out = page(true);
    let mut budget = 8 * MIB;
    while let Some(row) = rows.next()? {
        if out.sessions.len() == 50 {
            out.next = out.sessions.last().map(|s| s.id.clone());
            break;
        }
        let version: String = row.get(5)?;
        ensure!(version.starts_with("1."), "Unsupported session version");
        let mut session = Session {
            id: row.get(0)?,
            title: row.get(1)?,
            cwd: row.get::<_, Option<String>>(2)?.filter(|s| !s.is_empty()),
            created_at: row.get(3)?,
            updated_at: row.get(4)?,
            metadata: json!({"format":"opencode-sqlite-v1","version":version}),
            ..Default::default()
        };
        ensure!(session.id.len() <= 1024, "Invalid ID");
        messages(db, &mut session)?;
        let size = serde_json::to_vec(&session)?.len();
        ensure!(size <= 8 * MIB, "History too large");
        if size > budget {
            out.next = out.sessions.last().map(|s| s.id.clone());
            break;
        }
        budget -= size;
        out.sessions.push(session);
    }
    Ok(out)
}

fn messages(db: &Connection, session: &mut Session) -> Result<()> {
    let mut headers=db.prepare_cached("SELECT id,time_created,data FROM message WHERE session_id=?1 ORDER BY time_created,id LIMIT 10001")?;
    let mut parts = db.prepare_cached(
        "SELECT data FROM part WHERE session_id=?1 AND message_id=?2 ORDER BY id LIMIT 20001",
    )?;
    let mut rows = headers.query([&session.id])?;
    let mut remaining = 32 * MIB;
    let mut count = 0;
    let mut part_count = 0;
    while let Some(row) = rows.next()? {
        count += 1;
        ensure!(count <= 10000, "Message limit");
        let data = row.get_ref(2)?.as_str()?;
        remaining = remaining.checked_sub(data.len()).context("Byte limit")?;
        let header: Value = serde_json::from_str(data)?;
        let Some(role @ ("user" | "assistant")) = header["role"].as_str() else {
            continue;
        };
        let at = header["time"]["created"].as_i64().or(row.get(1)?);
        session.status = match role {
            "assistant" if !header["error"].is_null() => Status::Failed,
            "assistant" if header["finish"] == "stop" && header["time"]["completed"].is_i64() => {
                Status::Completed
            }
            _ => Status::Unknown,
        };
        let mut text = Vec::new();
        let mut blocks = parts.query([session.id.as_str(), row.get_ref(0)?.as_str()?])?;
        while let Some(block) = blocks.next()? {
            part_count += 1;
            ensure!(part_count <= 20000, "Part limit");
            let data = block.get_ref(0)?.as_str()?;
            remaining = remaining.checked_sub(data.len()).context("Byte limit")?;
            let part: Value = serde_json::from_str(data)?;
            if part["type"] == "text" && part["synthetic"] != true && part["ignored"] != true {
                if let Some(value) = part["text"].as_str() {
                    text.push(value.to_owned())
                }
            }
        }
        let updated = session.updated_at;
        push(session, role, text.join("\n"), at);
        session.updated_at = updated.max(at).max(header["time"]["completed"].as_i64());
    }
    Ok(())
}
