use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};

const THREAD: &str = "00000000-0000-0000-0000-000000000001";
const PROMPT: &str = "Preserve \"quotes\", 'symbols' $(exit 4)\n雪\n";

fn stub(dir: &Path, script: &str) -> Result<PathBuf> {
    let bin = dir.join("codex");
    fs::write(&bin, format!("#!/bin/sh\nset -eu\n{script}\n"))?;
    fs::set_permissions(&bin, fs::Permissions::from_mode(0o700))?;
    Ok(bin)
}

#[test]
fn list_enabled_skills_for_selected_project() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().canonicalize()?;
    let cwd = root.to_str().unwrap();
    let bin = stub(
        &root,
        r#"
while IFS= read -r msg; do
    case "$msg" in
      *'"method":"initialize"'*) echo '{"id":1,"result":{}}';;
      *'"method":"initialized"'*) ;;
      *'"method":"skills/list"'*) echo "$RESULT";;
      *) exit 12;;
    esac
done
"#,
    )?;
    let mut helper = Helper::new(&json!({"home":cwd,"enabled":true}), cwd, &bin)?;
    helper.command.env(
        "RESULT",
        json!({"id":2,"result":{"data":[
            {"cwd":"/other","skills":[]},
            {"cwd":cwd,"skills":[
                {"name":"demo","path":"/demo/SKILL.md","enabled":true,"description":"Review"},
                {"name":"off","path":"/off/SKILL.md","enabled":false}
            ]}
        ]}})
        .to_string(),
    );
    assert_eq!(
        helper.skills(cwd)?,
        vec![json!({"name":"demo","path":"/demo/SKILL.md","description":"Review"})]
    );
    Ok(())
}

#[test]
fn separate_helpers_exit_between_creation_queue_and_wake() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().canonicalize()?;
    let bin = stub(
        &root,
        r#"
[ "$*" = "app-server --listen stdio://" ]
[ "$PWD" = "$CODEX_HOME/雪 Project" ]
if env | grep -Eq "^(CODEX_THREAD_ID|CODEX_APP_SERVER_USE_LOCAL_DAEMON|CODEX_INTERNAL_ORIGINATOR_OVERRIDE)="; then exit 11; fi
echo "$$" >> "$CODEX_HOME/pids"
while IFS= read -r msg; do
    printf '%s\n' "$msg" >> "$CODEX_HOME/messages"
    case "$msg" in
      *'"method":"initialize"'*) echo '{"id":1,"result":{}}';;
      *'"method":"initialized"'*) ;;
      *'"method":"thread/start"'*) echo '{"method":"thread/started"}'; echo "$START";;
      *'"method":"thread/name/set"'*) echo '{"id":3,"result":{}}';;
      *'"method":"thread/settings/update"'*) echo '{"id":4,"result":{}}';;
      *'"method":"thread/queue/list"'*) echo '{"id":2,"result":{"data":[]}}';;
      *'"method":"thread/queue/add"'*)
        [ -f "$CODEX_HOME/finished" ]
        echo '{"id":3,"result":{"queuedSubmission":{"clientUserMessageId":"test-id","id":"queued"}}}';;
      *) exit 12;;
    esac
done
echo "$$" >> "$CODEX_HOME/finished"
"#,
    )?;
    for folder in ["Alpha", "Beta"] {
        let home = root.join(folder);
        let path = home.join("雪 Project");
        fs::create_dir_all(&path)?;
        let cwd = path.to_str().unwrap();
        let p = json!({"id":folder,"enabled":true,"home":home});
        let alias = home.join("alias");
        symlink(&path, &alias)?;
        assert!(!same_project(cwd, &json!(home)));
        let mut creator = Helper::new(&p, cwd, &bin)?;
        creator.command.env(
            "START",
            json!({"id":2,"result":{"thread":{"id":THREAD,"cwd":alias}}}).to_string(),
        );
        assert_eq!(
            creator.create(
                cwd,
                "Example",
                "demo-large",
                "high",
                Arc::new(|_| {
                    // App exit cannot take its write guard while the helper is active.
                    assert!(STOPPING.try_write().is_err());
                    Ok(())
                })
            )?,
            THREAD
        );
        Helper::new(&p, cwd, &bin)?.queue(
            THREAD,
            "test-id",
            vec![json!({"type":"text","text":PROMPT})],
            Box::new(|| Ok(())),
        )?;
        let pids = fs::read_to_string(home.join("pids"))?;
        assert_eq!(pids, fs::read_to_string(home.join("finished"))?);
        assert_eq!(pids.lines().collect::<HashSet<_>>().len(), 2);
        let requests: Vec<Value> = fs::read_to_string(home.join("messages"))?
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let methods: Vec<_> = requests
            .iter()
            .map(|r| r["method"].as_str().unwrap())
            .collect();
        assert_eq!(
            methods,
            [
                "initialize",
                "initialized",
                "thread/start",
                "thread/name/set",
                "thread/settings/update",
                "initialize",
                "initialized",
                "thread/queue/list",
                "thread/queue/add"
            ]
        );
        for msg in [&requests[0], &requests[5]] {
            assert_eq!(msg["params"]["capabilities"]["experimentalApi"], true);
        }
        assert_eq!(
            requests[2]["params"],
            json!({"cwd":cwd,"ephemeral":false,"model":"demo-large","config":{"model_reasoning_effort":"high"}})
        );
        assert_eq!(
            requests[3]["params"],
            json!({"threadId":THREAD,"name":"Example"})
        );
        assert_eq!(
            requests[4]["params"],
            json!({"threadId":THREAD,"model":"demo-large","effort":"high"})
        );
        assert_eq!(requests[7]["params"], json!({"threadId":THREAD,"limit":1}));
        assert_eq!(
            requests[8]["params"],
            json!({
                "threadId":THREAD,"clientUserMessageId":"test-id",
                "input":[{"type":"text","text":PROMPT}]
            })
        );
        fs::remove_file(home.join("messages"))?;
        let mut untitled = Helper::new(&p, cwd, &bin)?;
        untitled.command.env(
            "START",
            json!({"id":2,"result":{"thread":{"id":THREAD,"cwd":alias}}}).to_string(),
        );
        assert_eq!(
            untitled.create(cwd, "Fix theme reset", "", "", Arc::new(|_| Ok(())))?,
            THREAD
        );
        let messages = fs::read_to_string(home.join("messages"))?;
        assert!(messages.contains("thread/name/set"));
        assert!(messages.contains("Fix theme reset"));
        assert!(!messages.contains("thread/settings/update"));
        assert!(!messages.contains("model_reasoning_effort"));
        assert!(!messages.contains("\"model\""));
    }
    assert_eq!(wake_link(THREAD)?, format!("codex://threads/wake/{THREAD}"));
    assert!(wake_link(&format!("{THREAD}?hostId=wrong")).is_err());
    let profiles = [json!({"id":"personal","enabled":true})];
    assert!(target(&profiles, &format!("jab://personal/threads/wake/{THREAD}")).is_err());
    Ok(())
}

#[test]
fn records_created_id_before_naming_or_exit_can_fail() -> Result<()> {
    for finish in [
        r#"echo '{"id":3,"error":{"message":"name failed"}}'"#,
        r#"echo '{"id":3,"result":{}}'; exit 2"#,
    ] {
        let dir = tempfile::tempdir()?;
        let home = dir.path();
        let cwd = home.to_str().unwrap();
        let p = json!({"id":"demo","home":home,"enabled":true});
        let recorded = home.join("recorded");
        let bin = stub(
            home,
            &format!(
                r#"
read -r init
echo '{{"id":1,"result":{{}}}}'
read -r initialized
read -r start
echo "$START"
read -r name
[ -f "$CODEX_HOME/recorded" ]
echo "$name" > "$CODEX_HOME/name"
{finish}"#
            ),
        )?;
        let mut creator = Helper::new(&p, cwd, &bin)?;
        creator.command.env(
            "START",
            json!({"id":2,"result":{"thread":{"id":THREAD,"cwd":cwd}}}).to_string(),
        );
        let created: Created = Arc::new(move |id| {
            fs::write(&recorded, id)?;
            Ok(())
        });
        assert!(creator.create(cwd, "Example", "", "", created).is_err());
        assert_eq!(fs::read_to_string(home.join("recorded"))?, THREAD);
        assert!(fs::read_to_string(home.join("name"))?.contains("thread/name/set"));
    }
    Ok(())
}

#[test]
fn refuses_symlinked_helper() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = dir.path().join("ChatGPT.app");
    let cli = app.join(CLI);
    fs::create_dir_all(cli.parent().unwrap())?;
    let fake = stub(dir.path(), "exit 0")?;
    symlink(&fake, &cli)?;
    let err = installation_paths(&app).unwrap_err();
    assert!(err.to_string().contains("bundled Codex CLI"));
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn refuses_unsigned_app() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = dir.path().join("ChatGPT.app");
    let cli = app.join(CLI);
    fs::create_dir_all(cli.parent().unwrap())?;
    fs::copy(stub(dir.path(), "exit 0")?, &cli)?;
    let err = verified_installation(&app).unwrap_err();
    assert!(err.to_string().contains("OpenAI signature"));
    assert!(verify_signature(Path::new("/usr/bin/true"), "codex").is_err());
    Ok(())
}

#[test]
fn invalid_receipts_and_unexpected_helpers_cannot_signal_success() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let p = json!({"id":"demo","home":dir.path(),"enabled":true});
    for response in [
        r#"echo '{"id":3,"result":{"queuedSubmission":{"id":"q","clientUserMessageId":"wrong"}}}'"#,
        r#"echo '{"id":3,"result":{"queuedSubmission":{"id":"q","clientUserMessageId":"demo"}}}'; exit 2"#,
        r#"echo '{"id":3,"method":"requestApproval"}'"#,
        r#"echo '{"id":3,"error":{"message":"private prompt"}}'"#,
        r#"echo '{"id":4,"result":{}}'"#,
        "echo 'private prompt'",
        "exit 0",
    ] {
        let script = format!(
            r#"read -r init
echo '{{"id":1,"result":{{}}}}'
read -r initialized
read -r check
echo '{{"id":2,"result":{{"data":[]}}}}'
read -r msg
{response}"#
        );
        let bin = stub(dir.path(), &script)?;
        let failure = Helper::new(&p, dir.path().to_str().unwrap(), &bin)?
            .queue(
                THREAD,
                "demo",
                vec![json!({"type":"text","text":"private prompt"})],
                Box::new(|| Ok(())),
            )
            .unwrap_err();
        assert!(!failure.to_string().contains("private prompt"));
    }
    Ok(())
}

#[test]
fn stalled_helper_is_killed_and_reaped() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let p = json!({"id":"demo","home":home,"enabled":true});
    let bin = stub(home, r#"echo "$$" > "$CODEX_HOME/pid"; exec /bin/sleep 60"#)?;
    let mut helper = Helper::new(&p, home.to_str().unwrap(), &bin)?;
    helper.timeout = Duration::from_millis(500);
    let error = helper
        .queue(
            THREAD,
            "demo",
            vec![json!({"type":"text","text":PROMPT})],
            Box::new(|| panic!("no initialization response")),
        )
        .unwrap_err();
    assert!(error.to_string().contains("timed out"));
    let pid = fs::read_to_string(home.join("pid"))?
        .trim()
        .parse::<i32>()?;
    // SAFETY: Signal 0 checks existence without delivering a signal.
    assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
    Ok(())
}

#[test]
fn only_a_unique_local_profile_and_its_own_projects_are_eligible() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    for folder in ["home", "other", "profile", "demo", "unused"] {
        fs::create_dir(root.join(folder))?;
    }
    symlink(root.join("home"), root.join("aliased"))?;
    let p = json!({"id":"one","enabled":true,"home":root.join("home"),"profile":root.join("profile"),"custom":true});
    check_profile(std::slice::from_ref(&p), &p)?;
    symlink(root.join("profile"), root.join("default"))?;
    for id in ["personal", "local"] {
        let profiles = [
            p.clone(),
            json!({"id":id,"enabled":true,"home":root.join("other")}),
        ];
        for selected in &profiles {
            assert!(check_profile_at(&profiles, selected, &root.join("default")).is_err());
            check_profile_at(&profiles, selected, &root.join("unused"))?;
        }
        let default = root.join("default");
        assert!(check_profile_at(&profiles, &profiles[1], &root.join("missing")).is_err());
        let target = || crate::board::drafts::destination_at(&profiles[1], Some(&default));
        let saved = target();
        fs::remove_file(&default)?;
        symlink(root.join("unused"), &default)?;
        assert_ne!(saved, target());
        fs::remove_file(&default)?;
        symlink(root.join("profile"), &default)?;
        assert_eq!(saved, target());
    }
    for other in [
        json!({"id":"two","enabled":true,"home":root.join("aliased")}),
        json!({"id":"two","enabled":true,"home":root.join("other"),"profile":root.join("profile")}),
    ] {
        assert!(check_profile(&[p.clone(), other], &p).is_err());
    }
    for (field, val) in [
        ("enabled", json!(false)),
        ("distro", json!("Ubuntu")),
        ("profile", Value::Null),
    ] {
        let mut invalid = p.clone();
        invalid[field] = val;
        assert!(check_profile(std::slice::from_ref(&invalid), &invalid).is_err());
    }
    let project = root.join("demo");
    fs::write(
        root.join("home/.codex-global-state.json"),
        json!({"electron-saved-workspace-roots":[project]}).to_string(),
    )?;
    check_project(&p, project.to_str().unwrap(), false)?;
    assert!(check_project(&p, root.join("unused").to_str().unwrap(), false).is_err());
    check_project(&p, root.join("unused").to_str().unwrap(), true)?;
    assert!(check_project(&p, "relative", true).is_err());
    Ok(())
}

#[test]
fn check_the_original_empty_thread_before_recovering_setup() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let p = json!({"id":"demo","home":dir.path()});
    let state = rusqlite::Connection::open(dir.path().join("state_1.sqlite"))?;
    state.execute_batch(
        "CREATE TABLE threads(id TEXT PRIMARY KEY, created_at, updated_at, source, archived, name, cwd, first_user_message);
         INSERT INTO threads VALUES ('demo',1,2,'appServer',0,'Chat','/workspace/sample','');"
    )?;
    require_empty(&p, "/workspace/sample", "demo")?;
    assert!(require_empty(&p, "/workspace/other", "demo").is_err());
    assert!(require_empty(&p, "/workspace/sample", "missing").is_err());
    let path = dir.path().join("rollout.jsonl");
    state.execute_batch("ALTER TABLE threads ADD COLUMN rollout_path TEXT;")?;
    state.execute(
        "UPDATE threads SET rollout_path=?1",
        [path.to_str().unwrap()],
    )?;
    assert!(require_empty(&p, "/workspace/sample", "demo").is_err());
    for data in [
        "",
        "{\"type\":\"session_meta\",\"payload\":{\"id\":\"other\"}}\n",
    ] {
        fs::write(&path, data)?;
        assert!(require_empty(&p, "/workspace/sample", "demo").is_err());
    }
    let header = "{\"type\":\"session_meta\",\"payload\":{\"id\":\"demo\"}}\n";
    for data in [
        "malformed\n".to_string(),
        "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"assistant\"}}\n"
            .to_string(),
        "{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\"}}\n".to_string(),
        "{\"type\":\"event_msg\",\"payload\":{".to_string(),
        format!("{}\n", "x".repeat(1024 * 1024 + 8)),
        "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\"}}\n"
            .to_string(),
    ] {
        fs::write(&path, format!("{header}{data}"))?;
        assert!(require_empty(&p, "/workspace/sample", "demo").is_err());
    }
    fs::write(
        &path,
        format!(
            "{header}{}\n",
            json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"demo"}})
        ),
    )?;
    require_empty(&p, "/workspace/sample", "demo")?;
    state.execute_batch("ALTER TABLE threads ADD COLUMN has_user_event INTEGER DEFAULT 1;")?;
    assert!(require_empty(&p, "/workspace/sample", "demo").is_err());
    state.execute_batch("UPDATE threads SET has_user_event=0;")?;
    state.execute_batch("UPDATE threads SET first_user_message='Used elsewhere';")?;
    assert!(require_empty(&p, "/workspace/sample", "demo").is_err());
    Ok(())
}

#[test]
fn check_live_activity_even_when_the_turn_page_is_empty() {
    let mut info = json!({"id":"demo","cwd":"/workspace/sample","turns":[]});
    for kind in ["idle", "notLoaded", "active", "systemError", "unknown"] {
        info["status"] = json!({"type":kind});
        assert_eq!(
            inactive_thread(&info, "demo", "/workspace/sample"),
            matches!(kind, "idle" | "notLoaded")
        );
    }
    info["status"] = json!({"type":"active","activeFlags":["waitingOnApproval"]});
    assert!(!inactive_thread(&info, "demo", "/workspace/sample"));
    info["status"] = json!({"type":"idle","activeFlags":{"unexpected":true}});
    assert!(!inactive_thread(&info, "demo", "/workspace/sample"));
    info["status"] = json!({"type":"idle"});
    info["turns"] = json!({});
    assert!(!inactive_thread(&info, "demo", "/workspace/sample"));
    info["turns"] = json!([{"id":"turn"}]);
    assert!(!inactive_thread(&info, "demo", "/workspace/sample"));
}

#[test]
fn pending_or_unreadable_queue_never_reserves_a_send() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let p = json!({"id":"demo","home":dir.path(),"enabled":true});
    for response in [
        json!({"data":[{"id":"other"}]}),
        json!({"data":[], "nextCursor":"more"}),
        json!({}),
    ] {
        let script = format!(
            r#"read -r init
echo '{{"id":1,"result":{{}}}}'
read -r initialized
read -r check
echo '{{"id":2,"result":{response}}}'"#
        );
        let bin = stub(dir.path(), &script)?;
        let reserved = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = reserved.clone();
        let err = Helper::new(&p, dir.path().to_str().unwrap(), &bin)?
            .queue(
                THREAD,
                "demo",
                vec![json!({"type":"text","text":PROMPT})],
                Box::new(move || {
                    flag.store(true, std::sync::atomic::Ordering::SeqCst);
                    Ok(())
                }),
            )
            .unwrap_err();
        assert!(err.to_string().contains("empty queue"));
        assert!(!reserved.load(std::sync::atomic::Ordering::SeqCst));
    }
    Ok(())
}

#[test]
fn missing_configured_socket_blocks_setup_even_with_a_saved_project() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let project = dir.path().join("demo");
    fs::create_dir(&project)?;
    fs::write(
        dir.path().join(".codex-global-state.json"),
        json!({"electron-saved-workspace-roots":[project]}).to_string(),
    )?;
    let p = json!({"id":"demo","home":dir.path(),"profile":dir.path().join("demo"),"enabled":true,"socket":dir.path().join("missing.sock")});
    let failure = check_setup(
        std::slice::from_ref(&p),
        &p,
        project.to_str().unwrap(),
        false,
    )
    .unwrap_err();
    assert!(failure.to_string().contains("configured Codex socket"));
    Ok(())
}

#[test]
fn only_a_missing_rollout_for_the_requested_thread_allows_draft_recovery() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = json!({"home":dir.path(),"enabled":true,"id":"demo"});
    for (id, missing) in [(THREAD, true), ("another-thread", false)] {
        let reply = json!({"id":2,"error":{"code":-32603,"message":format!("failed to read thread: invalid thread-store request: no rollout found for thread id {id}")}});
        let bin = stub(
            dir.path(),
            &format!(
                r#"read -r init
echo '{{"id":1,"result":{{}}}}'
read -r initialized
read -r check
echo '{reply}'"#
            ),
        )?;
        let err = Helper::new(&profile, dir.path().to_str().unwrap(), &bin)?
            .queue(
                THREAD,
                "demo",
                vec![json!({"type":"text","text":PROMPT})],
                Box::new(|| panic!("must not send")),
            )
            .unwrap_err();
        assert_eq!(err.is::<MissingTodoThread>(), missing);
        assert!(!err.to_string().contains(id));
    }
    Ok(())
}

#[test]
fn title_uses_selected_cli_retries_and_respects_renames() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().canonicalize()?;
    let cwd = root.to_str().unwrap();
    let bin = stub(
        &root,
        r#"
if [ "$1" = exec ]; then
    case "$*" in *--ephemeral*--sandbox*read-only*--model*low*) ;; *) exit 12;; esac
    cat > "$CODEX_HOME/input"
    while [ "$1" != --model ]; do shift; done
    echo "$2" >> "$CODEX_HOME/attempts"
    [ "$2" = old-mini ] || exit 1
    [ ! -f "$CODEX_HOME/fail" ] || exit 1
    while [ "$1" != --output-last-message ]; do shift; done
    echo '{"title":"Fix theme reset"}' > "$2"
    exit 0
fi
while IFS= read -r msg; do
    case "$msg" in
      *'"method":"initialize"'*) echo '{"id":1,"result":{}}';;
      *'"method":"initialized"'*) ;;
      *'"method":"model/list"'*) echo '{"id":2,"result":{"data":[{"model":"new-mini","hidden":false,"supportedReasoningEfforts":[{"reasoningEffort":"low"}]},{"model":"old-mini","hidden":false,"supportedReasoningEfforts":[{"reasoningEffort":"low"}]}]}}';;
      *'"method":"thread/read"'*) cat "$CODEX_HOME/read";;
      *'"method":"thread/name/set"'*) echo "$msg" >> "$CODEX_HOME/names"; echo '{"id":3,"result":{}}';;
      *) exit 12;;
    esac
done
"#,
    )?;
    let run = |name: &str| {
        fs::write(
            root.join("read"),
            format!(
                "{}\n",
                json!({"id":2,"result":{"thread":{"name":name,"id":THREAD,"cwd":cwd}}})
            ),
        )?;
        titles::improve(&bin, cwd, THREAD, "Initial", PROMPT, || {
            Ok(json!({"home":cwd,"enabled":true}))
        })
    };
    fs::write(root.join("fail"), "")?;
    assert!(run("Initial").is_err());
    assert!(!root.join("names").exists());
    fs::remove_file(root.join("fail"))?;
    assert!(run("User rename").is_err());
    assert!(!root.join("names").exists());
    run("Initial")?;
    assert_eq!(
        fs::read_to_string(root.join("attempts"))?,
        "new-mini\nold-mini\n".repeat(3)
    );
    let request: Value = serde_json::from_slice(&fs::read(root.join("names"))?)?;
    assert_eq!(
        request["params"],
        json!({"threadId":THREAD,"name":"Fix theme reset"})
    );
    assert!(fs::read_to_string(root.join("input"))?.contains("雪"));
    Ok(())
}
