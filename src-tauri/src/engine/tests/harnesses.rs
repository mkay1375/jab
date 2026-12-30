use super::*;
use rusqlite::Connection;
use std::fs;

#[test]
fn codex_reads_committed_wal_without_changing_sources() -> Result<()> {
    // Avoid inheriting platform::profiles defaults, hooks, sockets or credentials.
    let root = tempfile::tempdir()?;
    let mut child = std::process::Command::new(std::env::current_exe()?);
    child.env_clear().current_dir(root.path()).args([
        "--ignored",
        "--exact",
        "engine::tests::harnesses::isolated_codex",
    ]);
    for key in [
        "HOME",
        "USERPROFILE",
        "JAB_CODEX_HOME",
        "TMP",
        "TEMP",
        "TMPDIR",
        "XDG_DATA_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_STATE_HOME",
        "APPDATA",
        "LOCALAPPDATA",
    ] {
        let path = root.path().join(key);
        fs::create_dir(&path)?;
        child.env(key, path);
    }
    #[cfg(windows)]
    child.env("SystemRoot", std::env::var_os("SystemRoot").unwrap());
    let result = child.output()?;
    assert!(
        result.status.success()
            && String::from_utf8_lossy(&result.stdout).contains("test result: ok. 1 passed;")
    );
    Ok(())
}

#[test]
#[ignore = "spawned in an empty environment by the Codex WAL test"]
fn isolated_codex() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let board_dir = dir.path().join("board");
    fs::create_dir(&board_dir)?;
    let mut board = Board::new(Store::open(&board_dir, None)?)?;
    board.profiles.clear();
    let mut writers = vec![];
    let mut sources = vec![];
    for name in ["alpha", "beta"] {
        let home = dir.path().join(name);
        fs::create_dir(&home)?;
        let profile = json!({"id":name,"name":name,"home":home,"enabled":true});
        board.profiles.push(profile.clone());
        let state = Connection::open(home.join("state_10.sqlite"))?;
        let history = Connection::open(home.join("thread_history_1.sqlite"))?;
        let rollout = home.join("same.jsonl");
        fs::write(&rollout, concat!(
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"same\"}}\n",
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"turn_id\":\"turn\"}}\n"
        ))?;
        state.execute_batch(
            "PRAGMA journal_mode=WAL;
            CREATE TABLE threads(id,created_at,updated_at,source,archived,name,cwd,rollout_path);",
        )?;
        state.execute(
            "INSERT INTO threads VALUES ('same',?1,?1,'cli',0,?2,'/workspace/demo-project',?3)",
            rusqlite::params![now() / 1000, name, rollout.to_str()],
        )?;
        history.execute_batch(r#"PRAGMA journal_mode=WAL;
            CREATE TABLE thread_turns(thread_id,status,rollout_ordinal,turn_id,started_at,completed_at,final_agent_item_id);
            CREATE TABLE thread_items(thread_id,rollout_ordinal,item_id,item_type,item_json);
            INSERT INTO thread_turns VALUES ('same','completed',1,'turn',10,20,2);
            INSERT INTO thread_items VALUES ('same',1,1,'userMessage','{"type":"userMessage","content":[{"type":"text","text":"Check"}]}');"#)?;
        history.execute(
            "INSERT INTO thread_items VALUES ('same',2,2,'agentMessage',?1)",
            [json!({"type":"agentMessage","text":name}).to_string()],
        )?;
        writers.push((state, history));
        for file in [
            "same.jsonl",
            "state_10.sqlite",
            "state_10.sqlite-wal",
            "thread_history_1.sqlite",
            "thread_history_1.sqlite-wal",
        ] {
            let path = home.join(file);
            sources.push((path.clone(), fs::read(path)?));
        }
        let rows = crate::discovery::discover(&profile, 0, &[])?.0;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["codexStatus"], "Last turn completed");
        board.merge(&profile, rows, &index(board.visible()?))?;
    }
    let profiles = board.profiles.clone();
    drop(board);
    let mut board = Board::new(Store::open(&board_dir, None)?)?;
    board.profiles = profiles;
    assert_eq!(board.visible()?.len(), 2);
    for profile in &board.profiles {
        let name = text(&profile["id"]);
        let card = board.find(&format!("{name}-same"))?;
        assert_eq!(card["instanceId"], name);
        let page = crate::discovery::conversation(profile, "same", None)?;
        assert_eq!(
            page["messages"],
            json!([{"role":"You","text":"Check"},{"role":"Codex","text":name}])
        );
    }
    for (path, bytes) in sources {
        assert!(fs::read(path)? == bytes);
    }
    Ok(())
}
