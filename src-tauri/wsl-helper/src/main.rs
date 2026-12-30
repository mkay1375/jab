//! One request per invocation. No listener, shell initialization, or host database access.
#[path = "../../src/discovery.rs"]
mod discovery;
#[path = "../../src/harnesses/mod.rs"]
mod harnesses;
mod platform;
#[path = "../../src/wsl/protocol.rs"]
mod protocol;

use anyhow::{ensure, Context, Result};
use protocol::*;
use serde_json::{json, Value};
use std::{io, path::PathBuf};

fn handle(request: Request) -> Result<Value> {
    if matches!(request.operation, Operation::Candidates) {
        return Ok(json!(harnesses::candidates()?));
    }
    let home = match request.home {
        Some(path) => PathBuf::from(path),
        None => std::env::home_dir().context("No WSL home.")?.join(".codex"),
    };
    ensure!(home.is_absolute(), "Use an absolute Linux path.");
    // Refuse a profile on a Windows drive, including through a Linux symlink.
    if matches!(
        &request.operation,
        Operation::Discover { .. }
            | Operation::Conversation { .. }
            | Operation::Projects
            | Operation::SelectRoot
            | Operation::Scan { .. }
            | Operation::Preview
            | Operation::IndexedHistory
    ) {
        let resolved = home
            .canonicalize()
            .context("Check the Linux Codex home and permissions.")?;
        let drive = resolved
            .strip_prefix("/mnt")
            .ok()
            .and_then(|p| p.iter().next())
            .and_then(|d| d.to_str());
        ensure!(
            !drive.is_some_and(|d| d.len() == 1 && d.as_bytes()[0].is_ascii_alphabetic()),
            "Keep WSL Codex state on a Linux filesystem."
        );
    }
    let p = json!({"id":request.profile,"home":home,"enabled":true});
    match request.operation {
        Operation::Candidates => unreachable!(),
        Operation::SelectRoot => {
            ensure!(home.is_dir(), "Choose a Linux directory.");
            Ok(json!(home.canonicalize()?))
        }
        Operation::Preview => Ok(json!(discovery::preview(&p)?)),
        Operation::IndexedHistory => Ok(json!(discovery::indexed_history(&p))),
        Operation::Scan {
            harness,
            config,
            page,
            changes,
        } => {
            let profile =
                json!({"id":request.profile,"home":home,"harness":harness,"config":config});
            Ok(json!(harnesses::files(
                &profile,
                page.as_deref(),
                &changes
            )?))
        }
        Operation::Discover { since } => Ok(Value::Array(discovery::discover(&p, since, &[])?.0)),
        Operation::Conversation { thread, cursor } => {
            discovery::conversation(&p, &thread, cursor.as_deref())
        }
        Operation::Projects => platform::projects(&p),
        Operation::Pull { task } => discovery::refresh_pull(&task),
        Operation::Directory { path } => {
            ensure!(
                path.starts_with('/') && std::fs::metadata(path)?.is_dir(),
                "Missing Linux project folder."
            );
            Ok(Value::Bool(true))
        }
    }
}

fn main() -> Result<()> {
    let mut output = io::stdout().lock();
    write(&mut output, &Hello { version: VERSION })?;
    let req: Request = read(io::stdin().lock())?;
    ensure!(req.version == VERSION, "Incompatible WSL protocol.");
    let id = req.id;
    let result =
        handle(req).map_err(
            |e| match e.downcast_ref::<io::Error>().map(io::Error::kind) {
                Some(io::ErrorKind::PermissionDenied) => Failure::PermissionDenied,
                Some(io::ErrorKind::TimedOut | io::ErrorKind::Interrupted) => Failure::Transient,
                _ => Failure::Unavailable(e.to_string()),
            },
        );
    write(
        output,
        &Response {
            version: VERSION,
            id,
            result,
        },
    )
}
