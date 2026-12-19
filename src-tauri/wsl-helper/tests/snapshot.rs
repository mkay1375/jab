//! Exercise actual helper startup and framing with a disposable Linux-style profile.
#[path = "../../src/wsl/protocol.rs"]
mod protocol;

use anyhow::Result;
use protocol::*;
use rusqlite::Connection;
use serde_json::Value;
use std::process::{Command, Stdio};

fn scan(home: &std::path::Path, id: u64) -> Result<Value> {
    let mut child = Command::new(env!("CARGO_BIN_EXE_jab-wsl"))
        .env("HOME", home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut output = child.stdout.take().unwrap();
    let hello: Hello = read(&mut output)?;
    assert_eq!(hello.version, VERSION);
    write(
        child.stdin.take().unwrap(),
        &Request {
            version: VERSION,
            id,
            profile: "sample".into(),
            home: None,
            operation: Operation::Discover { since: 0 },
        },
    )?;
    let response: Response = read(output)?;
    assert!(child.wait()?.success());
    assert_eq!(response.version, VERSION);
    assert_eq!(response.id, id);
    response
        .result
        .map_err(|_| anyhow::anyhow!("Synthetic discovery failed"))
}

#[test]
fn fresh_helper_reconciles_synthetic_state() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = temp.path().join("Démo User");
    let profile = home.join(".codex");
    std::fs::create_dir_all(&profile)?;
    let db = Connection::open(profile.join("state_1.sqlite"))?;
    db.execute_batch(
        "CREATE TABLE threads(id,created_at,updated_at,source,archived,name);
    INSERT INTO threads VALUES ('same',1,2,'cli',0,'Before');",
    )?;
    let before = scan(&home, 1)?;
    assert_eq!(before[0]["title"], "Before");
    db.execute_batch("UPDATE threads SET name='After', updated_at=3")?;
    let after = scan(&home, 2)?;
    assert_eq!(after[0]["title"], "After");
    assert_eq!(before[0]["threadId"], after[0]["threadId"]);
    assert_eq!(after[0]["instanceId"], "sample");
    Ok(())
}
