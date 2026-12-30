use super::{native::*, Page, Session, Status};
use anyhow::{ensure, Result};
use serde_json::Value;

pub(crate) fn scan(profile: &Value, page: Option<&str>, changes: &Value) -> Result<Page> {
    let home = root(profile)?;
    let mut tree = Tree::default();
    for project in tree.entries(&home.join("projects"))? {
        if !project.is_dir() {
            continue;
        }
        for path in tree.entries(&project)? {
            if path
                .file_name()
                .and_then(|v| v.to_str())
                .is_some_and(|s| s.contains(".orphaned-") || s.starts_with("agent-"))
            {
                continue;
            }
            tree.add(path)?;
        }
    }
    transcripts(&home, tree, page, changes, "claude-project-jsonl", consume)
}

fn consume(session: &mut Session, row: &Value) -> Result<()> {
    if row["isSidechain"] == true || row["isMeta"] == true {
        return Ok(());
    }
    if row["type"] == "custom-title" {
        if let Some(title) = row["customTitle"].as_str() {
            session.title = title.chars().take(256).collect()
        }
    }
    let Some(role @ ("user" | "assistant")) = row["type"].as_str() else {
        return Ok(());
    };
    if let Some(id) = row["sessionId"].as_str() {
        ensure!(id == session.id, "Claude transcript ID mismatch");
    }
    if let Some(version) = row["version"].as_str() {
        ensure!(
            version.starts_with("2."),
            "Unsupported Claude Code transcript version"
        );
        session.metadata["version"] = version.into();
    }
    if let Some(cwd) = row["cwd"].as_str() {
        session.cwd = Some(cwd.to_owned())
    }
    let message = &row["message"];
    session.status = match (role, message["stop_reason"].as_str()) {
        ("assistant", _) if row["isApiErrorMessage"] == true => Status::Failed,
        ("assistant", Some("end_turn")) => Status::Completed,
        _ => Status::Unknown,
    };
    push(session, role, content(&message["content"]), timestamp(row));
    Ok(())
}
