use super::*;
use std::fs;

fn profile(dir: &Path, mode: &str, replay: bool) -> Value {
    let node = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .map(|dir| dir.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .find(|path| path.is_absolute() && path.is_file())
        .expect("Run tests with Node 24")
        .canonicalize()
        .unwrap();
    let script = dir.join("fixture peer.mjs");
    fs::write(&script, include_str!("../../../../test/harnesses/acp.mjs")).unwrap();
    json!({"harness":"acp","config":{"version":1,"executable":node,"args":[script,mode,dir.join("requests")],"readOnlyLoad":replay}})
}

#[test]
fn harnesses_acp_config_rejects_unscoped_or_malformed_commands() {
    let dir = tempfile::tempdir().unwrap();
    let p = profile(dir.path(), "none", false);
    for (field, value) in [
        ("version", json!(2)),
        ("executable", json!("peer")),
        ("args", json!("--test")),
        ("args", json!(["a\nb"])),
        ("trusted", json!(true)),
        ("readOnlyLoad", json!(1)),
    ] {
        let mut bad = p.clone();
        bad["config"][field] = value;
        assert!(validate(&bad).is_err());
    }
    assert!(!dir.path().join("requests").exists());
}

#[test]
fn harnesses_acp_capabilities_and_overlapping_pages() {
    for (mode, allow, list, history) in [
        ("none", true, false, false),
        ("list", true, true, false),
        ("replay", false, true, false),
        ("replay", true, true, true),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let p = profile(dir.path(), mode, allow);
        let page = scan(&p, None, &Value::Null).unwrap();
        assert_eq!(
            page.capabilities,
            Capabilities {
                list,
                history,
                follow: list,
                ..Default::default()
            }
        );
        assert_eq!(page.sessions.len(), if list { 2 } else { 0 });
        for session in page.sessions {
            if history {
                assert_eq!(session.messages[0].role, "user");
                assert_eq!(session.messages[1].text, "Alpha ready");
            } else {
                assert!(session.messages.is_empty());
            }
        }
        let log = fs::read_to_string(dir.path().join("requests")).unwrap();
        let methods: Vec<_> = log
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap()["method"].clone())
            .collect();
        let mut expected = vec!["initialize"];
        if list {
            expected.extend(["session/list", "session/list"]);
        }
        if history {
            expected.extend(["session/load", "session/load"]);
        }
        assert_eq!(methods, expected);
    }
}

#[test]
fn harnesses_acp_disconnect_and_timeout() {
    for mode in ["disconnect", "timeout"] {
        let dir = tempfile::tempdir().unwrap();
        let p = profile(dir.path(), mode, false);
        let err = run(config(&p).unwrap(), Duration::from_secs(2)).unwrap_err();
        assert!(err.to_string().contains(if mode == "timeout" {
            "timed out"
        } else {
            "disconnected"
        }));
    }
}

#[test]
fn harnesses_acp_timeout_reaps_launcher_and_helper_holding_stdout() {
    use std::{net::TcpStream, time::Instant};

    let dir = tempfile::tempdir().unwrap();
    let p = profile(dir.path(), "launcher", false);
    // The helper inherits both pipes. Its loopback listener lets us verify
    // process exit without depending on when the OS recycles orphan PIDs.
    fs::write(
        dir.path().join("fixture peer.mjs"),
        r#"
        import { spawn } from 'node:child_process';
        import { writeFileSync } from 'node:fs';
        import { createServer } from 'node:net';
        const [script, mode, marker] = process.argv.slice(1);
        if (mode === 'launcher') {
          spawn(process.execPath, [script, 'helper', marker], { stdio: 'inherit' });
        } else {
          const server = createServer();
          server.listen(0, '127.0.0.1', () => writeFileSync(marker, String(server.address().port)));
        }
        setTimeout(() => process.exit(1), 10000);
    "#,
    )
    .unwrap();
    let start = Instant::now();
    let error = run(config(&p).unwrap(), Duration::from_secs(2)).unwrap_err();
    assert!(error.to_string().contains("timed out"), "{error}");
    assert!(start.elapsed() < Duration::from_secs(5));
    let port: u16 = fs::read_to_string(dir.path().join("requests"))
        .unwrap()
        .parse()
        .unwrap();
    let address = ([127, 0, 0, 1], port).into();
    assert!(TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_err());
}

#[test]
fn harnesses_acp_rejects_unsafe_and_malformed_replies() {
    let init = json!({"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"list":{}}}}});
    let listing =
        json!({"id":2,"result":{"sessions":[{"sessionId":"a","cwd":"/workspace/demo-project"}]}});
    let repeated = json!({"sessions":[],"nextCursor":"repeat"});
    for (replies, error) in [
        (
            vec![json!({"id":1,"result":{"protocolVersion":2,"agentCapabilities":{}}})],
            PROTOCOL,
        ),
        (
            vec![
                init.clone(),
                json!({"id":2,"result":repeated}),
                json!({"id":3,"result":repeated}),
            ],
            "pagination",
        ),
        (
            vec![
                init.clone(),
                listing.clone(),
                json!({"id":77,"method":"session/request_permission"}),
            ],
            "unsupported client action",
        ),
        (
            vec![
                init.clone(),
                listing.clone(),
                json!({"method":"session/update","params":{"sessionId":"other"}}),
            ],
            PROTOCOL,
        ),
        (
            vec![
                init.clone(),
                listing.clone(),
                json!({"id":3,"result":{"private":"x".repeat(300000)}}),
            ],
            LIMIT,
        ),
        (
            vec![init.clone(), listing.clone(), json!({"id":900,"result":{}})],
            PROTOCOL,
        ),
        (
            vec![
                init.clone(),
                json!({"id":2,"error":{"code":-32000,"message":"private"}}),
            ],
            "authentication",
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let p = profile(dir.path(), "replay", true);
        let script = dir.path().join("fixture peer.mjs");
        let body = r#"
          import { createInterface } from 'node:readline';
          for await (const _ of createInterface({input:process.stdin})) {
            if (!frames.length) process.exit(1);
            console.log(JSON.stringify({jsonrpc:'2.0',...frames.shift()}));
          }
        "#;
        fs::write(script, format!("const frames = {};{body}", json!(replies))).unwrap();
        let failure = scan(&p, None, &Value::Null).unwrap_err();
        let report = super::super::monitor::failure(&p, &failure);
        let health = &report["health"];
        if error == "authentication" {
            assert_eq!(health["installation"], "installed");
            assert_eq!(health["authentication"], "signedOut");
        } else {
            assert_eq!(health["authentication"], "unknown");
        }
        assert_eq!(health["history"], "unavailable");
        let reason = health["error"].as_str().unwrap();
        assert!(
            reason.contains(error) && !reason.contains("private"),
            "{reason}"
        );
    }
}

#[test]
fn harnesses_acp_text_chunk_boundaries() {
    let mut session = Session::default();
    let mut previous = None;
    for (id, text) in [("a", "One"), ("a", "."), ("b", "Two")] {
        append(&mut session,&json!({"sessionUpdate":"agent_message_chunk","messageId":id,"content":{"type":"text","text":text}}),&mut previous).unwrap();
    }
    assert_eq!(session.messages.len(), 2);
    assert_eq!(session.messages[0].text, "One.");
}
