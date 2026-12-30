use super::*;
use crate::{
    registry::{allow_test_command, grant},
    storage::Store,
};
use std::fs;
use uuid::Uuid;

fn fixture(dir: &std::path::Path) -> Result<Arc<Engine>> {
    let mut b = Board::new(Store::open(dir, None)?)?;
    for p in b.profiles.iter_mut().filter(|p| kind(p) == "codex") {
        p["enabled"] = json!(false);
    }
    Ok(Arc::new(Engine {
        state: Mutex::new(b),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    }))
}

fn request(e: &Arc<Engine>, action: &str, body: Value) -> Result<Value> {
    e.execute(action, serde_json::from_value(json!({"body":body}))?)
}

#[test]
fn disabling_a_failed_codex_profile_clears_its_sync_error() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = fixture(dir.path())?;
    let disabled = platform::public_profiles(&e.lock().profiles);
    let id = text(&disabled[0]["id"]).to_owned();
    {
        let mut b = e.lock();
        b.profiles[0]["enabled"] = json!(true);
        b.sources[&id] = json!("History unavailable");
        b.unavailable_profiles.insert(id.clone());
    }
    request(&e, "instances", disabled)?;
    assert!(!e.lock().unavailable_profiles.contains(&id));
    e.sync()?;
    assert!(e.lock().snapshot()?["sources"][id].is_null());
    Ok(())
}

#[test]
fn harnesses_native_consent_binds_the_command_and_replay_policy() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let e = fixture(temp.path())?;
    // Inert file. No child is ever launched.
    let binary = temp.path().join("fake.exe");
    fs::write(&binary, b"original")?;
    let config = json!({"version":1,"executable":binary,"args":["--stdio"],"readOnlyLoad":false});
    for change in [
        json!({"args":["--different"]}),
        json!({"readOnlyLoad":true}),
    ] {
        let mut modified = config.clone();
        extend(&mut modified, change);
        allow_test_command(&mut e.lock(), &config);
        let mut body = json!({"harness":"acp","config":modified,"trusted":true});
        let err = request(&e, "agents_check", body.clone()).unwrap_err();
        assert_eq!(err.to_string(), "Command was not approved.");
        body["name"] = json!("Demo");
        body["enabled"] = json!(true);
        body["proof"] = json!("forged");
        assert!(request(&e, "instances", json!([body])).is_err());
    }
    Ok(())
}

#[test]
fn harnesses_grants_and_pages_are_scoped_and_atomic() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let home = root.path().canonicalize()?;
    let mut p = json!({"harness":"jsonl","home":home,"name":"Demo","enabled":true,
        "config":serde_json::from_str::<Value>(include_str!("../../../test/harnesses/mapping.json"))?});
    fs::write(
        home.join("one.jsonl"),
        concat!(
            r#"{"session":"s1","at":"2026-01-02T03:04:05Z","cwd":"/workspace/demo-project","role":"assistant","text":"Checking tests","state":"busy"}"#,
            "\n"
        ),
    )?;
    let selected = grant(&mut e.lock(), &p)?;
    extend(&mut p, selected);
    for change in [
        json!({"harness":"cursor"}),
        json!({"home":db.path()}),
        json!({"distro":"other"}),
    ] {
        let mut forged = p.clone();
        extend(&mut forged, change);
        assert!(request(&e, "agents_preview", forged).is_err());
    }
    p["proof"] = request(&e, "agents_preview", p.clone())?["proof"].clone();
    let mut forged = p.clone();
    forged["config"]["running"] = json!("another");
    let defaults = platform::public_profiles(&e.lock().profiles);
    let save = |profile: &Value| -> Result<Value> {
        let mut rows = defaults.clone();
        rows.as_array_mut().unwrap().push(profile.clone());
        request(&e, "instances", rows)
    };
    assert!(save(&forged).is_err());
    let mut pending = p.clone();
    let pending_ticket = grant(&mut e.lock(), &pending)?;
    extend(&mut pending, pending_ticket);
    pending["proof"] = request(&e, "agents_preview", pending.clone())?["proof"].clone();
    let mut unrelated = json!({"harness":"claude","home":home,"name":"Other","enabled":true});
    let other_ticket = grant(&mut e.lock(), &unrelated)?;
    extend(&mut unrelated, other_ticket);
    let saved = save(&p)?;
    assert!(request(&e, "agents_preview", p.clone()).is_err());
    let id = saved["instances"].as_array().unwrap().last().unwrap()["id"].clone();
    assert!(id.is_string());
    let cursor = format!("monitor.v1.cursor.{}", text(&id));
    let todo = json!({"action":"save","id":Uuid::new_v4().to_string(),"instanceId":id,"cwd":home,"prompt":"Fixture"});
    assert!(request(&e, "todo", todo)
        .unwrap_err()
        .to_string()
        .contains("Codex instance"));
    assert!(request(&e, "todo_skills", json!({"instanceId":id,"cwd":home})).is_err());

    e.lock().store.db.execute_batch(
        "CREATE TEMP TRIGGER fail_cursor BEFORE INSERT ON settings
        WHEN NEW.key GLOB 'monitor.v1.cursor.*' BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    )?;
    e.sync()?;
    {
        let b = e.lock();
        assert!(b.store.tasks()?.is_empty());
        assert!(b.store.setting(&cursor)?.is_null());
        assert!(b
            .store
            .session_id("local", "jsonl", text(&id), "s1")?
            .is_none());
        assert!(b.sources[text(&id)].is_string());
        b.store.db.execute_batch("DROP TRIGGER fail_cursor;")?;
    }
    e.sync()?;
    let task = {
        let b = e.lock();
        let task = b
            .store
            .session_id("local", "jsonl", text(&id), "s1")?
            .unwrap();
        assert!(b.store.task_id("local", text(&id), "s1")?.is_none());
        assert!(b.store.setting(&cursor)?["seen"] == true);
        let mut row = b.find(&task)?;
        row["note"] = json!("Keep");
        row["customTitle"] = json!("Local title");
        row["linkSource"] = json!("manual");
        row["pull"] = json!({"host":"github.com","owner":"demo","name":"project","number":42});
        b.store.put(&row)?;
        task
    };
    let mut paused = saved["instances"].clone();
    paused.as_array_mut().unwrap().last_mut().unwrap()["enabled"] = json!(false);
    e.lock().sources[text(&id)] = json!("stale warning");
    request(&e, "instances", paused)?;
    let snapshot = e.lock().snapshot()?;
    assert!(snapshot["sources"][text(&id)].is_null());
    assert_eq!(snapshot["tasks"][0]["sourceStatus"], "stale");
    assert_eq!(snapshot["tasks"][0]["title"], "Local title");
    assert_eq!(
        task_action(&e, "conversation", &task, Value::Null)?["messages"][0]["text"],
        "Checking tests"
    );
    task_action(&e, "later", &task, json!({"later":true}))?;
    request(&e, "instances", defaults.clone())?;
    assert!(task_action(&e, "conversation", &task, Value::Null).is_err());
    let snapshot = e.lock().snapshot()?;
    assert_eq!(snapshot["tasks"][0]["sourceStatus"], "stale");
    assert_eq!(snapshot["tasks"][0]["later"], true);
    assert_eq!(snapshot["tasks"][0]["pull"]["number"], 42);
    task_action(&e, "rename", &task, json!({"title":"After removal"}))?;
    {
        let b = e.lock();
        assert!(b.store.setting(&cursor)?.is_null());
        assert!(b
            .store
            .setting(&format!("monitor.v1.transcript.{task}"))?
            .is_null());
    }
    assert!(save(&p).is_err());
    assert!(request(&e, "agents_preview", pending.clone()).is_err());
    request(&e, "agents_preview", unrelated)?;
    let ticket = grant(&mut e.lock(), &p)?;
    extend(&mut p, ticket);
    pending["grant"] = p["grant"].clone();
    assert!(save(&pending).is_err());
    p["proof"] = request(&e, "agents_preview", p.clone())?["proof"].clone();
    save(&p)?;
    e.sync()?;
    let b = e.lock();
    assert_eq!(b.store.tasks()?.len(), 1);
    assert_eq!(b.find(&task)?["note"], "Keep");
    assert_eq!(b.find(&task)?["customTitle"], "After removal");
    assert_eq!(b.profiles.last().unwrap()["id"], id);
    Ok(())
}

fn task_action(e: &Arc<Engine>, action: &str, id: &str, body: Value) -> Result<Value> {
    e.execute(
        action,
        serde_json::from_value(json!({"id":id,"body":body}))?,
    )
}

fn add(e: &Arc<Engine>, mut p: Value) -> Result<Value> {
    let ticket = grant(&mut e.lock(), &p)?;
    extend(&mut p, ticket);
    let preview = request(e, "agents_preview", p.clone())?;
    p["proof"] = preview["proof"].clone();
    let mut rows = platform::public_profiles(&e.lock().profiles);
    rows.as_array_mut().unwrap().push(p);
    request(e, "instances", rows)?;
    Ok(preview)
}

#[test]
fn harnesses_undated_cursor_metadata_can_be_resolved_and_reopened() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let home = root.path().canonicalize()?.join("chats");
    let chat = home.join("bucket").join("id");
    fs::create_dir_all(&chat)?;
    fs::write(
        chat.join("meta.json"),
        r#"{"title":"Local conversation","chatId":"id"}"#,
    )?;
    let preview = add(
        &e,
        json!({"harness":"cursor","home":home,"name":"Terminal","enabled":true}),
    )?;
    assert_eq!(preview["capabilities"]["list"], true);
    assert_eq!(preview["capabilities"]["history"], false);
    assert_eq!(preview["sessions"].as_array().unwrap().len(), 1);
    e.sync()?;
    let snapshot = e.lock().snapshot()?;
    let id = text(&snapshot["tasks"][0]["id"]);
    let done = task_action(&e, "done", id, json!({"done":true}))?;
    assert_eq!(done["tasks"][0]["manualDone"], true);
    assert!(done["tasks"][0]["resolvedAt"].is_number());
    assert!(done["tasks"][0]["updatedAt"].is_null());
    assert!(done["tasks"][0]["createdAt"].is_null());
    drop(e);
    let reopened = fixture(db.path())?;
    reopened.sync()?;
    assert_eq!(reopened.lock().snapshot()?["tasks"][0]["id"], id);
    let result = task_action(&reopened, "done", id, json!({"done":false}))?;
    assert_eq!(result["tasks"][0]["manualDone"], false);
    assert!(result["tasks"][0]["updatedAt"].is_null());
    Ok(())
}

#[test]
fn harnesses_codex_folder_preview_cannot_open_or_send_without_desktop_binding() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let home = root.path().canonicalize()?;
    rusqlite::Connection::open(home.join("state_1.sqlite"))?
        .execute_batch("CREATE TABLE threads(id,created_at,updated_at,source,archived);")?;
    let mut p = json!({"harness":"codex","home":home});
    let ticket = grant(&mut e.lock(), &p)?;
    extend(&mut p, ticket);
    let preview = request(&e, "agents_preview", p)?;
    assert_eq!(preview["capabilities"]["open"], false);
    assert_eq!(preview["capabilities"]["send"], false);
    Ok(())
}

fn record(session: &str, message: &str, state: &str) -> String {
    format!(
        "{}\n",
        json!({"session":session,"at":"2026-01-02T03:04:05Z","cwd":"/workspace/demo-project","role":"assistant","text":message,"state":state})
    )
}

fn jsonl(home: &std::path::Path) -> Result<Value> {
    Ok(
        json!({"harness":"jsonl","home":home.canonicalize()?,"name":"Logs","enabled":true,
        "config":serde_json::from_str::<Value>(include_str!("../../../test/harnesses/mapping.json"))?}),
    )
}

#[test]
fn harnesses_transcript_revision_tracks_only_cached_message_changes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let file = root.path().join("demo.jsonl");
    fs::write(&file, record("s", "one", "unknown"))?;
    add(&e, jsonl(root.path())?)?;
    let read = || -> Result<Value> {
        e.sync()?;
        Ok(e.lock().snapshot()?["tasks"][0].clone())
    };
    let first = read()?;
    let revision = first["transcriptRevision"].as_u64().unwrap();
    fs::write(&file, record("s", "one", "busy"))?;
    let status = read()?;
    assert_eq!(status["sourceStatus"], "running");
    assert_eq!(status["transcriptRevision"], revision);
    fs::write(&file, record("s", "new answer", "busy"))?;
    let edited = read()?;
    assert_eq!(edited["updatedAt"], first["updatedAt"]);
    assert_eq!(edited["userMessageCount"], first["userMessageCount"]);
    assert_eq!(edited["transcriptRevision"], revision + 1);
    assert_eq!(read()?["transcriptRevision"], revision + 1);
    fs::write(&file, "")?;
    assert_eq!(read()?["sourceStatus"], "stale");
    assert_eq!(
        e.lock().snapshot()?["instances"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["health"]["history"],
        "empty"
    );
    fs::write(&file, record("s", "new answer", "busy"))?;
    let restored = read()?;
    assert_eq!(restored["id"], first["id"]);
    assert_eq!(restored["sourceStatus"], "running");
    assert_eq!(restored["transcriptRevision"], revision + 1);
    fs::remove_file(file)?;
    assert_eq!(read()?["sourceStatus"], "stale");
    assert_eq!(read()?["sourceStatus"], "stale");
    Ok(())
}

#[test]
fn harnesses_only_a_complete_inventory_marks_missing_sessions_stale() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let file = root.path().join("demo.jsonl");
    fs::write(&file, record("missing", "keep", "busy"))?;
    add(&e, jsonl(root.path())?)?;
    e.sync()?;
    let id = e.lock().snapshot()?["tasks"][0]["id"].clone();
    task_action(&e, "note", text(&id), json!({"note":"Keep me"}))?;
    // Eight 50-session pages exhaust the worker budget. Resume after restart.
    let contents: String = (0..401)
        .map(|i| record(&format!("s{i:03}"), "hi", "busy"))
        .collect();
    fs::write(&file, &contents)?;
    e.sync()?;
    assert_eq!(e.lock().find(text(&id))?["sourceStatus"], "running");
    drop(e);
    let e = fixture(db.path())?;
    e.sync()?;
    let missing = e.lock().find(text(&id))?;
    assert_eq!(missing["sourceStatus"], "stale");
    assert_eq!(missing["note"], "Keep me");
    for _ in 0..2 {
        e.sync()?;
        let rows = e.lock().store.tasks()?;
        assert_eq!(
            rows.iter()
                .filter(|r| r["sourceStatus"] == "running")
                .count(),
            401
        );
    }
    Ok(())
}

#[test]
fn harnesses_empty_native_files_preserve_history_until_restored() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let home = root.path().canonicalize()?;
    let project = home.join("projects/example");
    fs::create_dir_all(&project)?;
    let path = project.join("s.jsonl");
    let line = r#"{"sessionId":"s","version":"2.1.331","type":"assistant","message":{"content":"All done","stop_reason":"end_turn"}}"#;
    fs::write(&path, format!("{line}\n"))?;
    add(
        &e,
        json!({"harness":"claude","home":home,"name":"Claude","enabled":true}),
    )?;
    e.sync()?;
    let original = e.lock().snapshot()?["tasks"][0].clone();
    assert_eq!(original["sourceStatus"], "completed");
    let id = text(&original["id"]);
    for incomplete in ["", line] {
        fs::write(&path, incomplete)?;
        for _ in 0..2 {
            e.sync()?;
            let snapshot = e.lock().snapshot()?;
            let row = &snapshot["tasks"][0];
            assert_eq!(row["sourceStatus"], "stale");
            assert_eq!(row["transcriptRevision"], original["transcriptRevision"]);
            assert_eq!(
                snapshot["instances"].as_array().unwrap().last().unwrap()["health"]["history"],
                "empty"
            );
            assert_eq!(
                task_action(&e, "conversation", id, Value::Null)?["messages"][0]["text"],
                "All done"
            );
        }
        fs::write(&path, format!("{line}\n"))?;
        e.sync()?;
        let restored = e.lock().snapshot()?;
        assert_eq!(restored["tasks"][0]["id"], id);
        assert_eq!(restored["tasks"][0]["sourceStatus"], "completed");
        assert_eq!(
            restored["instances"].as_array().unwrap().last().unwrap()["health"]["history"],
            "available"
        );
    }
    Ok(())
}

#[test]
fn harnesses_identical_regrant_rejects_an_in_flight_continuation() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let defaults = platform::public_profiles(&e.lock().profiles);
    let contents: String = (0..51)
        .map(|i| record(&format!("s{i:02}"), "hi", "busy"))
        .collect();
    fs::write(root.path().join("demo.jsonl"), contents)?;
    let source = jsonl(root.path())?;
    add(&e, source.clone())?;
    let (p, generation) = {
        let b = e.lock();
        (b.profiles.last().unwrap().clone(), b.monitors.generation)
    };
    let mut revoked = false;
    let result = monitor::sync_with(&e, &p, generation, |profile, page, changes| {
        let response = crate::harnesses::files(profile, page, changes)?;
        if page.is_some() {
            // Deterministically revoke after the reader finishes and before
            // the worker tries to commit the second page.
            request(&e, "instances", defaults.clone())?;
            add(&e, source.clone())?;
            assert!(e.lock().profiles.contains(&p));
            revoked = true;
        }
        Ok(response)
    });
    assert!(revoked && result.is_err());
    let cursor = format!("monitor.v1.cursor.{}", text(&p["id"]));
    assert!(e.lock().store.setting(&cursor)?.is_null());
    let first = e
        .lock()
        .store
        .session_id("local", "jsonl", text(&p["id"]), "s00")?
        .unwrap();
    assert!(task_action(&e, "conversation", &first, Value::Null).is_err());
    e.sync()?;
    assert_eq!(e.lock().store.tasks()?.len(), 51);
    assert_eq!(
        task_action(&e, "conversation", &first, Value::Null)?["messages"][0]["text"],
        "hi"
    );
    Ok(())
}

#[test]
fn harnesses_agent_chat_links_resolve_only_current_local_sessions() -> Result<()> {
    use platform::agent_chat::{link, resolve, Launch};
    let db = tempfile::tempdir()?;
    let e = fixture(db.path())?;
    let mut b = e.lock();
    let uuid = "00000000-0000-4000-a000-000000000001";
    for (kind, session) in [
        ("claude", uuid),
        ("cursor", uuid),
        ("opencode", "ses_ABC123"),
    ] {
        let p = json!({"id":kind,"enabled":true,"home":db.path(),"harness":kind});
        b.profiles.push(p.clone());
        let id = Uuid::new_v4().to_string();
        let mut row = json!({"id":id,"instanceId":kind,"environmentId":"local","harness":kind,"threadId":session,"nativeId":session});
        b.store.put(&row)?;
        let url = format!("jab-agent:{id}");
        assert_eq!(link(&b, &p, &row), url);
        match resolve(&b, &url)?.unwrap() {
            Launch::Claude { home, session } => {
                assert_eq!(kind, "claude");
                assert_eq!(home, db.path());
                assert_eq!(session, uuid);
            }
            Launch::Desktop { url, app } if kind == "cursor" => {
                assert_eq!(app, "Cursor");
                assert_eq!(
                    url,
                    format!("cursor://anysphere.cursor-deeplink/agent?id={uuid}")
                );
            }
            Launch::Desktop { url, app } => {
                assert_eq!(app, "OpenCode");
                assert_eq!(url, "opencode://session/ses_ABC123");
            }
        }
        assert!(resolve(&b, &format!("{url}?override")).is_err());
        b.unavailable_profiles.insert(kind.into());
        assert!(resolve(&b, &url).is_err());
        b.unavailable_profiles.remove(kind);
        row["sourceStatus"] = json!("stale");
        assert!(link(&b, &p, &row).is_null());
        row["sourceStatus"] = json!("unknown");
        row["sourceMetadata"] = json!({"metadataOnly":true});
        assert!(link(&b, &p, &row).is_null());
        row["sourceMetadata"] = Value::Null;
        row["environmentId"] = json!("wsl:demo");
        assert!(link(&b, &p, &row).is_null());
        row["environmentId"] = json!("local");
        row["nativeId"] = json!("ses_a?prompt=send");
        assert!(link(&b, &p, &row).is_null());
        b.profiles.last_mut().unwrap()["enabled"] = json!(false);
        assert!(resolve(&b, &url).is_err());
        b.profiles.pop();
        assert!(resolve(&b, &url).is_err());
    }
    Ok(())
}
