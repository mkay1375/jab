use super::*;
#[cfg(unix)]
use std::{os::unix::net::UnixListener, time::Duration};
#[cfg(unix)]
use tungstenite::{
    handshake::server::{Request, Response},
    Message,
};

#[test]
fn validate_links_and_profile_removal() {
    let previous = [json!({"id":"personal","name":"Personal","enabled":true})];
    let temp = tempfile::tempdir().unwrap();
    let mut list = json!([previous[0],{"name":"Other","enabled":true,"home":temp.path().join("home"),"profile":temp.path().join("profile")}]);
    let valid = validate_profiles(&previous, &list).unwrap();
    assert_eq!(valid.as_object().unwrap().len(), 2);
    assert!(validate_profiles(&previous, &json!([])).is_err());
    list[1]["socket"] = json!("relative");
    assert!(validate_profiles(&previous, &list).is_err());
    let id = "00000000-0000-0000-0000-000000000001";
    let url = desktop_chat_link(&previous[0], id);
    assert_eq!(url, format!("jab://personal/threads/{id}"));
    assert_eq!(
        target(&previous, url.as_str().unwrap()).unwrap().1,
        format!("codex://threads/{id}")
    );
    assert!(target(&previous, "jab://personal/threads/bad").is_err());
    assert!(target(&previous, "codex://new?path=%2Fworkspace").is_err());
    let path = temp.path().join("Example + Project");
    fs::create_dir(&path).unwrap();
    let link = desktop_project_link(&previous[0], path.to_str().unwrap());
    let link = link.as_str().unwrap();
    assert!(link.contains("Example%20%2B%20Project"));
    assert!(target(&previous, link).is_ok());
    assert!(target(&previous, &format!("{link}&path=x")).is_err());
}

#[test]
#[cfg(unix)]
fn explicit_socket_only_accepts_read_operations() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let path = dir.path().join("rpc.sock");
    let listener = UnixListener::bind(&path).unwrap();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        #[allow(clippy::result_large_err)]
        let mut ws = tungstenite::accept_hdr(stream, |req: &Request, r: Response| {
            assert_eq!(req.uri().path(), "/rpc");
            Ok(r)
        })
        .unwrap();
        for expected in ["initialize", "initialized", "thread/list"] {
            let msg: Value = serde_json::from_str(ws.read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(msg["method"], expected);
            if expected == "initialized" {
                continue;
            }
            let result = json!({"data":[]});
            ws.send(Message::text(
                json!({"id":msg["id"],"result":result}).to_string(),
            ))
            .unwrap();
        }
    });
    let mut client = rpc(&json!({"home":dir.path(),"enabled":true,"socket":path})).unwrap();
    assert!(client.call("thread/start", json!({})).is_err());
    assert_eq!(
        client.call("thread/list", json!({})).unwrap(),
        json!({"data":[]})
    );
    server.join().unwrap();
}

#[test]
fn terminal_uses_one_directory_argument() {
    let cwd = "/workspace/demo project + sample";
    let command = terminal_command(cwd);
    assert_eq!(command.get_program(), "/usr/bin/open");
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        ["-b", "com.apple.Terminal", cwd]
    );
}

#[test]
fn same_thread_targets_selected_profile() {
    let profiles = [
        json!({"id":"personal","enabled":true}),
        json!({"id":"business","enabled":true}),
    ];
    let id = "00000000-0000-0000-0000-000000000001";
    for profile in &profiles {
        let link = desktop_chat_link(profile, id);
        let (selected, url) = target(&profiles, link.as_str().unwrap()).unwrap();
        assert_eq!(selected, profile);
        assert_eq!(url, format!("codex://threads/{id}"));
    }
}

#[test]
fn saved_projects_survive_missing_socket() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("Demo 雪")).unwrap();
    fs::write(
        dir.path().join(".codex-global-state.json"),
        json!({"local-projects":{"a":{"name":"Demo","rootPaths":[dir.path().join("Demo 雪")]}}})
            .to_string(),
    )
    .unwrap();
    let profile = json!({"id":"personal","home":dir.path(),"enabled":true,"socket":dir.path().join("missing")});
    assert_eq!(projects(&profile).unwrap()[0]["name"], "Demo");
}

#[test]
fn preserves_linux_paths_without_native_access() {
    let row = json!({"name":"WSL","enabled":true,"distro":"Ubuntu","home":"/home/雪 Lab/.codex"});
    let saved = validate_profiles(&[], &json!([row])).unwrap();
    let profile = saved.as_object().unwrap().values().next().unwrap();
    assert_eq!(profile["home"], row["home"]);
    assert_eq!(profile["distro"], row["distro"]);
    assert!(home(profile).is_err());
    assert!(chat_link(profile, "abc").is_null());
    assert!(terminal(profile, "/").is_err());
    for bad in ["relative", r"C:\Projects"] {
        let mut invalid = row.clone();
        invalid["home"] = json!(bad);
        assert!(validate_profiles(&[], &json!([invalid])).is_err());
    }
}

#[test]
fn accepts_native_profile_with_unicode_and_spaces() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("雪 Example");
    fs::create_dir(&path).unwrap();
    let row = json!({"name":"Demo","home":path,"enabled":true});
    assert!(validate_profiles(&[], &json!([row])).is_ok());
    assert!(home(&row).is_ok());
}

#[cfg(not(target_os = "macos"))]
#[test]
fn missing_terminal_and_unverified_links_fail_closed() {
    assert!(terminal_program(|_| None).is_none());
    let profile = json!({"id":"personal","enabled":true});
    assert!(chat_link(&profile, "abc").is_null());
    assert!(open(&[profile], "codex://threads/abc").is_err());
}

#[cfg(windows)]
#[test]
fn accept_drive_paths_but_reject_foreign_sqlite_homes() {
    assert!(absolute(r"D:\Users\Démo Lab\.codex"));
    assert!(absolute("D:/Users/Démo Lab/.codex"));
    assert!(!absolute(r"\\wsl.localhost\Ubuntu\home\demo\.codex"));
    assert!(!absolute(r"\\?\UNC\wsl$\Ubuntu\home"));
    assert!(!absolute("/home/demo/.codex"));
    assert!(!absolute(r"D:relative"));
}

#[test]
fn live_projects_do_not_hide_saved_or_legacy_roots() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared");
    for name in ["shared", "old", "legacy"] {
        fs::create_dir(dir.path().join(name)).unwrap();
    }
    let remote = [json!({"name":"Live","roots":[{"path":shared}]})];
    let saved = json!({
        "project-order":["recent"],
        "local-projects":{
            "recent":{"name":"Saved","rootPaths":[shared]},
            "older":{"name":"Old","rootPaths":[dir.path().join("old")]}
        },
        "electron-saved-workspace-roots":[shared,dir.path().join("legacy"),"relative"]
    });
    let rows = projects::catalog(
        &json!({"id":"personal"}),
        &remote,
        &[(shared.to_string_lossy().into_owned(), Some("Local".into()))],
        &saved,
        &[],
    );
    let names: Vec<_> = rows
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["legacy", "Old", "Live"]);
}

#[test]
fn only_existing_saved_folders_receive_history_activity() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let profile = json!({"id":"personal","home":home,"enabled":true});
    let config = home.join("config.toml");
    for name in ["configured.folder", "history", "shared"] {
        fs::create_dir(home.join(name)).unwrap();
    }
    fs::write(
        &config,
        format!(
            "[projects.{}]\n[projects.{}]\n[projects.{}]\n",
            json!(home.join("configured.folder")),
            json!(home.join("shared")),
            json!(home.join("deleted"))
        ),
    )
    .unwrap();
    let db = rusqlite::Connection::open(home.join("state_5.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE threads(cwd TEXT, updated_at INTEGER, archived INTEGER)")
        .unwrap();
    for (name, time) in [
        ("history", 3),
        ("shared", 9),
        ("shared", 1),
        ("deleted", 11),
    ] {
        db.execute(
            "INSERT INTO threads VALUES (?, ?, 1)",
            rusqlite::params![home.join(name).to_str(), time],
        )
        .unwrap();
    }
    assert!(projects(&profile).unwrap().as_array().unwrap().is_empty());
    fs::write(
        home.join(".codex-global-state.json"),
        json!({"electron-saved-workspace-roots":[home.join("shared"),home.join("deleted"),config]})
            .to_string(),
    )
    .unwrap();
    let rows = projects(&profile).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["name"], "shared");
    assert_eq!(rows[0]["lastUsed"], 9);
}

#[test]
fn state_projects_include_all_existing_roots_without_a_socket_or_thread_history() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let profile = json!({"id":"personal","home":home,"enabled":true});
    for name in ["first", "second", "legacy"] {
        fs::create_dir(home.join(name)).unwrap();
    }
    let db = rusqlite::Connection::open(home.join("state_5.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE projects(id TEXT, name TEXT);
        CREATE TABLE project_roots(project_id TEXT, path TEXT);
        INSERT INTO projects VALUES ('a', 'Current');",
    )
    .unwrap();
    for name in ["first", "second", "deleted"] {
        db.execute(
            "INSERT INTO project_roots VALUES ('a', ?)",
            [home.join(name).to_str().unwrap()],
        )
        .unwrap();
    }
    fs::write(
        home.join(".codex-global-state.json"),
        json!({
            "local-projects":{"a":{"name":"Old","rootPaths":[home.join("first")]}},
            "electron-saved-workspace-roots":[home.join("legacy")]
        })
        .to_string(),
    )
    .unwrap();
    let rows = projects(&profile).unwrap();
    let names: Vec<_> = rows
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Current", "legacy", "Current"]);
    fs::write(home.join(".codex-global-state.json"), "{").unwrap();
    assert_eq!(projects(&profile).unwrap().as_array().unwrap().len(), 2);
}

#[cfg(windows)]
#[test]
fn windows_links_only_target_the_default_native_home() {
    let home = env::home_dir().unwrap().join(".codex");
    let id = "00000000-0000-4000-8000-000000000001";
    let project = tempfile::tempdir().unwrap();
    let folder = project.path().join("Demo 雪 + #1");
    fs::create_dir(&folder).unwrap();
    for key in ["personal", "local"] {
        let p = json!({"id":key,"enabled":true,"home":home});
        assert!(windows_links::eligible(&p));
        assert_eq!(
            public_profiles(std::slice::from_ref(&p))[0]["todoEligible"],
            true
        );
        let profiles = std::slice::from_ref(&p);
        let chat = desktop_chat_link(&p, id);
        let project = desktop_project_link(&p, folder.to_str().unwrap());
        for link in [&chat, &project] {
            let (selected, uri) = target(profiles, link.as_str().unwrap()).unwrap();
            assert!(windows_links::eligible(selected));
            assert!(uri.starts_with("codex://"));
        }
        let (_, uri) = target(profiles, project.as_str().unwrap()).unwrap();
        let parsed = url::Url::parse(&uri).unwrap();
        assert_eq!(
            parsed.query_pairs().next().unwrap().1,
            folder.to_str().unwrap()
        );
        assert!(target(profiles, &format!("{}?extra=1", chat.as_str().unwrap())).is_err());
        assert!(desktop_project_link(&p, r"\\server\share").is_null());
        for (field, value) in [
            ("enabled", json!(false)),
            ("custom", json!(true)),
            ("id", json!("business")),
            ("profile", json!(folder)),
            ("distro", json!("Ubuntu")),
            ("home", json!(folder)),
            ("home", Value::Null),
        ] {
            let mut other = p.clone();
            other[field] = value;
            assert!(!windows_links::eligible(&other));
            assert_eq!(
                public_profiles(std::slice::from_ref(&other))[0]["todoEligible"],
                false
            );
            assert!(handoff::prepare_wake(std::slice::from_ref(&other), &other).is_err());
            assert!(chat_link(&other, id).is_null());
            assert!(project_link(&other, folder.to_str().unwrap()).is_null());
            assert!(open(&[other], chat.as_str().unwrap()).is_err());
        }
    }
}

#[cfg(windows)]
#[test]
#[ignore = "requires Store Codex Desktop, creates a temporary offline chat without waking it"]
fn windows_bundled_todo() -> Result<()> {
    ensure!(
        windows_links::supports_links()?,
        "Missing packaged link handler"
    );
    let home = tempfile::tempdir()?;
    let project = tempfile::tempdir()?;
    let cwd = project.path().to_str().unwrap();
    let profile = json!({"id":"demo","home":home.path(),"enabled":true});
    skills(&profile, cwd, true)?;
    let id = handoff::create(
        &profile,
        cwd,
        "Synthetic Todo",
        "",
        "",
        std::sync::Arc::new(|_| Ok(())),
    )?;
    handoff::require_empty(&profile, cwd, &id)?;
    let input = vec![json!({"type":"text","text":"Synthetic prompt"})];
    handoff::queue(
        &profile,
        cwd,
        &id,
        &Uuid::new_v4().to_string(),
        input.clone(),
        Box::new(|| Ok(())),
    )?;
    let duplicate = handoff::queue(
        &profile,
        cwd,
        &id,
        &Uuid::new_v4().to_string(),
        input,
        Box::new(|| panic!("must not queue twice")),
    )
    .unwrap_err();
    assert!(duplicate.to_string().contains("empty queue"));
    Ok(())
}
