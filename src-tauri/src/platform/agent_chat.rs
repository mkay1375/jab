//! The renderer gets an opaque board reference. Resolve the saved session and
//! profile again on click, never an executable, folder or native URL from IPC.
use super::executable;
use crate::{
    board::{enabled_profile, Board},
    harnesses::kind,
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::process::Stdio;
use std::{path::PathBuf, process::Command};
use uuid::Uuid;
use wait_timeout::ChildExt;

const PREFIX: &str = "jab-agent:";

pub fn supported(p: &Value) -> bool {
    p["enabled"] == true
        && p["distro"].is_null()
        && matches!(kind(p), "claude" | "opencode" | "cursor")
}

fn uuid(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|v| v.hyphenated().to_string().eq_ignore_ascii_case(id))
}

fn eligible(p: &Value, row: &Value) -> bool {
    if !supported(p)
        || p["id"] != row["instanceId"]
        || kind(p) != kind(row)
        || row["environmentId"] != "local"
        || row["sourceStatus"] == "stale"
        || row["sourceMetadata"]["metadataOnly"] == true
    {
        return false;
    }
    let Some(id) = row["nativeId"].as_str() else {
        return false;
    };
    match kind(p) {
        "opencode" => id.strip_prefix("ses_").is_some_and(|s| {
            !s.is_empty()
                && id.len() <= 256
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        }),
        "claude" | "cursor" => uuid(id),
        _ => false,
    }
}

pub fn link(board: &Board, p: &Value, row: &Value) -> Value {
    match row["id"].as_str() {
        Some(id)
            if eligible(p, row)
                && uuid(id)
                && !board
                    .unavailable_profiles
                    .contains(crate::board::text(&p["id"])) =>
        {
            json!(format!("{PREFIX}{id}"))
        }
        _ => Value::Null,
    }
}

// Both the clipboard and the launcher use the same validated native URL.
// Claude resumes via CLI and has no corresponding URL.
pub fn desktop_link(row: &Value) -> Option<(&'static str, String)> {
    let session = row["nativeId"].as_str()?;
    match kind(row) {
        "cursor" => Some((
            "Cursor",
            format!("cursor://anysphere.cursor-deeplink/agent?id={session}"),
        )),
        "opencode" => Some(("OpenCode", format!("opencode://session/{session}"))),
        _ => None,
    }
}

pub enum Launch {
    Claude { home: PathBuf, session: String },
    Desktop { app: &'static str, url: String },
}

pub fn resolve(board: &Board, url: &str) -> Result<Option<Launch>> {
    let Some(id) = url.strip_prefix(PREFIX) else {
        return Ok(None);
    };
    ensure!(uuid(id), "Invalid chat link.");
    let row = board.store.row(id)?.context("Chat unavailable.")?;
    let p = enabled_profile(&board.profiles, &row["instanceId"])?;
    ensure!(
        link(board, p, &row) == url,
        "Chat unavailable for this profile."
    );
    if let Some((app, url)) = desktop_link(&row) {
        return Ok(Some(Launch::Desktop { app, url }));
    }
    ensure!(kind(p) == "claude", "Unsupported agent.");
    Ok(Some(Launch::Claude {
        home: PathBuf::from(p["home"].as_str().context("Missing Claude profile.")?),
        session: row["nativeId"]
            .as_str()
            .context("Missing session ID.")?
            .into(),
    }))
}

impl Launch {
    fn command(&self) -> Result<Command> {
        match self {
            Self::Claude { home, session } => {
                ensure!(
                    home.is_absolute() && home.is_dir(),
                    "Claude profile unavailable."
                );
                let mut cmd = Command::new(
                    executable("claude").context("Install Claude Code to open this chat.")?,
                );
                cmd.env("CLAUDE_CONFIG_DIR", home)
                    .args(["--desktop", "--resume", session]);
                Ok(cmd)
            }
            Self::Desktop { url, .. } => {
                #[cfg(target_os = "macos")]
                let mut cmd = Command::new("/usr/bin/open");
                #[cfg(target_os = "macos")]
                cmd.args(["-a", self.name()]);
                #[cfg(target_os = "linux")]
                let mut cmd = Command::new(
                    executable("xdg-open").context("Install xdg-utils to open chats.")?,
                );
                #[cfg(windows)]
                let mut cmd = Command::new(
                    executable("rundll32").context("Windows link handler unavailable.")?,
                );
                #[cfg(windows)]
                cmd.arg("url.dll,FileProtocolHandler");
                cmd.arg(url);
                Ok(cmd)
            }
        }
    }

    fn name(&self) -> &str {
        match self {
            Self::Claude { .. } => "Claude Desktop",
            Self::Desktop { app, .. } => app,
        }
    }

    pub fn open(self) -> Result<Value> {
        let name = self.name();
        let mut child = self
            .command()?
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("Could not launch {name}."))?;
        let Some(status) = child.wait_timeout(std::time::Duration::from_secs(30))? else {
            let _ = child.kill();
            let _ = child.wait();
            bail!("Timed out opening {name}.");
        };
        ensure!(status.success(), "Could not open this chat. Check that {name} is installed and the session is available.");
        Ok(json!({"requested":true}))
    }
}
