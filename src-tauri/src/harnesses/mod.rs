//! Version 1 of the read-only reader interface. Shared with the Linux helper.
//! page is a continuation within a scan. changes survives completed scans.
mod claude;
mod cursor;
mod jsonl;
mod native;
mod opencode;

use anyhow::{bail, ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    pub sessions: Vec<Session>,
    pub next: Option<String>,
    pub changes: Value,
    pub capabilities: Capabilities,
    pub warning: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Capabilities {
    pub list: bool,
    pub history: bool,
    pub follow: bool,
    pub live: bool,
    pub open: bool,
    pub send: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    pub id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub status: Status,
    pub attention: Option<String>,
    pub metadata: Value,
    pub messages: Vec<Message>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Status {
    #[default]
    Unknown,
    Stale,
    Running,
    AwaitingInput,
    Completed,
    Failed,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub role: String,
    pub text: String,
    pub at: Option<i64>,
}

pub(crate) fn kind(profile: &Value) -> &str {
    profile["harness"].as_str().unwrap_or("codex")
}

pub(crate) fn validate_files(profile: &Value) -> Result<()> {
    match kind(profile) {
        "claude" | "cursor" | "opencode" => {
            ensure!(profile["config"].is_null(), "Unexpected configuration.")
        }
        "jsonl" => jsonl::validate(profile)?,
        _ => bail!("Unsupported file reader."),
    }
    Ok(())
}

pub(crate) fn files(profile: &Value, page: Option<&str>, changes: &Value) -> Result<Page> {
    validate_files(profile)?;
    let root = std::path::Path::new(profile["home"].as_str().unwrap_or_default());
    ensure!(
        root.is_absolute() && root.is_dir() && root.canonicalize().is_ok_and(|p| p == root),
        "The selected folder has moved or is unavailable. Choose it again."
    );
    let scan = match kind(profile) {
        "claude" => claude::scan,
        "cursor" => cursor::scan,
        "opencode" => opencode::scan,
        "jsonl" => jsonl::scan,
        _ => bail!("Unsupported file reader."),
    };
    scan(profile, page, changes)
}

pub(crate) fn candidates() -> Result<Vec<Value>> {
    use serde_json::json;
    use std::{env, path::PathBuf};
    let home = env::home_dir().ok_or_else(|| anyhow::anyhow!("Could not find the user home."))?;
    let mut profiles = Vec::new();
    let data = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|v| v.is_absolute())
        .unwrap_or_else(|| home.join(".local/share"));
    for (tag, name, path) in [
        ("codex", "Codex", home.join(".codex")),
        (
            "codex",
            "ChatGPT Business",
            home.join(".chatgpt-business/codex"),
        ),
        ("claude", "Claude Code", home.join(".claude")),
        ("cursor", "Cursor Editor", home.join(".cursor")),
        ("cursor", "Cursor Terminal CLI", home.join(".cursor/chats")),
        ("opencode", "OpenCode", data.join("opencode")),
    ] {
        if path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            if let Ok(root) = path.canonicalize() {
                profiles.push(json!({"harness":tag,"name":name,"home":root}));
            }
        }
    }
    Ok(profiles)
}
