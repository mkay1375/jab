mod harnesses_replay;

use super::*;
use crate::storage::Store;
use std::sync::atomic::{AtomicU64, Ordering};
fn request(engine: &Arc<Engine>, command: &str, id: &str, body: Value) -> Result<Value> {
    let input = serde_json::from_value(json!({"id":id,"body":body}))?;
    engine.execute(command, input)
}
#[test]
fn load_more_history_resolves_only_newly_loaded_chats() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true,"name":"Demo"});
    b.profiles = vec![p.clone()];
    let today = b.since();
    let week_start = chrono::Local::now().date_naive() - chrono::Days::new(7);
    let older = Board::day_start(week_start) / 1000;
    let chat = |thread: &str, at: i64| json!({"threadId":thread,"updatedAt":at});
    b.merge(
        &p,
        vec![
            chat("cached", older),
            chat("previous-week", older - 1),
            chat("done", older),
            chat("held", older),
            chat("custom", older),
            chat("current", today),
        ],
        &HashMap::new(),
    )?;
    for (thread, column) in [
        ("held", "later"),
        ("custom", "custom-review"),
        ("done", "resolved"),
    ] {
        let mut task = b.find(&format!("demo-{thread}"))?;
        crate::columns::place(&mut task, column);
        b.store.put(&task)?;
    }
    // A cold start must include all saved active columns, even outside the first page.
    drop(b);
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![p.clone()];
    let visible = index(b.visible()?);
    for thread in ["cached", "previous-week", "held", "custom", "current"] {
        let task = b.find(&format!("demo-{thread}"))?;
        assert!(visible.contains_key(text(&task["id"])));
    }
    assert_eq!(visible.len(), 5);
    b.load_more_history(None)?;
    assert_eq!(b.since(), older);
    assert_eq!(b.visible()?.len(), 6);
    let cached = b.find("demo-cached")?;
    assert_eq!(b.task_column(&cached), "open");
    assert!(cached["resolutionEvents"].is_null());
    let rows = vec![
        chat("new", older),
        chat("fresh", today),
        chat("held", older),
        chat("custom", older),
    ];
    b.merge(&p, rows.clone(), &index(b.visible()?))?;
    for (thread, column) in [
        ("new", "resolved"),
        ("fresh", "open"),
        ("current", "open"),
        ("held", "later"),
        ("custom", "custom-review"),
    ] {
        assert_eq!(b.task_column(&b.find(&format!("demo-{thread}"))?), column);
    }
    let mut reopened = b.find("demo-new")?;
    crate::columns::place(&mut reopened, "open");
    b.store.put(&reopened)?;

    // Advance the rolling cutoff by one local day, as it does overnight.
    // Restoring that day must not write a second resolution to the card.
    b.days -= 1;
    assert!(b.since() > older);
    assert!(index(b.visible()?).contains_key(text(&reopened["id"])));
    b.load_more_history(Some(&week_start.to_string()))?;
    assert_eq!(b.since(), older);
    assert_eq!(b.find("demo-new")?, reopened);

    // Expanding farther back should also preserve cached Open cards.
    b.days -= 1;
    b.load_more_history(Some(&(week_start - chrono::Days::new(7)).to_string()))?;
    assert_eq!(
        b.since(),
        Board::day_start(week_start - chrono::Days::new(7)) / 1000
    );
    assert_eq!(b.task_column(&b.find("demo-previous-week")?), "open");
    b.merge(&p, rows, &index(b.visible()?))?;
    assert_eq!(b.task_column(&b.find("demo-new")?), "open");
    Ok(())
}

#[test]
fn older_tasks_follow_automatic_and_pull_resolution_settings() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let yesterday = b.since() - 1;
    b.store
        .put(&json!({"id":"auto","updatedAt":yesterday,"autoResolve":{"state":"resolved"}}))?;
    b.store
        .put(&json!({"id":"pr","updatedAt":yesterday,"pullState":"merged"}))?;
    b.settings.resolve_pulls = true;
    assert!(b.visible()?.is_empty());
    b.settings.resolve_pulls = false;
    let visible = b.visible()?;
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0]["id"], "pr");
    b.load_more_history(None)?;
    assert_eq!(b.visible()?.len(), 2);
    Ok(())
}

#[test]
fn older_open_pull_countdown_finishes_without_rediscovery() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true,"name":"Demo"});
    b.profiles = vec![p.clone()];
    b.settings.enabled = true;
    b.settings.resolve_pulls = true;
    let old = json!({"id":"old","instanceId":"demo","updatedAt":b.since()-1,"pullState":"open"});
    let mut merged = old.clone();
    merged["pullState"] = json!("merged");
    pull_change(&mut merged, &old, &b.settings, now() - 3600001);
    b.store.put(&merged)?;
    assert_eq!(b.store.due(now())?.len(), 1);
    let before = index(b.visible()?);
    assert_eq!(before.len(), 1);
    b.merge(&p, vec![], &before)?;
    assert!(b.visible()?.is_empty());
    assert_eq!(b.find("old")?["autoResolve"]["state"], "resolved");
    assert!(b.store.due(now())?.is_empty());
    Ok(())
}

#[test]
fn archived_chat_stops_forcing_scans_after_pull_deadline() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![json!({"id":"demo","enabled":true,"name":"Demo","home":home.path()})];
    let db = rusqlite::Connection::open(home.path().join("state_1.sqlite"))?;
    db.execute_batch("CREATE TABLE threads(id,created_at,updated_at,source,archived);")?;
    for id in ["archived", "live"] {
        db.execute(
            "INSERT INTO threads VALUES (?1,?2,?2,'cli',0)",
            rusqlite::params![id, now() / 1000],
        )?;
    }
    let engine = Engine {
        state: Mutex::new(b),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    };
    engine.sync()?;
    let b = engine.lock();
    for id in ["demo-archived", "demo-live"] {
        let mut old = b.find(id)?;
        old["pull"] = json!({"number":42});
        old["pullState"] = json!("open");
        let mut merged = old.clone();
        merged["pullState"] = json!("merged");
        pull_change(&mut merged, &old, &b.settings, now());
        b.store.put(&merged)?;
    }
    db.execute("UPDATE threads SET archived=1 WHERE id='archived'", [])?;
    for id in ["demo-archived", "demo-live"] {
        let mut task = b.find(id)?;
        task["autoResolve"]["deadline"] = json!(now() - 1);
        b.store.put(&task)?;
    }
    drop(b);
    assert!(engine.due()?);
    db.execute_batch("ALTER TABLE threads RENAME TO unavailable")?;
    engine.sync()?;
    assert!(engine.lock().sources["codex"].is_string());
    assert_eq!(engine.lock().store.due(now())?.len(), 2);
    assert!(!engine.due()?);

    db.execute_batch("ALTER TABLE unavailable RENAME TO threads")?;
    engine.sync()?;
    assert!(engine.lock().sources["codex"].is_null());
    assert!(!engine.due()?);
    db.execute("UPDATE threads SET archived=0", [])?;
    engine.sync()?;
    let b = engine.lock();
    for id in ["demo-archived", "demo-live"] {
        let task = b.find(id)?;
        assert_eq!(task["autoResolve"]["state"], "resolved");
        assert_eq!(task["resolutionEvents"].as_array().unwrap().len(), 1);
        assert_eq!(task["resolutionEvents"][0]["event"], "auto-resolved");
    }
    Ok(())
}

#[test]
fn history_date_waits_for_matching_discovery_and_retries_failed_reads() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![json!({"id":"demo","enabled":true,"name":"Demo","home":home.path()})];
    // An earlier scan already started when the user requested more history.
    b.begin_sync();
    let engine = Arc::new(Engine {
        state: Mutex::new(b),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    });
    let day = chrono::Local::now().date_naive() - chrono::Days::new(42);
    let since = Board::day_start(day) / 1000;
    let load = || {
        request(
            &engine,
            "history_more",
            "",
            json!({"since":day.to_string()}),
        )
    };
    let pending = load()?;
    assert_eq!(pending["loadedDays"], 42);
    assert_eq!(pending["historySince"], since);
    assert_eq!(pending["historyStatus"], "loading");
    engine.lock().finish_sync(true);
    assert_eq!(engine.lock().snapshot()?["historyStatus"], "loading");

    // The enabled profile is missing its database on the first scan.
    engine.sync()?;
    assert_eq!(engine.lock().snapshot()?["historyStatus"], "failed");
    let state = rusqlite::Connection::open(home.path().join("state_1.sqlite"))?;
    state.execute_batch("CREATE TABLE threads(id,created_at,updated_at,source,archived);")?;
    state.execute(
        "INSERT INTO threads VALUES ('included',?1,?1,'cli',0),('older',?1-1,?1-1,'cli',0)",
        [since],
    )?;
    drop(state);

    let retry = load()?;
    assert_eq!(retry["historyStatus"], "loading");
    assert_eq!(retry["loadedDays"], 42);
    engine.sync()?;
    let complete = engine.lock().snapshot()?;
    assert!(complete["historyStatus"].is_null());
    let tasks = complete["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["updatedAt"], since);
    assert_eq!(tasks[0]["manualDone"], true);
    assert!(tasks[0].get("resolvedAt").is_none());

    let generated = request(
        &engine,
        "settings",
        "",
        json!({"autoResolve":{"showGenerated":true,"enabled":false,"delaySeconds":30}}),
    )?;
    assert_eq!(generated["historyStatus"], "loading");
    engine.sync()?;
    assert!(engine.lock().snapshot()?["historyStatus"].is_null());
    Ok(())
}

#[test]
fn history_date_is_bounded_and_never_shrinks() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let today = chrono::Local::now().date_naive();
    let limit = today - chrono::Days::new(365);
    for invalid in [
        "not a date".into(),
        (today + chrono::Days::new(1)).to_string(),
        (limit - chrono::Days::new(1)).to_string(),
    ] {
        assert!(b.load_more_history(Some(&invalid)).is_err());
    }
    assert_eq!(b.days, 0);
    b.load_more_history(Some(&limit.to_string()))?;
    b.load_more_history(Some(&today.to_string()))?;
    let snap = b.snapshot()?;
    assert_eq!(snap["loadedDays"], 365);
    assert_eq!(snap["hasMore"], false);
    assert_eq!(snap["historySince"], Board::day_start(limit) / 1000);
    Ok(())
}

#[test]
fn history_resolution_date_uses_latest_event_and_omits_private_history() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = Board::new(Store::open(dir.path(), None)?)?;
    let at = now() - 60_000;
    let mut task = json!({
        "id":"example", "manualDone":true, "updatedAt":now()/1000,
        "resolutionEvents":[
            {"event":"auto-resolved","at":at-2000},
            {"event":"reopened","at":at-1000},
            {"event":"marked resolved","at":at}
        ]
    });
    let before = task.clone();
    task["githubError"] = json!(true);
    b.write(&before, task)?;
    let task = &b.snapshot()?["tasks"][0];
    assert_eq!(task["resolvedAt"], at as f64 / 1000.);
    assert!(task["statusChangedAt"].as_f64().unwrap() > at as f64 / 1000.);
    assert!(task.get("resolutionEvents").is_none());
    let mut stored = b.find("example")?;
    assert!(stored.get("resolvedAt").is_none());
    stored["resolutionEvents"].as_array_mut().unwrap().pop();
    b.store.put(&stored)?;
    assert!(b.snapshot()?["tasks"][0].get("resolvedAt").is_none());
    Ok(())
}

#[test]
fn resumed_history_reopens_without_overriding_a_concurrent_resolution() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true,"name":"Demo"});
    b.profiles = vec![p.clone()];
    let today = b.since();
    let chat = |at, turn: &str| {
        json!({"threadId":"old","updatedAt":at,"turn":{"id":turn},
            "codexStatus":"Last turn completed"})
    };
    b.merge(&p, vec![chat(today - 1, "first")], &HashMap::new())?;
    let mut task = b.find("demo-old")?;
    crate::columns::place(&mut task, "resolved");
    task["revision"] = json!(1);
    b.store.put(&task)?;

    let before = index(b.visible()?);
    assert!(before.is_empty());
    b.merge(&p, vec![chat(today, "second")], &before)?;
    let mut resumed = b.find("demo-old")?;
    assert_eq!(b.task_column(&resumed), "open");
    assert_eq!(resumed["id"], task["id"]);

    let stale = index(b.visible()?);
    crate::columns::place(&mut resumed, "resolved");
    resumed["revision"] = json!(2);
    b.store.put(&resumed)?;
    b.merge(&p, vec![chat(today, "third")], &stale)?;
    assert_eq!(b.task_column(&b.find("demo-old")?), "resolved");
    Ok(())
}

#[test]
fn concurrent_metadata_edits_preserve_resumed_activity() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true,"name":"Demo"});
    b.profiles = vec![p.clone()];
    let chat = |turn: &str, status: &str| json!({"threadId":"chat","updatedAt":now()/1000,"turn":{"id":turn},"codexStatus":status});
    b.merge(
        &p,
        vec![chat("first", "Last turn completed")],
        &HashMap::new(),
    )?;
    let engine = Arc::new(Engine {
        state: Mutex::new(b),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    });
    let original = engine.lock().find("demo-chat")?;
    let id = text(&original["id"]);
    for (action, body, key, turn) in [
        ("note", json!({"note":"Keep"}), "note", "second"),
        ("rename", json!({"title":"Keep"}), "customTitle", "third"),
    ] {
        request(&engine, "done", id, json!({"done":true}))?;
        let before = index(engine.lock().visible()?);
        assert!(before.contains_key(id));
        request(&engine, action, id, body)?;
        let b = engine.lock();
        let running = chat(turn, "Codex running");
        b.merge(&p, vec![running.clone()], &before)?;
        let task = b.find(id)?;
        assert_eq!(task[key], "Keep");
        assert_eq!(task["turn"]["id"], turn);
        assert_eq!(b.task_column(&task), "open");
        b.merge(&p, vec![running], &index(b.visible()?))?;
        assert_eq!(b.task_column(&b.find(id)?), "open");
    }

    // A later note must not mask a resolution made during the same scan.
    let before = index(engine.lock().visible()?);
    request(&engine, "done", id, json!({"done":true}))?;
    request(&engine, "note", id, json!({"note":"Updated"}))?;
    let b = engine.lock();
    b.merge(&p, vec![chat("fourth", "Codex running")], &before)?;
    let task = b.find(id)?;
    assert_eq!(task["note"], "Updated");
    assert_eq!(b.task_column(&task), "resolved");
    Ok(())
}

#[test]
fn legacy_short_answer_examples() -> Result<()> {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../frontend/e2e/contracts/auto-resolve.json"
    ))?;
    for case in cases {
        let mut row = case["input"].clone();
        reconcile(
            &mut row,
            &case["previous"],
            &Settings::default(),
            case["now"].as_i64().unwrap(),
        );
        assert_eq!(row["autoResolve"], case["expected"]);
    }
    Ok(())
}
#[test]
fn profile_identity_and_concurrent_edits() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![
        json!({"id":"demo","enabled":true,"name":"Demo"}),
        json!({"id":"second","enabled":true,"name":"Second"}),
    ];
    for p in &b.profiles {
        let task =
            json!({"instanceId":p["id"],"threadId":"same","title":"Sample","updatedAt":now()/1000});
        b.merge(p, vec![task], &HashMap::new())?;
    }
    let demo = b.find("demo-same")?;
    let second = b.find("second-same")?;
    assert_ne!(demo["id"], second["id"]);
    let stale = index(b.visible()?);
    let rev = Arc::new(AtomicU64::new(0));
    let counter = rev.clone();
    let e = Arc::new(Engine {
        state: Mutex::new(b),
        change: Box::new(move |n| {
            counter.store(n, Ordering::SeqCst);
        }),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    });
    let id = text(&demo["id"]);
    request(&e, "later", id, json!({"later":true}))?;
    request(&e, "rename", id, json!({"title":"New name"}))?;
    request(&e, "note", id, json!({"note":" Private "}))?;
    {
        let b = e.lock();
        b.merge(&b.profiles[0],vec![json!({"instanceId":"demo","threadId":"same","title":"Changed","codexStatus":"Codex running"})],&stale)?;
    }
    let snap = request(&e, "board", "", Value::Null)?;
    assert_eq!(snap["tasks"][0]["title"], "New name");
    assert_eq!(snap["tasks"][0]["later"], true);
    assert_eq!(snap["tasks"][0]["note"], "Private");
    assert_eq!(snap["revision"], rev.load(Ordering::SeqCst));
    assert!(request(&e, "cancel_auto_resolve", id, json!({"turnId":"stale"})).is_err());
    let undo = request(&e, "later", id, json!({"later":false}))?;
    assert_eq!(undo["tasks"][0]["later"], false);
    let snapshot = e.lock().snapshot()?;
    assert!(snapshot.get("todos").is_none());
    for command in [
        "create_todo",
        "send_todo",
        "remove_todo",
        "todo_detail",
        "models",
        "skills",
    ] {
        assert!(request(&e, command, "legacy", Value::Null).is_err());
    }
    let layout = request(
        &e,
        "column_layout",
        "",
        json!({"collapsedColumns":["later","later","todo"]}),
    )?;
    assert_eq!(
        layout["columnLayout"]["collapsedColumns"],
        json!(["later", "todo"])
    );
    drop(e);
    let reopened = Store::open(dir.path(), None)?;
    assert_eq!(reopened.tasks()?[0]["note"], "Private");
    assert_eq!(reopened.setting("column-layout")?["revision"], 1);
    assert_eq!(
        reopened.setting("column-layout")?["collapsedColumns"],
        json!(["later", "todo"])
    );
    Ok(())
}
#[test]
fn webview_note_contract() -> Result<()> {
    let input: Input =
        serde_json::from_str(include_str!("../../../frontend/e2e/contracts/note.json"))?;
    assert_eq!(input.id.as_deref(), Some("demo-running"));
    assert_eq!(input.body["note"], "Keep the same appearance.");
    Ok(())
}

#[test]
fn same_session_in_three_environments_survives_reconnect() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profiles = vec![
        json!({"id":"native","enabled":true}),
        json!({"id":"first","distro":"Debian","enabled":true}),
        json!({"id":"second","distro":"Ubuntu","enabled":true}),
    ];
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = profiles.clone();
    let mut ids = vec![];
    for p in &profiles {
        let cwd = if p["distro"].is_null() {
            r"C:\Users\Zoë\Demo project"
        } else {
            "/home/zoë/Demo project"
        };
        b.merge(
            p,
            vec![json!({"threadId":"shared","projectFolder":cwd,"updatedAt":now()/1000})],
            &HashMap::new(),
        )?;
        let task = b.find(&format!("{}-shared", text(&p["id"])))?;
        assert_eq!(task["environmentId"], environment(p));
        assert_eq!(task["projectFolder"], cwd);
        ids.push(task["id"].clone());
    }
    drop(b);
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = profiles;
    let p = &b.profiles[1];
    b.merge(
        p,
        vec![json!({"threadId":"shared","updatedAt":now()/1000,"title":"Reconnected"})],
        &index(b.visible()?),
    )?;
    assert_eq!(b.find("first-shared")?["id"], ids[1]);
    assert_eq!(b.store.tasks()?.len(), 3);
    assert_eq!(b.store.task_id("local", "first", "shared")?, None);
    Ok(())
}

#[test]
fn replacing_a_pull_attachment_invalidates_an_in_flight_github_check() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = tempfile::tempdir()?;
    let state = rusqlite::Connection::open(home.path().join("state_1.sqlite"))?;
    state.execute_batch(
        "CREATE TABLE threads(id,created_at,updated_at,source,archived);
         CREATE TABLE thread_attachments(thread_id,attachment_type,identity_key,payload);",
    )?;
    state.execute(
        "INSERT INTO threads VALUES ('chat',?1,?1,'cli',0)",
        [now() / 1000],
    )?;
    let attach = |number: u64| {
        state.execute("DELETE FROM thread_attachments", [])?;
        state.execute(
            "INSERT INTO thread_attachments VALUES ('chat','pull_request','key',?1)",
            [json!({"url":format!("https://github.com/acme/widget/pull/{number}")}).to_string()],
        )
    };
    let mut board = Board::new(Store::open(dir.path(), None)?)?;
    board.profiles = vec![json!({"id":"demo","enabled":true,"home":home.path()})];
    let engine = Engine {
        state: Mutex::new(board),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    };
    attach(12)?;
    engine.sync()?;
    let mut checked = vec![];
    engine.github(
        true,
        |_, row| {
            checked.push(row["pull"]["number"].clone());
            attach(34)?;
            engine.sync()?;
            Ok(json!({"pullState":"merged","pullTitle":"Old PR"}))
        },
        |_| panic!("unexpected retry"),
    )?;
    {
        let mut b = engine.lock();
        let task = b.find("demo-chat")?;
        assert_eq!(task["pull"]["number"], 34);
        assert!(task["pullState"].is_null());
        assert!(task["pullTitle"].is_null());
        assert!(task["autoResolve"]["reason"].is_null());
        assert!(b
            .take_pull_checks(Instant::now() + Duration::from_secs(3), false)
            .contains(text(&task["id"])));
    }
    engine.sync()?;
    engine.github(
        true,
        |_, row| {
            checked.push(row["pull"]["number"].clone());
            Ok(json!({"pullState":"open"}))
        },
        |_| panic!("unexpected retry"),
    )?;
    assert_eq!(checked, [12, 34]);
    let b = engine.lock();
    let task = b.find("demo-chat")?;
    assert_eq!(task["pullState"], "open");
    assert_eq!(b.task_column(&task), "open");
    Ok(())
}

#[test]
fn pull_attachment_replacement_clears_only_the_previous_pulls_resolution() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true});
    b.profiles = vec![p.clone()];
    let chat = json!({"threadId":"chat","updatedAt":now()/1000});
    let attached = |repo: &str| {
        let mut row = chat.clone();
        row["pull"] = json!({"host":"github.com","owner":"demo","name":repo,"number":12});
        row["linkSource"] = json!("attachment");
        row
    };
    let sync = |row| b.merge(&p, vec![row], &index(b.visible()?));
    sync(attached("first"))?;
    let original = b.find("demo-chat")?;
    for (state, reason, timer, manual) in [
        ("closed", "close", "pending", false),
        ("merged", "merge", "resolved", false),
        ("merged", "merge", "resolved", true),
    ] {
        let mut old = original.clone();
        old["pullState"] = json!(state);
        old["pullTitle"] = json!("Previous");
        old["mergedAt"] = json!("2026-01-01");
        old["githubError"] = json!(true);
        old["autoResolve"] = json!({"state":timer,"reason":reason,"deadline":0});
        if manual {
            crate::columns::place(&mut old, "resolved");
        }
        b.store.put(&old)?;
        assert_eq!(sync(attached("second"))?.checks, [text(&old["id"])]);
        let task = b.find("demo-chat")?;
        assert_eq!(task["pull"]["name"], "second");
        for key in ["pullState", "mergedAt", "pullTitle", "autoResolve"] {
            assert!(task[key].is_null(), "{key}");
        }
        assert_eq!(task["githubError"], false);
        assert_eq!(
            b.task_column(&task),
            if manual { "resolved" } else { "open" }
        );
    }

    // A concurrent note must not let an expired timer resolve the replacement PR.
    let mut edited = original.clone();
    edited["pullState"] = json!("merged");
    edited["autoResolve"] = json!({"state":"pending","reason":"merge","deadline":0});
    b.store.put(&edited)?;
    let before = index(b.visible()?);
    edited["note"] = json!("Keep");
    record_edit(&mut edited, true);
    b.store.put(&edited)?;
    b.merge(&p, vec![attached("second")], &before)?;
    let task = b.find("demo-chat")?;
    assert_eq!(b.task_column(&task), "open");
    assert_eq!(task["resolutionEvents"], original["resolutionEvents"]);
    assert_eq!(task["pull"]["name"], "second");
    assert_eq!(task["note"], "Keep");

    let mut old = original;
    old["pullState"] = json!("open");
    old["pullTitle"] = json!("Keep");
    b.store.put(&old)?;
    let mut ambiguous = chat.clone();
    ambiguous["match"] = json!("Multiple attached PRs");
    for row in [chat.clone(), ambiguous, attached("FIRST")] {
        assert!(sync(row)?.checks.is_empty());
        let task = b.find("demo-chat")?;
        assert_eq!(task["pull"], old["pull"]);
        assert_eq!(task["pullTitle"], "Keep");
    }

    old["linkSource"] = json!("manual");
    b.store.put(&old)?;
    sync(attached("second"))?;
    let task = b.find("demo-chat")?;
    assert_eq!(task["pull"], old["pull"]);
    assert_eq!(task["linkSource"], "manual");
    assert_eq!(task["pullTitle"], "Keep");
    Ok(())
}

#[test]
fn pull_checks_follow_status_changes_and_debounce_per_card() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut board = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true});
    board.profiles = vec![p.clone()];
    let mut row = json!({"threadId":"sample","updatedAt":now()/1000,"codexStatus":"Codex running","pull":{"number":42},"pullState":"open"});
    board.merge(&p, vec![row.clone()], &HashMap::new())?;
    let id = text(&board.find("demo-sample")?["id"]).to_owned();
    let update = |row| board.merge(&p, vec![row], &index(board.visible()?));
    row["title"] = json!("Renamed");
    assert!(update(row.clone())?.checks.is_empty());
    row["codexStatus"] = json!("Last turn completed");
    assert_eq!(update(row.clone())?.checks, std::slice::from_ref(&id));
    assert!(update(row.clone())?.checks.is_empty());
    row["pullState"] = json!("merged");
    assert!(update(row)?.checks.is_empty());

    let start = Instant::now();
    let second = Duration::from_secs(1);
    board.schedule_pull(id.clone(), start);
    board.schedule_pull("other".into(), start);
    board.schedule_pull(id.clone(), start + second);
    assert!(board.take_pull_checks(start + second, false).is_empty());
    assert_eq!(
        board.take_pull_checks(start + 2 * second, false),
        ["other".to_owned()].into()
    );
    assert_eq!(
        board.take_pull_checks(start + 3 * second, false),
        [id.clone()].into()
    );
    board.schedule_pull(id, start + 4 * second);
    board.take_pull_checks(start + 5 * second, true);
    assert!(board.take_pull_checks(start + 7 * second, false).is_empty());
    Ok(())
}

#[test]
fn clearing_a_branch_warning_does_not_repeat_the_github_check() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut board = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true});
    board.profiles = vec![p.clone()];
    let mut row = json!({
        "threadId":"sample","updatedAt":now()/1000,"codexStatus":"Codex running",
        "repo":{"host":"github.com","owner":"demo","name":"project"},
        "branch":"feature","match":null
    });
    board.merge(&p, vec![row.clone()], &HashMap::new())?;
    let update = |row| -> Result<_> {
        let old = board.find("demo-sample")?;
        let mut warning = old.clone();
        warning["match"] = json!("Multiple PRs match this branch");
        board.write(&old, warning)?;
        board.merge(&p, vec![row], &index(board.visible()?))
    };
    assert!(update(row.clone())?.checks.is_empty());
    row["codexStatus"] = json!("Last turn completed");
    assert_eq!(
        update(row)?.checks,
        [text(&board.find("demo-sample")?["id"])]
    );
    Ok(())
}

#[test]
fn task_tags_survive_sync_and_restart_and_delete_across_history() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = json!({"id":"demo","enabled":true,"name":"Demo"});
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![profile.clone()];
    let mut current =
        json!({"threadId":"active","title":"Sample","updatedAt":now()/1000,"note":"Keep"});
    b.merge(
        &profile,
        vec![current.clone(), json!({"threadId":"old","updatedAt":1})],
        &HashMap::new(),
    )?;
    let active = b.find("demo-active")?["id"].clone();
    let old = b.find("demo-old")?["id"].clone();
    let stale = index(b.visible()?);
    let engine = Arc::new(Engine {
        state: Mutex::new(b),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    });
    let tag = |body| request(&engine, "tag", "", body);
    let initial = engine.lock().snapshot()?;
    assert_eq!(initial["tags"], json!([]));
    assert_eq!(initial["tasks"][0]["tagIds"], json!([]));
    let create = |task: &Value, name: &str, color: &str| {
        tag(json!({"action":"create","taskId":task,"name":name,"color":color}))
    };
    assert!(create(&json!("missing"), "Bug", "Blue").is_err());
    let created = create(&active, " Bug  ", "Red")?;
    let id = &created["tags"][0]["id"];
    assert_eq!(created["revision"], 1);
    assert_eq!(created["tags"][0]["name"], "Bug");
    assert_eq!(created["tasks"][0]["tagIds"], json!([id]));
    for invalid in ["", "  ", "Untagged", "BUG", &"😀".repeat(17)] {
        assert!(create(&active, invalid, "Teal").is_err());
    }
    assert!(create(&active, "Example", "invalid").is_err());
    let assign =
        |assigned| tag(json!({"action":"assign","taskId":old,"id":id,"assigned":assigned}));
    assign(true)?;
    assign(true)?;
    assert_eq!(engine.lock().find("demo-old")?["tagIds"], json!([id]));
    assign(false)?;
    assert_eq!(engine.lock().find("demo-old")?["tagIds"], json!([]));
    assign(true)?;
    let updated = tag(json!({"action":"update","id":id,"name":"Fix","color":"Amber"}))?;
    assert_eq!(
        updated["tags"],
        json!([{"id":id,"name":"Fix","color":"Amber","taskCount":2,"overlaps":{}}])
    );
    let more = create(&active, "UI", "Blue")?;
    let ui = &more["tags"][1]["id"];
    current["tagIds"] = json!([]);
    current["title"] = json!("Synced");
    engine.lock().merge(&profile, vec![current], &stale)?;
    drop(engine);
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![profile];
    let snapshot = b.snapshot()?;
    assert_eq!(snapshot["tags"], more["tags"]);
    assert_eq!(snapshot["tasks"][0]["title"], "Synced");
    assert_eq!(snapshot["tasks"][0]["tagIds"], json!([id, ui]));
    b.change_tag(serde_json::from_value(json!({"action":"delete","id":id}))?)?;
    let after = b.snapshot()?;
    assert_eq!(after["tasks"][0]["note"], "Keep");
    assert_eq!(after["tasks"][0]["tagIds"], json!([ui]));
    assert_eq!(
        after["tags"],
        json!([{"id":ui,"name":"UI","color":"Blue","taskCount":1,"overlaps":{}}])
    );
    assert_eq!(b.find("demo-old")?["tagIds"], json!([]));
    Ok(())
}

#[test]
fn columns_persist_and_move_hidden_tasks_atomically() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = json!({"id":"demo","enabled":true,"name":"Demo"});
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![profile.clone()];
    let rows = vec![
        json!({"threadId":"first","updatedAt":1,"note":"Keep"}),
        json!({"threadId":"second","updatedAt":2}),
    ];
    b.merge(&profile, rows, &HashMap::new())?;
    let first = b.find("demo-first")?["id"].clone();
    let second = b.find("demo-second")?["id"].clone();
    let engine = Arc::new(Engine {
        state: Mutex::new(b),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    });
    let change = |body| request(&engine, "columns", "", body);
    let initial = engine.lock().snapshot()?;
    assert_eq!(initial["tasks"].as_array().unwrap().len(), 2);
    let defaults = &initial["columns"];
    let mut columns = json!([defaults[2],defaults[1],defaults[0],
        {"id":"custom-review","name":"Review","color":"Amber"}]);
    let create = |next: &Value| change(json!({"previousColumns":defaults,"columns":next}));
    for invalid in [
        json!({"name":"  oN   hold "}),
        json!({"name":" "}),
        json!({"name":"😀".repeat(21)}),
        json!({"color":"unknown"}),
        json!({"id":"custom-!"}),
    ] {
        let mut bad = columns.clone();
        extend(&mut bad[3], invalid);
        assert!(create(&bad).is_err());
    }
    let mut bad = columns.clone();
    bad[0]["name"] = json!("Changed");
    assert!(create(&bad).is_err());
    assert!(create(&json!([defaults[0], defaults[1]])).is_err());
    assert_eq!(create(&columns)?["columns"], columns);
    assert!(create(defaults).is_err());
    let assign = |task: &Value, id: &str| {
        request(
            &engine,
            "later",
            text(task),
            json!({"later":true,"columnId":id}),
        )
    };
    assert!(assign(&first, "custom-missing").is_err());
    let assigned = assign(&first, "custom-review")?;
    assert_eq!(assigned["tasks"][0]["columnId"], "custom-review");
    assert_eq!(assigned["tasks"][0]["later"], true);
    let done = request(&engine, "done", text(&first), json!({"done":true}))?;
    assert_eq!(done["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(done["tasks"][0]["id"], second);
    assert!(engine.lock().find(text(&first))?.get("columnId").is_none());
    let mut assignments = json!([
        {"id":first,"from":"resolved","to":"custom-review"},
        {"id":second,"from":"later","to":"custom-review"}
    ]);
    let batch = |moves: &Value| {
        change(json!({"previousColumns":columns,"columns":columns,"assignments":moves}))
    };
    assert!(batch(&assignments).is_err());
    assert_eq!(engine.lock().find(text(&first))?["manualDone"], true);
    assignments[1]["from"] = json!("open");
    assert_eq!(batch(&assignments)?["tasks"].as_array().unwrap().len(), 2);
    request(
        &engine,
        "column_layout",
        "",
        json!({"collapsedColumns":["later","custom-review"]}),
    )?;
    let mut patch = json!({"threadId":"first","updatedAt":10,"columnId":"custom-other","later":false,
        "userMessageCount":1,"codexStatus":"Last turn completed","turn":{"id":"a","completedAt":now(),"durationMs":100,"startedAt":now()-100}});
    {
        let b = engine.lock();
        b.merge(&profile, vec![patch.clone()], &index(b.visible()?))?;
        let task = b.find(text(&first))?;
        assert_ne!(task["autoResolve"]["state"], "pending");
        assert_eq!(task["columnId"], "custom-review");
        patch["codexStatus"] = json!("Codex running");
        b.merge(&profile, vec![patch], &HashMap::new())?;
    }
    drop(engine);
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![profile];
    let snapshot = b.snapshot()?;
    assert_eq!(snapshot["columns"], columns);
    assert_eq!(snapshot["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(
        snapshot["columnLayout"]["collapsedColumns"],
        json!(["later", "custom-review"])
    );
    b.profiles[0]["enabled"] = json!(false);
    assert!(b.visible()?.is_empty());
    let delete = |destination: &str| {
        b.change_columns(serde_json::from_value(
            json!({"previousColumns":columns,"columns":defaults,"deleteTo":destination}),
        )?)
    };
    assert!(delete("resolved").is_err());
    let moved = delete("later")?.moved_task_ids.unwrap();
    assert_eq!(moved.len(), 2);
    assert_eq!(
        b.snapshot()?["columnLayout"]["collapsedColumns"],
        json!(["later"])
    );
    for id in &moved {
        let row = b.find(id)?;
        assert_eq!(row["later"], true);
        assert!(row.get("columnId").is_none());
    }
    let restore: Vec<_> = moved
        .iter()
        .map(|id| json!({"id":id,"from":"later","to":"custom-review"}))
        .collect();
    columns[3]["name"] = json!("QA");
    b.change_columns(serde_json::from_value(
        json!({"previousColumns":defaults,"columns":columns,"assignments":restore}),
    )?)?;
    assert_eq!(b.find(text(&first))?["columnId"], "custom-review");
    assert_eq!(b.find(text(&first))?["note"], "Keep");
    Ok(())
}

#[test]
fn task_tags_bulk_save_rollback_and_merge_across_history() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = json!({"id":"demo","enabled":true,"name":"Demo"});
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![profile.clone()];
    // Import the older chat as resolved history so it remains outside the snapshot.
    b.load_more_history(None)?;
    b.merge(
        &profile,
        vec![
            json!({"threadId":"active","updatedAt":now()/1000}),
            json!({"threadId":"old","updatedAt":1,"note":"Keep"}),
        ],
        &HashMap::new(),
    )?;
    let active = b.find("demo-active")?["id"].clone();
    let old = b.find("demo-old")?["id"].clone();
    let apply = |board: &mut Board, body| board.change_tag(serde_json::from_value(body)?);
    let save = |add| json!({"action":"save","name":"Source","color":"Blue","add":add,"remove":[]});
    assert!(apply(&mut b, save(json!([old, "missing"]))).is_err());
    assert!(b.tags()?.is_empty());
    assert!(b.find("demo-old")?["tagIds"].is_null());
    apply(&mut b, save(json!([active, old])))?;
    apply(
        &mut b,
        json!({"action":"save","name":"Target","color":"Pink","add":[],"remove":[]}),
    )?;
    let initial = b.snapshot()?;
    let source = &initial["tags"][0]["id"];
    let target = &initial["tags"][1]["id"];
    assert_eq!(initial["tags"][0]["taskCount"], 2);
    assert_eq!(initial["tags"][1]["taskCount"], 0);
    assert_eq!(initial["tasks"].as_array().unwrap().len(), 1);
    let edit = |add, remove| json!({"action":"save","id":target,"name":"Kept","color":"Teal","add":add,"remove":remove});
    assert!(apply(&mut b, edit(json!([active]), json!(["missing"]))).is_err());
    assert_eq!(b.snapshot()?["tasks"][0]["tagIds"], json!([source]));
    assert_eq!(b.snapshot()?["tags"], initial["tags"]);
    apply(&mut b, edit(json!([old]), json!([])))?;
    apply(&mut b, edit(json!([active]), json!([old])))?;
    let tagged = b.snapshot()?;
    assert_eq!(tagged["tags"][1]["overlaps"][source.as_str().unwrap()], 1);
    assert_eq!(tagged["tags"][0]["overlaps"][target.as_str().unwrap()], 1);
    let merge = |id: &Value, target: &Value| json!({"action":"merge","id":id,"target":target});
    assert!(apply(&mut b, merge(source, source)).is_err());
    assert!(apply(&mut b, merge(source, &json!("unknown"))).is_err());
    apply(&mut b, merge(source, target))?;
    assert!(b.store.setting("task-tags")?[0].get("taskCount").is_none());
    drop(b);
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![profile];
    assert_eq!(
        b.snapshot()?["tags"],
        json!([{"id":target,"name":"Kept","color":"Teal","overlaps":{},"taskCount":2}])
    );
    assert_eq!(b.find("demo-active")?["tagIds"], json!([target]));
    assert_eq!(b.find("demo-old")?["tagIds"], json!([target]));
    assert_eq!(b.find("demo-old")?["note"], "Keep");
    Ok(())
}

#[test]
fn generated_defaults_visibility_and_takeover_survive_sync() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = json!({"id":"demo","enabled":true,"name":"Demo"});
    let open = || -> Result<Board> {
        let mut b = Board::new(Store::open(dir.path(), None)?)?;
        b.profiles = vec![profile.clone()];
        Ok(b)
    };
    let mut b = open()?;
    let sync = |b: &Board, row: &Value| -> Result<()> {
        b.merge(&profile, vec![row.clone()], &index(b.visible()?))?;
        Ok(())
    };
    let mut row = json!({"threadId":"run","updatedAt":now()/1000,"generatedOrigin":true,"codexGenerated":true,
        "codexStatus":"Last turn completed","turn":{"id":"a","completedAt":now(),"startedAt":now()-2700000}});
    sync(&b, &row)?;
    assert!(b.store.tasks()?.is_empty());
    let mut options =
        json!({"showGenerated":true,"enabled":false,"delaySeconds":10,"generatedDelaySeconds":42});
    b.configure(&options)?;
    sync(&b, &row)?;
    let t = &b.snapshot()?["tasks"][0];
    assert_eq!(t["autoResolveEnabled"], true);
    assert_eq!(t["autoResolve"]["delayMs"], 42000);
    assert_eq!(t["resolvePulls"], false);
    row["turn"] = json!({"id":"running","startedAt":now()});
    row["codexStatus"] = json!("Codex running");
    sync(&b, &row)?;
    let mut running = b.find("demo-run")?;
    assert_eq!(running["autoResolve"]["sourceTurnId"], "running");
    running["autoResolve"]["deadline"] = json!(now() - 1);
    b.store.put(&running)?;
    sync(&b, &row)?;
    assert_eq!(b.task_column(&b.find("demo-run")?), "resolved");
    row["codexStatus"] = json!("Waiting for approval");
    sync(&b, &row)?;
    assert_eq!(b.task_column(&b.find("demo-run")?), "open");
    row["codexStatus"] = json!("Codex running");
    sync(&b, &row)?;
    options["maxUserMessages"] = json!(0);
    options["resolvePulls"] = json!(false);
    b.configure(&options)?;
    assert_eq!(b.find("demo-run")?["autoResolve"]["state"], "pending");
    drop(b);
    let mut b = open()?;
    assert_eq!(b.settings.generated_delay_seconds, 42);
    options["keepRunningOpen"] = json!(true);
    b.configure(&options)?;
    assert!(b.find("demo-run")?["autoResolve"].is_null());
    drop(b);
    let mut b = open()?;
    assert!(b.settings.keep_running_open);
    sync(&b, &row)?;
    assert!(b.find("demo-run")?["autoResolve"].is_null());
    row["codexStatus"] = json!("Last turn completed");
    sync(&b, &row)?;
    assert_eq!(b.find("demo-run")?["autoResolve"]["delayMs"], 42000);
    options["showGenerated"] = json!(false);
    b.configure(&options)?;
    assert!(b.visible()?.is_empty());
    assert_eq!(b.find("demo-run")?["autoResolve"]["state"], "cancelled");
    row["codexGenerated"] = json!(false);
    row["userMessageCount"] = json!(2);
    row["turn"]["id"] = json!("b");
    sync(&b, &row)?;
    row["codexGenerated"] = json!(true);
    row["userMessageCount"] = Value::Null;
    sync(&b, &row)?;
    let t = &b.snapshot()?["tasks"][0];
    assert_eq!(t["codexGenerated"], false);
    assert_eq!(t["autoResolveEnabled"], false);
    assert_eq!(t["autoResolve"]["state"], "skipped");
    Ok(())
}

mod mcp {
    use super::*;
    use crate::mcp::handle;

    fn fixture() -> Result<(tempfile::TempDir, Arc<Engine>)> {
        let dir = tempfile::tempdir()?;
        let mut b = Board::new(Store::open(dir.path(), None)?)?;
        b.profiles = vec![
            json!({"id":"work","home":dir.path(),"enabled":true,"name":"Work"}),
            json!({"id":"personal","home":"/private/other","enabled":true,"name":"Hidden"}),
        ];
        for (id, source, project) in [
            ("a", "work", "demo"),
            ("b", "work", "other"),
            ("c", "personal", "demo"),
            ("d", "work", "demo"),
        ] {
            let thread = match id {
                "d" => "00000000-0000-0000-0000-000000000004".to_owned(),
                _ => format!("thread-{id}"),
            };
            b.store.put(&json!({"id":id,"instanceId":source,"project":project,"projectFolder":format!("/workspace/{project}"),
                "title":format!("Task {id}"),"note":"Sensitive","prompt":"Private","reply":"Private","threadId":thread,
                "updatedAt":if id=="a"{5}else{10},"later":id=="d","codexStatus":"Waiting for input",
                "resolutionEvents":[{"at":4,"event":"reopened"}]}))?;
        }
        let engine = Arc::new(Engine {
            state: Mutex::new(b),
            change: Box::new(|_| {}),
            notify: Box::new(|| {}),
            local: mpsc::sync_channel(1).0,
            git: mpsc::sync_channel(1).0,
            refresh_remote: Default::default(),
        });
        Ok((dir, engine))
    }
    fn grant() -> Value {
        json!({"enabled":true,"instanceIds":["work"],"projects":["/workspace/demo"],
        "notes":false,"excerpts":false,"chats":false,"briefings":false})
    }
    fn call(e: &Arc<Engine>, name: &str, args: Value) -> Value {
        let r=handle(e,json!({"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":name,"arguments":args}})).unwrap();
        assert_eq!(r["id"], 13);
        if r["error"].is_object() {
            return r["error"].clone();
        }
        if r["result"]["isError"] == true {
            return json!("denied");
        }
        serde_json::from_str(text(&r["result"]["content"][0]["text"])).unwrap()
    }
    #[test]
    fn task_links_use_valid_thread_ids_without_profile_routing() -> Result<()> {
        let (_dir, e) = fixture()?;
        request(&e, "mcp_settings", "", grant())?;
        let url = "codex://threads/00000000-0000-0000-0000-000000000004";
        let list = call(&e, "list_tasks", json!({}));
        assert_eq!(list["items"][0]["codexUrl"], url);
        let search = call(&e, "search_tasks", json!({"query":"Task d"}));
        assert_eq!(search["items"][0]["codexUrl"], url);
        let args = json!({"taskId":"d"});
        assert_eq!(call(&e, "get_task", args.clone())["codexUrl"], url);
        assert_eq!(call(&e, "get_task_context", args)["task"]["codexUrl"], url);
        let invalid = call(&e, "get_task", json!({"taskId":"a"}));
        assert_eq!(invalid["id"], "a");
        assert!(invalid.get("codexUrl").is_none());
        Ok(())
    }

    #[test]
    fn read_only_catalog_and_scope_on_every_path() -> Result<()> {
        let (_dir, e) = fixture()?;
        let init=handle(&e,json!({"jsonrpc":"2.0","id":"a","method":"initialize","params":{"protocolVersion":"2025-06-18"}})).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
        assert!(handle(
            &e,
            json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        )
        .is_none());
        let list = handle(&e, json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})).unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 12);
        assert!(tools
            .iter()
            .all(|t| t["annotations"]["readOnlyHint"] == true));
        assert_eq!(call(&e, "list_tasks", json!({})), "denied");
        let s = request(&e, "mcp_settings", "", grant())?;
        assert_eq!(s["mcp"]["enabled"], true);
        assert_eq!(call(&e, "note", json!({"taskId":"a"}))["code"], -32602);
        assert_eq!(call(&e, "list_tasks", json!({"limit":0}))["code"], -32602);
        for id in ["b", "c", "unknown"] {
            for name in [
                "get_task",
                "get_task_context",
                "get_task_activity",
                "get_task_messages",
            ] {
                assert_eq!(call(&e, name, json!({"taskId":id})), "denied")
            }
        }
        let task = call(&e, "get_task_context", json!({"taskId":"a"}));
        assert_eq!(task["task"]["title"], "Task a");
        for private in ["Private", "Sensitive", "/workspace", "thread-a"] {
            assert!(!task.to_string().contains(private))
        }
        assert_eq!(
            call(&e, "search_tasks", json!({"query":"sensitive"}))["total"],
            0
        );
        assert_eq!(call(&e, "search_messages", json!({"query":"x"})), "denied");
        let mut cfg = grant();
        cfg["notes"] = json!(true);
        request(&e, "mcp_settings", "", cfg)?;
        assert_eq!(
            call(&e, "search_tasks", json!({"query":"Sensitive"}))["total"],
            2
        );
        assert_eq!(
            call(&e, "get_task", json!({"taskId":"a"}))["note"],
            "Sensitive"
        );
        e.lock().profiles[0]["home"] = json!("/new");
        assert_eq!(call(&e, "get_task", json!({"taskId":"a"})), "denied");
        Ok(())
    }

    #[test]
    fn explicit_sources_and_disabled_preferences() -> Result<()> {
        let (_dir, e) = fixture()?;
        e.lock()
            .profiles
            .push(json!({"id":"third","enabled":true,"home":"/workspace/third"}));
        let mut cfg = grant();
        for bad in [json!([]), json!(["work", "missing"])] {
            cfg["instanceIds"] = bad;
            assert!(request(&e, "mcp_settings", "", cfg.clone()).is_err());
        }
        cfg["instanceIds"] = json!(["work", "third"]);
        request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(call(&e, "list_tasks", json!({}))["total"], 2);
        assert_eq!(call(&e, "get_task", json!({"taskId":"c"})), "denied");
        cfg["instanceIds"] = json!(["work", "personal"]);
        request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(call(&e, "list_tasks", json!({}))["total"], 3);
        cfg["enabled"] = json!(false);
        let snap = request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(snap["mcp"]["instanceIds"], cfg["instanceIds"]);
        assert_eq!(snap["mcp"]["projects"], cfg["projects"]);
        assert_eq!(call(&e, "list_tasks", json!({})), "denied");
        Ok(())
    }

    #[test]
    fn legacy_scope_must_still_match() -> Result<()> {
        let (_dir, e) = fixture()?;
        let mut legacy = json!({"config":{"enabled":true,"instanceId":"work","other":false,
          "projects":[],"notes":false,"excerpts":false,"chats":false,"briefings":false},
          "sources":{"work":[e.lock().profiles[0]["home"],null,null]}});
        e.lock().store.save_setting("mcp-access", &legacy)?;
        assert_eq!(call(&e, "list_tasks", json!({}))["total"], 3);
        legacy["config"]["other"] = json!(true);
        legacy["sources"]["personal"] = json!(["/private/other", null, null]);
        e.lock().store.save_setting("mcp-access", &legacy)?;
        assert_eq!(call(&e, "list_tasks", json!({}))["total"], 4);
        e.lock()
            .profiles
            .push(json!({"id":"third","enabled":true,"home":"/workspace/third"}));
        assert_eq!(call(&e, "list_tasks", json!({})), "denied");
        request(&e, "mcp_settings", "", grant())?;
        assert_eq!(
            e.lock().store.setting("mcp-access")?["config"]["enabled"],
            false
        );
        e.lock().store.save_setting("mcp-access", &Value::Null)?;
        assert_eq!(call(&e, "list_tasks", json!({})), "denied");
        Ok(())
    }

    #[test]
    fn scoped_board_queries_and_paging() -> Result<()> {
        let (_dir, e) = fixture()?;
        request(&e, "mcp_settings", "", grant())?;
        let projects = call(&e, "list_projects", json!({}));
        assert_eq!(projects["total"], 1);
        assert_eq!(projects["items"][0]["count"], 2);
        let summary = call(
            &e,
            "get_board_summary",
            json!({"project":projects["items"][0]["id"]}),
        );
        assert_eq!(summary["total"], 2);
        assert_eq!(summary["columns"]["On Hold"], 1);
        let result = call(
            &e,
            "list_tasks",
            json!({"limit":1,"attention":true,"since":5}),
        );
        assert_eq!(result["nextOffset"], 1);
        assert_eq!(result["items"][0]["id"], "d");
        assert_eq!(
            call(&e, "list_tasks", json!({"offset":1}))["items"][0]["id"],
            "a"
        );
        assert_eq!(
            call(&e, "list_tasks", json!({"column":"Open","until":6}))["total"],
            1
        );
        assert_eq!(
            call(&e, "get_task_activity", json!({"taskId":"a"}))["events"][0]["event"],
            "reopened"
        );
        assert_eq!(call(&e, "list_tags", json!({}))["total"], 0);
        assert_eq!(
            call(&e, "list_columns", json!({}))["columns"][0]["name"],
            "Open"
        );
        Ok(())
    }
    #[test]
    fn briefing_requires_matching_content_grants() -> Result<()> {
        let (_dir, e) = fixture()?;
        {
            let b = e.lock();
            crate::briefing::configure(
                &b,
                crate::briefing::Settings {
                    instance_id: "work".into(),
                    other: true,
                    notes: true,
                    ..Default::default()
                },
            )?;
            let scope = crate::briefing::binding(&b, &crate::briefing::settings(&b)?);
            b.store.save_setting("briefing-history",&json!([{"scope":scope,"project":"","report":{"date":"2026-01-01","open":[{"id":"a","evidence":"Sensitive"}]}}]))?;
        }
        let mut cfg = grant();
        cfg["briefings"] = json!(true);
        cfg["projects"] = json!([]);
        request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(call(&e, "get_daily_briefing", json!({})), "denied");
        cfg["instanceIds"] = json!(["work", "personal"]);
        request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(call(&e, "get_daily_briefing", json!({})), "denied");
        cfg["notes"] = json!(true);
        cfg["instanceIds"] = json!(["work"]);
        request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(call(&e, "get_daily_briefing", json!({})), "denied");
        cfg["instanceIds"] = json!(["work", "personal"]);
        request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(
            call(&e, "get_daily_briefing", json!({}))["date"],
            "2026-01-01"
        );
        // A newly enabled monitor contributes no content to the saved briefing.
        e.lock().profiles.push(json!({
            "id":"monitor","enabled":true,"harness":"claude","home":"/workspace/monitor"
        }));
        assert_eq!(
            call(&e, "get_daily_briefing", json!({}))["date"],
            "2026-01-01"
        );
        cfg["instanceIds"] = json!(["work"]);
        request(&e, "mcp_settings", "", cfg)?;
        assert_eq!(call(&e, "get_daily_briefing", json!({})), "denied");
        Ok(())
    }
    #[test]
    fn project_context_reports_require_conversation_permission() -> Result<()> {
        let (_dir, e) = fixture()?;
        {
            let b = e.lock();
            let source = crate::briefing::Settings {
                instance_id: "work".into(),
                context: true,
                ..Default::default()
            };
            crate::briefing::configure(&b, source.clone())?;
            let scope = crate::briefing::binding(&b, &source);
            b.store.save_setting(
                "briefing-history",
                &json!([{"scope":scope,"project":"","report":{"narrative":true,"groups":[]}}]),
            )?;
        }
        let mut cfg = grant();
        cfg["briefings"] = json!(true);
        cfg["projects"] = json!([]);
        cfg["excerpts"] = json!(true);
        request(&e, "mcp_settings", "", cfg.clone())?;
        assert_eq!(call(&e, "get_daily_briefing", json!({})), "denied");
        cfg["chats"] = json!(true);
        request(&e, "mcp_settings", "", cfg)?;
        assert_eq!(call(&e, "get_daily_briefing", json!({}))["narrative"], true);
        Ok(())
    }
}

#[test]
fn keep_running_records_reopening_of_an_auto_resolved_chat() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.store.put(&json!({
        "id":"run","instanceId":"local","codexGenerated":true,
        "codexStatus":"Codex running","statusChangedAt":1,
        "autoResolve":{"state":"resolved","generatedStatus":"Codex running"}
    }))?;
    b.configure(&json!({
        "enabled":false,"delaySeconds":30,"showGenerated":true,"keepRunningOpen":true
    }))?;
    let task = b.find("run")?;
    assert_eq!(b.task_column(&task), "open");
    assert!(task["statusChangedAt"].as_f64().unwrap() > 1.);
    assert_eq!(task["resolutionEvents"][0]["event"], "reopened");
    Ok(())
}

#[test]
fn github_retries_only_failed_pulls_before_reporting_errors() -> Result<()> {
    for failures in [1, 3, 4] {
        let dir = tempfile::tempdir()?;
        let mut board = Board::new(Store::open(dir.path(), None)?)?;
        let p = json!({"id":"demo","enabled":true});
        board.profiles = vec![p.clone()];
        let rows = ["healthy", "slow"].map(|id| {
            json!({
                "threadId": id, "updatedAt": now()/1000, "pull":{"number":42}, "pullState":"open"
            })
        });
        board.merge(&p, rows.into(), &HashMap::new())?;
        let engine = Engine {
            state: Mutex::new(board),
            change: Box::new(|_| {}),
            notify: Box::new(|| {}),
            local: mpsc::sync_channel(1).0,
            git: mpsc::sync_channel(1).0,
            refresh_remote: Default::default(),
        };
        let mut delays = vec![];
        let mut healthy = 0;
        let mut slow = 0;
        engine.github(
            true,
            |_, row| {
                if row["threadId"] == "slow" {
                    slow += 1;
                    ensure!(slow > failures, "timeout {slow}");
                } else {
                    healthy += 1;
                }
                Ok(json!({"githubError":false}))
            },
            |delay| {
                delays.push(delay.as_secs());
                let board = engine.lock();
                assert!(board.sources["github"].is_null());
                assert_ne!(board.find("demo-slow").unwrap()["githubError"], true);
            },
        )?;
        assert_eq!(healthy, 1);
        assert_eq!(slow, (failures + 1).min(4));
        assert_eq!(delays, [1, 2, 4][..failures.min(3)]);
        let board = engine.lock();
        assert_eq!(board.find("demo-slow")?["githubError"], failures == 4);
        if failures == 4 {
            assert!(text(&board.sources["github"]).contains("timeout 4"));
        } else {
            assert!(board.sources["github"].is_null());
        }
    }
    Ok(())
}

#[test]
fn task_creation_resolves_only_visible_unambiguous_sessions() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    let p = json!({"id":"demo","enabled":true,"custom":true,"home":"/workspace/demo"});
    let other = json!({"id":"other","enabled":true,"distro":"Sample"});
    b.profiles = vec![p.clone(), other.clone()];
    let at = b.since();
    let creator = json!({"threadId":"creator","updatedAt":at-1,
        "createdThreadIds":["child","missing","attached","creator","child"]});
    let child = json!({"threadId":"child","updatedAt":at,"createdByTaskId":"untrusted"});
    let attached = json!({"threadId":"attached","updatedAt":at,"attachedParentId":"demo-creator"});
    b.merge(&p, vec![creator], &HashMap::new())?;
    let mut archived = b.find("demo-creator")?;
    crate::columns::place(&mut archived, "resolved");
    b.store.put(&archived)?;
    b.merge(&other, vec![child.clone()], &HashMap::new())?;
    b.merge(&p, vec![child, attached], &HashMap::new())?;
    let parent_id = b.find("demo-creator")?["id"].clone();
    let child_id = b.find("demo-child")?["id"].clone();
    let edges = |b: &Board| -> Result<Vec<(Value, Value)>> {
        let snapshot = b.snapshot()?;
        let rows = snapshot["tasks"].as_array().unwrap();
        assert!(rows
            .iter()
            .all(|t| t.get("createdThreadIds").is_none() && t.get("threadId").is_none()));
        Ok(rows
            .iter()
            .filter_map(|t| Some((t["id"].clone(), t.get("createdByTaskId")?.clone())))
            .collect())
    };
    assert!(edges(&b)?.is_empty());
    b.load_more_history(None)?;
    assert_eq!(edges(&b)?, vec![(child_id.clone(), parent_id.clone())]);

    // A partial page can add another child without losing previous creations.
    b.merge(
        &p,
        vec![json!({"threadId":"creator","updatedAt":at,"createdThreadIds":["next"]})],
        &HashMap::new(),
    )?;
    assert_eq!(edges(&b)?, vec![(child_id.clone(), parent_id.clone())]);
    b.profiles[0]["enabled"] = json!(false);
    assert!(edges(&b)?.is_empty());
    b.profiles[0] = p.clone();
    b.profiles[0]["home"] = json!("/workspace/new");
    assert!(edges(&b)?.is_empty());
    b.profiles[0] = p.clone();

    let conflict = json!({"threadId":"other-creator","updatedAt":at,"createdThreadIds":["child"],"codexGenerated":true});
    b.settings.show_generated = true;
    b.merge(&p, vec![conflict], &HashMap::new())?;
    assert!(edges(&b)?.is_empty());
    b.settings.show_generated = false;
    assert_eq!(edges(&b)?, vec![(child_id, parent_id)]);
    Ok(())
}

mod harnesses;
