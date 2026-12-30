use super::*;
use std::io::Write;
use tempfile::TempDir;

const FIRST: &str = r#"{"session":"s1","at":"2026-01-02T03:04:05Z","cwd":"/workspace/demo-project","role":"assistant","text":"Checking tests","state":"busy"}"#;

fn setup() -> (TempDir, Value) {
    let dir = tempfile::tempdir().unwrap();
    let config: Value =
        serde_json::from_str(include_str!("../../../../test/harnesses/mapping.json")).unwrap();
    let profile = json!({"config":config,"home":dir.path().canonicalize().unwrap()});
    (dir, profile)
}

#[test]
fn harnesses_validate_jsonl_paths_in_the_selected_environment() {
    let (_dir, mut profile) = setup();
    profile["harness"] = json!("jsonl");
    profile["distro"] = json!("Demo");
    profile["home"] = json!("/home/demo/logs");
    super::super::validate_files(&profile).unwrap();
    for invalid in ["logs", "/home/demo/../other", r"C:\logs", r"\\server\logs"] {
        profile["home"] = json!(invalid);
        assert!(super::super::validate_files(&profile).is_err());
    }

    profile["distro"] = Value::Null;
    profile["home"] = json!("/home/demo/logs");
    assert_eq!(super::super::validate_files(&profile).is_ok(), cfg!(unix));
    profile["home"] = json!(r"C:\logs");
    assert_eq!(
        super::super::validate_files(&profile).is_ok(),
        cfg!(windows)
    );
}

#[test]
fn harnesses_restart_after_partial_append_rotation_and_truncation() {
    let (dir, profile) = setup();
    let path = dir.path().join("demo.jsonl");
    let second = FIRST
        .replace("05Z", "06Z")
        .replace("Checking tests", "Waiting")
        .replace("busy", "unmapped");
    fs::write(&path, format!("{FIRST}\n{second}")).unwrap();
    let first = scan(&profile, None, &Value::Null).unwrap();
    assert_eq!(first.sessions[0].status, Status::Running);
    assert_eq!(first.sessions[0].metadata["state"], "busy");
    assert_eq!(first.changes["demo.jsonl"]["offset"], FIRST.len() + 1);
    let cursor = serde_json::from_str(&first.changes.to_string()).unwrap();
    assert!(scan(&profile, None, &cursor).unwrap().sessions.is_empty());
    OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(b"\n")
        .unwrap();
    let next = scan(&profile, None, &cursor).unwrap();
    assert_eq!(next.sessions.len(), 1);
    let s = &next.sessions[0];
    assert_eq!(
        (s.id.as_str(), s.cwd.as_deref()),
        ("s1", Some("/workspace/demo-project"))
    );
    assert_eq!(s.title, "Checking tests");
    assert_eq!(s.status, Status::Unknown);
    assert_eq!(s.messages.len(), 2);
    assert_eq!(s.messages[1].text, "Waiting");
    assert_eq!(s.messages[1].at.unwrap() - s.messages[0].at.unwrap(), 1000);
    let new = dir.path().join("replacement");
    fs::write(&new, format!("{second}\n{FIRST}\n{FIRST}\n")).unwrap();
    fs::rename(new, &path).unwrap();
    let rotated = scan(&profile, None, &next.changes).unwrap();
    assert_eq!(rotated.sessions, next.sessions);
    fs::write(&path, format!("{FIRST}\n")).unwrap();
    assert_eq!(
        scan(&profile, None, &rotated.changes).unwrap().sessions,
        first.sessions
    );
}

#[test]
fn harnesses_custom_title_uses_a_bounded_first_message_or_id() {
    let (dir, mut profile) = setup();
    profile["config"]["title"] = json!("label");
    let mut row: Value = serde_json::from_str(FIRST).unwrap();
    row["label"] = json!("   ");
    for (text, expected) in [
        (
            "  Check\n   these\t tests  ".to_owned(),
            "Check these tests".to_owned(),
        ),
        ("é".repeat(90), "é".repeat(80)),
        ("  ".to_owned(), "s1".to_owned()),
    ] {
        row["text"] = json!(text);
        fs::write(dir.path().join("demo.jsonl"), format!("{row}\n")).unwrap();
        let page = scan(&profile, None, &Value::Null).unwrap();
        assert_eq!(page.sessions[0].title, expected);
        assert_eq!(page.sessions[0].messages[0].text, text);
    }
}

#[test]
fn harnesses_custom_mappings_are_literal_and_strict() {
    let (_dir, p) = setup();
    for (field, invalid) in [
        ("id", json!(1)),
        ("message", json!("role")),
        ("role", json!("")),
        ("time", json!("eval()")),
        ("running", json!("completed")),
        ("pattern", json!("../other.jsonl")),
        ("pattern", json!("**.jsonl")),
        ("pattern", json!("C:\\bad.jsonl")),
        ("version", json!(2)),
        ("root", json!("/outside")),
    ] {
        let mut bad = p.clone();
        bad["config"][field] = invalid;
        assert!(validate(&bad).is_err(), "{field}");
    }
}

#[test]
fn harnesses_custom_limits_and_corruption_are_not_empty_successes() {
    let (dir, p) = setup();
    let path = dir.path().join("demo.jsonl");
    fs::write(&path, "private fixture\n").unwrap();
    assert!(!scan(&p, None, &Value::Null)
        .unwrap_err()
        .to_string()
        .contains("private fixture"));
    fs::write(&path, vec![b'a'; MAX_LINE + 1]).unwrap();
    assert!(scan(&p, None, &Value::Null).is_err());
    File::create(path).unwrap().set_len(MAX_BYTES + 1).unwrap();
    assert!(scan(&p, None, &Value::Null).is_err());
}

#[test]
fn harnesses_custom_pagination_and_status_mapping() {
    let (dir, mut p) = setup();
    p["config"]["title"] = json!("label");
    p["config"]["pattern"] = json!("demo-*.jsonl");
    fs::write(dir.path().join("ignored.jsonl"), "bad\n").unwrap();
    let mut lines = String::new();
    for i in 0..51 {
        let mut v: Value = serde_json::from_str(FIRST).unwrap();
        v["session"] = json!(format!("s{i:02}"));
        v["label"] = json!("Demo");
        v["state"] = json!(["completed", "failed", "stale", "awaitingInput"][i % 4]);
        lines.push_str(&format!("{v}\n"));
    }
    fs::write(dir.path().join("demo-a.jsonl"), lines).unwrap();
    let first = scan(&p, None, &Value::Null).unwrap();
    assert_eq!(first.sessions.len(), 50);
    assert_eq!(first.sessions[0].title, "Demo");
    for (s, status) in first.sessions.iter().zip([
        Status::Completed,
        Status::Failed,
        Status::Stale,
        Status::AwaitingInput,
    ]) {
        assert_eq!(s.status, status);
    }
    let last = scan(&p, first.next.as_deref(), &first.changes).unwrap();
    assert!(last.next.is_none());
    assert_eq!(last.sessions.len(), 1);
    assert_eq!(last.sessions[0].id, "s50");
    assert!(scan(&p, None, &last.changes).unwrap().sessions.is_empty());

    // A late append for an already emitted ID between pages must not disappear.
    let mut late: Value = serde_json::from_str(FIRST).unwrap();
    late["session"] = json!("s00");
    late["at"] = json!("2026-01-02T03:04:04Z");
    late["text"] = json!("Earlier");
    fs::write(dir.path().join("demo-b.jsonl"), format!("{late}\n")).unwrap();
    let mixed = scan(&p, first.next.as_deref(), &first.changes).unwrap();
    let retry = scan(&p, None, &mixed.changes).unwrap();
    assert_eq!(retry.sessions[0].messages[0].text, "Earlier");
    assert_eq!(retry.sessions[0].status, Status::Completed);
}

#[cfg(unix)]
#[test]
fn harnesses_custom_rejects_symlink_escapes() {
    let (dir, p) = setup();
    let outside = tempfile::NamedTempFile::new().unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("escape.jsonl")).unwrap();
    assert!(scan(&p, None, &Value::Null).is_err());
}
