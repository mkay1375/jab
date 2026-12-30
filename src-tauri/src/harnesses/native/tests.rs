use super::super::{claude, cursor, opencode, Status};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[test]
fn claude_checkpoints_complete_records_and_reconciles_rewrites() {
    let dir = tempfile::tempdir().unwrap();
    let profile = json!({"home":dir.path()});
    let path = dir.path().join("projects/demo/s.jsonl");
    let user = r#"{"sessionId":"s","version":"2.1.331","type":"user","uuid":"u","message":{"content":"Hello"}}"#;
    let reply = r#"{"sessionId":"s","type":"assistant","uuid":"a","message":{"content":[{"type":"thinking","text":"hidden"},{"type":"text","text":"Hi"}],"stop_reason":"end_turn"}}"#;
    write(&path, &format!("{user}\n{reply}"));
    let first = claude::scan(&profile, None, &Value::Null).unwrap();
    assert_eq!(first.changes["s"]["offset"], user.len() + 1);
    assert_eq!(first.sessions[0].messages.len(), 1);
    write(&path, &format!("{user}\n{reply}\n{reply}\n"));
    let second = claude::scan(&profile, None, &first.changes).unwrap();
    assert_eq!(second.sessions[0].messages.len(), 2);
    assert_eq!(second.sessions[0].messages[1].text, "Hi");
    assert_eq!(second.sessions[0].status, Status::Completed);
    assert!(claude::scan(&profile, None, &second.changes)
        .unwrap()
        .sessions
        .is_empty());
    write(&path, &format!("{user}\n"));
    let truncated = claude::scan(&profile, None, &second.changes).unwrap();
    assert_eq!(truncated.sessions[0].messages.len(), 1);
    assert_eq!(truncated.sessions[0].status, Status::Unknown);
    write(&path, &format!("{}\n", user.replace("2.1.331", "3.0.0")));
    assert!(claude::scan(&profile, None, &truncated.changes).is_err());
}

#[test]
fn cursor_keeps_stores_separate_and_rechecks_workspace_collisions() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let profile = json!({"home":home});
    let (base, slug, cwd) = if cfg!(windows) {
        (
            "file:///C:/workspace",
            "C-workspace-demo-project",
            r"C:\workspace\demo-project",
        )
    } else {
        (
            "file:///workspace",
            "workspace-demo-project",
            "/workspace/demo-project",
        )
    };
    let path = home.join(format!("projects/{slug}/agent-transcripts/s/s.jsonl"));
    write(
        &path,
        "{\"role\":\"user\",\"content\":\"<user_query>Hi</user_query>\"}\n",
    );
    write(&home.join("acp-sessions/s/meta.json"), r#"{"title":"ACP"}"#);
    write(
        &home.join("workspaceStorage/1/workspace.json"),
        &json!({"folder":format!("{base}/demo-project")}).to_string(),
    );
    let first = cursor::scan(&profile, None, &Value::Null).unwrap();
    let session = &first.sessions[0];
    assert_eq!(session.title, "Hi");
    assert_eq!(session.cwd.as_deref(), Some(cwd));
    assert_eq!(session.status, Status::Unknown);
    write(
        &home.join("workspaceStorage/2/workspace.json"),
        &json!({"folder":format!("{base}/demo/project")}).to_string(),
    );
    let second = cursor::scan(&profile, None, &first.changes).unwrap();
    assert_eq!(second.sessions[0].cwd, None);
    write(
        &home.join("chats/bucket/s/meta.json"),
        &json!({"chatId":"s","title":"CLI","cwd":cwd}).to_string(),
    );
    let third = cursor::scan(&profile, None, &second.changes).unwrap();
    assert_eq!(third.sessions[0].cwd.as_deref(), Some(cwd));
    let acp = cursor::scan(
        &json!({"home":home.join("acp-sessions")}),
        None,
        &Value::Null,
    )
    .unwrap();
    assert_eq!(acp.sessions[0].title, "ACP");
    assert!(!acp.capabilities.history);
    assert!(acp.sessions[0].messages.is_empty());
}

#[test]
fn cursor_pages_and_detects_late_updates_before_last_id() {
    let dir = tempfile::tempdir().unwrap();
    let profile = json!({"home":dir.path()});
    let folder = dir.path().join("projects/demo/agent-transcripts");
    for i in 0..51 {
        write(
            &folder.join(format!("{i:02}.jsonl")),
            "{\"role\":\"user\",\"content\":\"Hi\"}\n",
        );
    }
    let first = cursor::scan(&profile, None, &Value::Null).unwrap();
    assert_eq!(first.sessions.len(), 50);
    write(
        &folder.join("00.jsonl"),
        "{\"role\":\"assistant\",\"content\":\"Late reply\"}\n",
    );
    let second = cursor::scan(&profile, first.next.as_deref(), &first.changes).unwrap();
    assert_eq!(second.sessions.len(), 1);
    let third = cursor::scan(&profile, None, &second.changes).unwrap();
    assert_eq!(third.sessions.len(), 1);
    assert_eq!(third.sessions[0].messages[0].text, "Late reply");
}

#[test]
fn opencode_reads_wal_without_touching_shared_memory_and_rechecks_parts() {
    let dir = tempfile::tempdir().unwrap();
    let profile = json!({"home":dir.path()});
    let db = Connection::open(dir.path().join("opencode.db")).unwrap();
    db.execute_batch(r#"
        PRAGMA journal_mode=WAL;
        CREATE TABLE session(id,title,directory,time_created,time_updated,version,parent_id,time_archived);
        CREATE TABLE message(id,session_id,time_created,data);
        CREATE TABLE part(id,session_id,message_id,data);
        INSERT INTO session VALUES ('s','Demo','/workspace/demo',1,2,'1.19.6',NULL,NULL);
        INSERT INTO message VALUES ('m','s',2,'{"role":"assistant","finish":"stop","time":{"completed":3}}');
        INSERT INTO part VALUES ('p','s','m','{"type":"text","text":"Hello"}');
    "#).unwrap();
    let shm = dir.path().join("opencode.db-shm");
    let before = fs::read(&shm).unwrap();
    let first = opencode::scan(&profile, None, &Value::Null).unwrap();
    assert_eq!(fs::read(&shm).unwrap(), before);
    assert_eq!(first.sessions[0].status, Status::Completed);
    db.execute_batch(r#"BEGIN IMMEDIATE; UPDATE part SET data='{"type":"text","text":"Edited"}';"#)
        .unwrap();
    let during = opencode::scan(&profile, None, &Value::Null).unwrap();
    assert_eq!(during.sessions[0].messages[0].text, "Hello");
    db.execute_batch("COMMIT").unwrap();
    let second = opencode::scan(&profile, None, &first.changes).unwrap();
    assert_eq!(second.sessions[0].messages[0].text, "Edited");
    db.execute_batch("UPDATE session SET version='2.0.0'")
        .unwrap();
    assert!(opencode::scan(&profile, None, &second.changes).is_err());
}

#[cfg(unix)]
#[test]
fn refuses_external_transcripts_and_sqlite_sidecars() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let profile = json!({"home":dir.path()});
    symlink(outside.path(), dir.path().join("projects")).unwrap();
    assert!(cursor::scan(&profile, None, &Value::Null).is_err());
    assert!(claude::scan(&profile, None, &Value::Null).is_err());
    write(&dir.path().join("opencode.db"), "");
    symlink(outside.path(), dir.path().join("opencode.db-wal")).unwrap();
    assert!(opencode::scan(&profile, None, &Value::Null).is_err());
}
