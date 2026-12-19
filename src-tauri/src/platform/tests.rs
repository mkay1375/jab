use super::*;
#[cfg(unix)]
use std::{os::unix::net::UnixListener, time::Duration};
#[cfg(unix)]
use tungstenite::{
    handshake::server::{Request, Response},
    Message,
};

#[test]
#[cfg(target_os = "macos")]
fn validate_links_and_profile_removal() {
    let previous = [json!({"id":"personal","name":"Personal","enabled":true})];
    let mut list = json!([previous[0],{"name":"Other","enabled":true,"home":"/workspace/home","profile":"/workspace/profile"}]);
    let valid = validate_profiles(&previous, &list).unwrap();
    assert_eq!(valid.as_object().unwrap().len(), 2);
    assert!(validate_profiles(&previous, &json!([])).is_err());
    list[1]["socket"] = json!("relative");
    assert!(validate_profiles(&previous, &list).is_err());
    let id = "00000000-0000-0000-0000-000000000001";
    let url = chat_link(&previous[0], id);
    assert_eq!(url, format!("jab://personal/threads/{id}"));
    assert_eq!(
        target(&previous, url.as_str().unwrap()).unwrap().1,
        format!("codex://threads/{id}")
    );
    assert!(target(&previous, "jab://personal/threads/bad").is_err());
    assert!(target(&previous, "codex://new?path=%2Fworkspace").is_err());
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("Example + Project");
    fs::create_dir(&path).unwrap();
    let link = project_link(&previous[0], path.to_str().unwrap());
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
#[cfg(target_os = "macos")]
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
#[cfg(target_os = "macos")]
fn same_thread_targets_selected_profile() {
    let profiles = [
        json!({"id":"personal","enabled":true}),
        json!({"id":"business","enabled":true}),
    ];
    let id = "00000000-0000-0000-0000-000000000001";
    for profile in &profiles {
        let link = chat_link(profile, id);
        let (selected, url) = target(&profiles, link.as_str().unwrap()).unwrap();
        assert_eq!(selected, profile);
        assert_eq!(url, format!("codex://threads/{id}"));
    }
}

#[test]
fn saved_projects_survive_missing_socket() {
    let dir = tempfile::tempdir().unwrap();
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
