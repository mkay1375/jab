use super::*;
use crate::registry;
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};

const NATIVE: &str = "11111111-2222-4333-8444-555555555555";
const TURNS: &[(&str, &str)] = &[
    ("You", "Check alpha"),
    ("Assistant", "Alpha ready"),
    ("You", "Check beta"),
    ("Assistant", "Beta ready"),
];

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../test/harnesses")
        .join(name)
}

// Board::new and the instances command both discover default profiles. Keep
// even that discovery inside a disposable home without changing parallel tests.
#[test]
fn offline_board_replay() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let node = env::split_paths(&env::var_os("PATH").context("Missing PATH")?)
        .map(|dir| dir.join(format!("node{}", env::consts::EXE_SUFFIX)))
        .find(|path| path.is_file())
        .context("Install Node 24 for the harness fixture writer")?
        .canonicalize()?;
    let mut child = Command::new(env::current_exe()?);
    child
        .env_clear()
        .current_dir(home)
        .env("JAB_TEST_NODE", node)
        .env("JAB_CODEX_HOME", home.join("codex"))
        .args(["engine::tests::harnesses_replay::isolated_", "--ignored"]);
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TMP",
        "TEMP",
        "TMPDIR",
        "XDG_DATA_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
    ] {
        child.env(key, home);
    }
    #[cfg(windows)]
    child.env(
        "SystemRoot",
        env::var_os("SystemRoot").context("Missing Windows root")?,
    );
    ensure!(
        child.status()?.success()
            && ["passed", "cursor-list-passed", "cursor-append-passed"]
                .iter()
                .all(|marker| home.join(marker).is_file()),
        "Offline board replay failed or did not run"
    );
    Ok(())
}

fn change(node: &Path, root: &Path, name: &str) -> Result<()> {
    ensure!(
        Command::new(node)
            .arg(fixture("source.mjs"))
            .arg(root)
            .arg(name)
            .status()?
            .success(),
        "Fixture stage failed: {name}"
    );
    Ok(())
}

fn cursor_fixture() -> Result<(tempfile::TempDir, Arc<Engine>)> {
    let node = PathBuf::from(env::var_os("JAB_TEST_NODE").context("Use offline_board_replay")?);
    let root = tempfile::tempdir()?;
    change(&node, root.path(), "first")?;
    let e = open(&root.path().join("board"))?;
    Ok((root, e))
}

#[test]
#[ignore = "spawned by offline_board_replay in an isolated home"]
fn isolated_cursor_metadata() -> Result<()> {
    let (root, e) = cursor_fixture()?;
    let home = root.path().join("cursor");
    let full = add_folder(&e, "cursor", &home, Value::Null)?;
    let p = folder(&e, "cursor", &home.join("chats"), Value::Null)?;
    let preview = request(&e, "agents_preview", "", p.clone())?;
    capabilities(&preview, false, "cursor");
    assert_eq!(preview["health"]["history"], "unsupported");
    let session = &preview["sessions"][0];
    assert_eq!(session["id"], NATIVE);
    assert_eq!(session["title"], "Demo");
    assert_eq!(session["messages"], json!([]));
    assert!(
        preview["proof"].is_string(),
        "Listed Cursor metadata needs a save proof"
    );
    let metadata = save(&e, p, &preview, false)?;
    let board = sync(&e)?;
    let profile = board["instances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == metadata)
        .unwrap();
    capabilities(profile, false, "cursor");
    let listed = card(&board, &metadata, NATIVE);
    let original = card(&board, &full, NATIVE);
    assert_ne!(listed["id"], original["id"]);
    assert_eq!(listed["title"], "Demo");
    transcript(&e, text(&original["id"]), &TURNS[..2])?;
    if let Ok(chat) = request(&e, "conversation", text(&listed["id"]), Value::Null) {
        assert_eq!(chat["messages"], json!([]));
    }
    fs::write("cursor-list-passed", b"ok")?;
    Ok(())
}

#[test]
#[ignore = "spawned by offline_board_replay in an isolated home"]
fn isolated_cursor_append() -> Result<()> {
    let (root, e) = cursor_fixture()?;
    let home = root.path().join("cursor");
    let cursor = add_folder(&e, "cursor", &home, Value::Null)?;
    let before = sync(&e)?;
    let original = card(&before, &cursor, NATIVE);
    let id = text(&original["id"]);
    transcript(&e, id, &TURNS[..2])?;
    let path = home
        .join("projects/workspace-demo-project/agent-transcripts")
        .join(NATIVE)
        .join(format!("{NATIVE}.jsonl"));
    writeln!(
        fs::OpenOptions::new().append(true).open(path)?,
        "{}",
        json!({
            "role":"assistant", "message":{"content":[{"type":"text","text":"Follow-up"}]}
        })
    )?;
    let after = sync(&e)?;
    let updated = card(&after, &cursor, NATIVE);
    transcript(&e, id, &[TURNS[0], TURNS[1], ("Assistant", "Follow-up")])?;
    assert!(original["updatedAt"].is_null());
    for key in [
        "id",
        "title",
        "updatedAt",
        "userMessageCount",
        "sourceStatus",
    ] {
        assert_eq!(original[key], updated[key], "{key}");
    }
    let revision = |row: &Value| {
        row["transcriptRevision"]
            .as_u64()
            .expect("Expected numeric transcriptRevision")
    };
    assert_ne!(revision(original), revision(updated));
    let unchanged = sync(&e)?;
    assert_eq!(
        revision(updated),
        revision(card(&unchanged, &cursor, NATIVE))
    );
    fs::write("cursor-append-passed", b"ok")?;
    Ok(())
}

#[test]
#[ignore = "spawned by offline_board_replay in an isolated home"]
fn isolated_board() -> Result<()> {
    let node = PathBuf::from(env::var_os("JAB_TEST_NODE").context("Use offline_board_replay")?);
    let root = tempfile::tempdir()?;
    let stage = |name: &str| change(&node, root.path(), name);
    stage("first")?;
    let database = env::current_dir()?.join("board");
    let mut e = open(&database)?;
    let mapping = |name: &str| -> Result<Value> {
        Ok(serde_json::from_slice(&fs::read(root.path().join(name))?)?)
    };
    let custom = root.path().join("custom");
    for name in ["malformed.json", "escape.json"] {
        let p = folder(&e, "jsonl", &custom, mapping(name)?)?;
        assert!(request(&e, "agents_preview", "", p).is_err());
    }
    let claude = add_folder(&e, "claude", &root.path().join("claude"), Value::Null)?;
    let cursor = add_folder(&e, "cursor", &root.path().join("cursor"), Value::Null)?;
    let opencode = add_folder(&e, "opencode", &root.path().join("opencode"), Value::Null)?;
    let jsonl = add_folder(&e, "jsonl", &custom, mapping("mapping.json")?)?;
    let other = tempfile::tempdir()?;
    fs::write(
        other.path().join("second.jsonl"),
        fs::read_to_string(custom.join("demo.jsonl"))?.replace("Checking tests", "Independent"),
    )?;
    let sibling = add_folder(&e, "jsonl", other.path(), mapping("mapping.json")?)?;
    // The WebView learns about profile capabilities from revision events.
    let published = Arc::new(AtomicU64::new(0));
    let counter = published.clone();
    Arc::get_mut(&mut e).unwrap().change = Box::new(move |revision| {
        counter.store(revision, Ordering::SeqCst);
    });
    let first = sync(&e)?;
    assert_eq!(first["revision"], published.load(Ordering::SeqCst));
    for profile in first["instances"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["custom"] == true)
    {
        capabilities(profile, true, text(&profile["harness"]));
    }
    assert_eq!(first["tasks"].as_array().unwrap().len(), 5);
    let mut ids = HashSet::new();
    let mut initial =
        |profile: &str, harness: &str, native: &str, expected: &[(&str, &str)]| -> Result<&str> {
            let row = card(&first, profile, native);
            assert_eq!(row["harness"], harness);
            assert_eq!(row["cwd"], "/workspace/demo-project");
            if harness == "jsonl" {
                assert_eq!(row["sourceStatus"], "running");
                assert_eq!(row["updatedAt"].as_f64(), Some(1_767_323_045.0));
            }
            let id = text(&row["id"]);
            assert!(ids.insert(id));
            transcript(&e, id, expected)?;
            Ok(id)
        };
    let claude_id = initial(&claude, "claude", NATIVE, &TURNS[..2])?;
    let cursor_id = initial(&cursor, "cursor", NATIVE, &TURNS[..2])?;
    let opencode_id = initial(&opencode, "opencode", "ses_demo", &TURNS[..2])?;
    let custom_id = initial(&jsonl, "jsonl", "s1", &[("Assistant", "Checking tests")])?;
    let sibling_id = initial(&sibling, "jsonl", "s1", &[("Assistant", "Independent")])?;
    edit(&e, claude_id)?;
    stage("partial")?;
    sync(&e)?;
    transcript(&e, claude_id, &TURNS[..2])?;
    edit(&e, cursor_id)?;
    pause(&e, &cursor, true)?;
    drop(e);
    stage("second")?;
    let e = open(&database)?;
    let saved = e.lock().find(cursor_id)?;
    let next = sync(&e)?;
    assert_eq!(e.lock().find(cursor_id)?, saved);
    let paused = card(&next, &cursor, NATIVE);
    assert_eq!(paused["id"], cursor_id);
    assert_eq!(paused["sourceStatus"], "stale");
    assert_eq!(paused["title"], "Reviewed");
    assert_eq!(paused["note"], "Keep this");
    assert_eq!(paused["userMessageCount"], 1);
    retained(&e, cursor_id)?;
    transcript(&e, cursor_id, &TURNS[..2])?;
    request(&e, "note", cursor_id, json!({"note":"Edited while paused"}))?;
    assert!(request(&e, "agents_reconnect", "", json!({"id":cursor})).is_err());
    assert_eq!(card(&next, &jsonl, "s1")["sourceStatus"], "unknown");
    transcript(
        &e,
        custom_id,
        &[("Assistant", "Checking tests"), ("Assistant", "Waiting")],
    )?;
    transcript(&e, sibling_id, &[("Assistant", "Independent")])?;
    transcript(&e, claude_id, TURNS)?;
    transcript(&e, opencode_id, TURNS)?;
    pause(&e, &cursor, false)?;
    request(&e, "agents_reconnect", "", json!({"id":cursor}))?;
    stage("duplicate")?;
    let resumed = sync(&e)?;
    let active = card(&resumed, &cursor, NATIVE);
    assert_eq!(active["id"], cursor_id);
    assert_eq!(active["title"], "Reviewed");
    assert_eq!(active["note"], "Edited while paused");
    assert_eq!(active["userMessageCount"], 2);
    assert_eq!(
        active["sourceStatus"],
        card(&first, &cursor, NATIVE)["sourceStatus"]
    );
    retained_with_note(&e, cursor_id, "Edited while paused")?;
    transcript(&e, claude_id, TURNS)?;
    transcript(&e, cursor_id, TURNS)?;
    drop(e);
    stage("rotate")?;
    // Give the replacement a distinct last message. A reader returning a stale
    // snapshot would otherwise pass because rotation preserves the four turns.
    let rotated = root
        .path()
        .join("claude/projects/-workspace-demo-project")
        .join(format!("{NATIVE}.jsonl"));
    fs::write(
        &rotated,
        fs::read_to_string(&rotated)?.replace("Beta ready", "Beta fixed"),
    )?;
    fs::write(
        root.path().join("opencode/opencode.db"),
        b"broken private-content",
    )?;
    fs::write(
        other.path().join("second.jsonl"),
        fs::read_to_string(custom.join("demo.jsonl"))?
            .replace("Waiting", "Recovered independently"),
    )?;
    let e = open(&database)?;
    let last = sync(&e)?;
    assert_eq!(e.lock().store.tasks()?.len(), 5);
    let err = last["sources"][&opencode]
        .as_str()
        .context("Missing OpenCode error")?;
    assert!(!err.contains("private-content"));
    assert!(last["sources"][&sibling].is_null());
    assert_eq!(card(&last, &claude, NATIVE)["id"], claude_id);
    retained(&e, claude_id)?;
    let mut replaced = TURNS.to_vec();
    replaced[3].1 = "Beta fixed";
    transcript(&e, claude_id, &replaced)?;
    transcript(&e, cursor_id, TURNS)?;
    transcript(
        &e,
        sibling_id,
        &[
            ("Assistant", "Checking tests"),
            ("Assistant", "Recovered independently"),
        ],
    )?;
    assert_eq!(card(&last, &cursor, NATIVE)["id"], cursor_id);
    assert!(!matches!(
        text(&card(&last, &cursor, NATIVE)["sourceStatus"]),
        "running" | "completed"
    ));
    let mut profiles = last["instances"].clone();
    profiles
        .as_array_mut()
        .unwrap()
        .retain(|p| p["id"] != claude);
    request(&e, "instances", "", profiles)?;
    retained(&e, claude_id)?;
    drop(e);
    acp(&node)?;
    fs::write("passed", b"ok")?;
    Ok(())
}

// Drive the real sync path explicitly. No timers, GitHub worker or app launches.
fn open(path: &Path) -> Result<Arc<Engine>> {
    let mut board = Board::new(Store::open(path, None)?)?;
    // Load the historical fixture dates even when the host clock moves on.
    board.days = 3650;
    for p in &mut board.profiles {
        if p["custom"] != true {
            p["enabled"] = json!(false);
        }
    }
    Ok(Arc::new(Engine {
        state: Mutex::new(board),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    }))
}

fn sync(e: &Arc<Engine>) -> Result<Value> {
    let before = e.lock().revision;
    e.sync()?;
    let snapshot = request(e, "board", "", Value::Null)?;
    assert!(snapshot["revision"].as_u64().unwrap() > before);
    Ok(snapshot)
}

fn folder(e: &Arc<Engine>, harness: &str, home: &Path, config: Value) -> Result<Value> {
    let mut p = registry::grant(
        &mut e.lock(),
        &json!({"harness":harness,"home":home.canonicalize()?}),
    )?;
    p["harness"] = json!(harness);
    if !config.is_null() {
        p["config"] = config;
    }
    Ok(p)
}

fn add_folder(e: &Arc<Engine>, harness: &str, home: &Path, config: Value) -> Result<String> {
    let p = folder(e, harness, home, config)?;
    let preview = request(e, "agents_preview", "", p.clone())?;
    assert_eq!(preview["capabilities"]["follow"], true);
    save(e, p, &preview, true)
}

fn save(e: &Arc<Engine>, mut p: Value, preview: &Value, history: bool) -> Result<String> {
    let mut profiles = platform::public_profiles(&e.lock().profiles);
    let name = format!("Replay {}", profiles.as_array().unwrap().len());
    extend(
        &mut p,
        json!({"name":name,"id":"","custom":true,"enabled":true,"proof":preview["proof"]}),
    );
    profiles.as_array_mut().unwrap().push(p);
    let saved = request(e, "instances", "", profiles)?;
    let row = saved["instances"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == name)
        .context("Missing profile")?;
    capabilities(preview, history, text(&row["harness"]));
    assert_eq!(row["todoEligible"], false);
    let id = text(&row["id"]);
    assert!(!id.is_empty());
    Ok(id.to_owned())
}

fn capabilities(row: &Value, history: bool, harness: &str) {
    let caps = &row["capabilities"];
    assert_eq!(caps["list"], true);
    assert_eq!(caps["history"], history);
    assert_eq!(caps["send"], false);
    assert_eq!(
        caps["open"],
        history && matches!(harness, "claude" | "cursor" | "opencode")
    );
    for field in ["installation", "authentication", "history", "state"] {
        assert!(row["health"][field].is_string());
    }
}

fn pause(e: &Arc<Engine>, id: &str, paused: bool) -> Result<()> {
    let mut profiles = platform::public_profiles(&e.lock().profiles);
    let row = profiles
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|r| r["id"] == id)
        .unwrap();
    row["enabled"] = json!(!paused);
    request(e, "instances", "", profiles)?;
    Ok(())
}

fn card<'a>(snapshot: &'a Value, profile: &str, native: &str) -> &'a Value {
    let mut rows = snapshot["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["instanceId"] == profile && t["nativeId"] == native);
    let row = rows.next().expect("Missing external session");
    assert!(rows.next().is_none());
    assert_eq!(row["environmentId"], "local");
    let harness = text(&row["harness"]);
    if matches!(harness, "claude" | "cursor" | "opencode")
        && row["sourceStatus"] != "stale"
        && row["sourceMetadata"]["metadataOnly"] != true
    {
        assert_eq!(row["openUrl"], format!("jab-agent:{}", text(&row["id"])));
        match harness {
            "cursor" => assert_eq!(
                row["chatLink"],
                format!("cursor://anysphere.cursor-deeplink/agent?id={native}")
            ),
            "opencode" => assert_eq!(row["chatLink"], format!("opencode://session/{native}")),
            _ => assert!(row["chatLink"].is_null()),
        }
    } else {
        assert!(row["openUrl"].is_null());
        assert!(row["chatLink"].is_null());
    }
    row
}

fn transcript(e: &Arc<Engine>, id: &str, expected: &[(&str, &str)]) -> Result<()> {
    let chat = request(e, "conversation", id, Value::Null)?;
    let messages: Vec<_> = chat["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (text(&m["role"]), text(&m["text"])))
        .collect();
    assert_eq!(messages, expected);
    assert!(chat["nextCursor"].is_null());
    Ok(())
}

fn edit(e: &Arc<Engine>, id: &str) -> Result<()> {
    request(e, "rename", id, json!({"title":"Reviewed"}))?;
    request(e, "note", id, json!({"note":"Keep this"}))?;
    request(e, "later", id, json!({"later":true}))?;
    // Seed a verified manual link locally so no remote lookup is involved.
    let b = e.lock();
    let mut row = b.find(id)?;
    extend(
        &mut row,
        json!({"linkSource":"manual","pull":{"host":"github.com","owner":"demo","name":"project","number":42}}),
    );
    b.store.put(&row)?;
    Ok(())
}

fn retained(e: &Arc<Engine>, id: &str) -> Result<()> {
    retained_with_note(e, id, "Keep this")
}

fn retained_with_note(e: &Arc<Engine>, id: &str, note: &str) -> Result<()> {
    let b = e.lock();
    let row = b.find(id)?;
    assert_eq!(row["customTitle"], "Reviewed");
    assert_eq!(row["note"], note);
    assert_eq!(b.task_column(&row), "later");
    assert_eq!(row["linkSource"], "manual");
    assert_eq!(row["pull"]["number"], 42);
    Ok(())
}

fn acp(node: &Path) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    for (mode, load) in [
        ("none", false),
        ("list", true),
        ("replay", false),
        ("replay", true),
    ] {
        let log = dir.path().join(format!("{mode}-{load}.jsonl"));
        let config = json!({"version":1,"executable":node,"args":[fixture("acp.mjs"),mode,log],"readOnlyLoad":load});
        let p = json!({"harness":"acp","config":config});
        assert!(request(&e, "agents_check", "", p.clone()).is_err());
        assert!(!log.exists());
        registry::allow_test_command(&mut e.lock(), &config);
        let preview = request(
            &e,
            "agents_check",
            "",
            json!({"harness":"acp","config":config,"trusted":true}),
        )?;
        let history = mode == "replay" && load;
        if mode == "none" {
            assert_eq!(preview["capabilities"]["list"], false);
            assert_eq!(preview["capabilities"]["history"], false);
            assert!(!preview["proof"].is_string());
        } else {
            let profile = save(&e, p, &preview, history)?;
            let board = sync(&e)?;
            let row = board["instances"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == profile)
                .unwrap();
            capabilities(row, history, "acp");
            for native in [NATIVE, "s2"] {
                let task = card(&board, &profile, native);
                let id = text(&task["id"]);
                if history {
                    transcript(&e, id, &TURNS[..2])?;
                } else if let Ok(chat) = request(&e, "conversation", id, Value::Null) {
                    assert_eq!(chat["messages"], json!([]));
                }
            }
        }
        let requests: Vec<Value> = fs::read_to_string(log)?
            .lines()
            .map(serde_json::from_str)
            .collect::<serde_json::Result<_>>()?;
        assert_eq!(requests[0]["method"], "initialize");
        assert_eq!(
            requests.iter().any(|r| r["cursor"] == "next"),
            mode != "none"
        );
        assert_eq!(
            requests.iter().any(|r| r["method"] == "session/load"),
            history
        );
        assert!(requests.iter().all(|r| match text(&r["method"]) {
            "initialize" => true,
            "session/list" => mode != "none",
            "session/load" => history,
            _ => false,
        }));
    }
    assert_eq!(e.lock().store.tasks()?.len(), 6);
    Ok(())
}

#[test]
#[ignore = "opt-in observer for the isolated CLI runner"]
fn observe_cli() -> Result<()> {
    let harness = env::var("JAB_TEST_HARNESS")?;
    let stage = env::var("JAB_TEST_STAGE")?;
    let home = PathBuf::from(env::var("JAB_TEST_PROFILE")?);
    let board = PathBuf::from(env::var("JAB_TEST_BOARD")?);
    let native = env::var("JAB_TEST_NATIVE")?;
    ensure!(matches!(harness.as_str(), "claude" | "opencode"));
    ensure!(home.is_absolute() && home.is_dir() && board.is_absolute() && board.is_dir());
    let first = stage == "first";
    ensure!(first || stage == "second");
    ensure!(first == fs::read_dir(&board)?.next().is_none());
    let e = open(&board)?;
    if first {
        add_folder(&e, &harness, &home, Value::Null)?;
    }
    let profiles = e.lock().profiles.clone();
    let enabled: Vec<_> = profiles.iter().filter(|p| p["enabled"] == true).collect();
    ensure!(
        enabled.len() == 1 && enabled[0]["harness"] == harness && enabled[0]["distro"].is_null()
    );
    ensure!(Path::new(text(&enabled[0]["home"])).canonicalize()? == home.canonicalize()?);
    let profile = text(&enabled[0]["id"]);
    let snapshot = sync(&e)?;
    ensure!(snapshot["sources"][profile].is_null());
    ensure!(e.lock().store.tasks()?.len() == 1);
    let row = card(&snapshot, profile, &native);
    let id = text(&row["id"]);
    if first {
        transcript(&e, id, &TURNS[..2])?;
        edit(&e, id)?;
    } else {
        retained(&e, id)?;
        transcript(&e, id, TURNS)?;
    }
    Ok(())
}
