//! An opt-in distro is a separate trust boundary. Every scan starts a fresh
//! helper with private pipes and reconstructs its snapshot from Linux state.
mod protocol;
use crate::platform::executable;
use anyhow::{bail, ensure, Context, Result};
use protocol::*;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock, Mutex,
    },
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

pub fn valid_distro(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 256
        && name.trim() == name
        && !name.starts_with('-')
        && !name.contains(['/', '\\', '"', ';'])
        && !name.chars().any(char::is_control)
}

fn command() -> Result<Command> {
    ensure!(cfg!(windows), "WSL requires Windows.");
    let mut cmd = Command::new(
        executable("wsl").context("WSL unavailable. Check your Windows installation.")?,
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd.env_remove("WSLENV").env("WSL_UTF8", "1");
    Ok(cmd)
}

// Drain stdout while waiting, so large responses cannot fill a pipe and stall discovery.
fn run<T: Send + 'static>(
    mut cmd: Command,
    io: impl FnOnce(std::process::ChildStdout, std::process::ChildStdin) -> Result<T> + Send + 'static,
) -> Result<T> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let stdout = child.stdout.take().unwrap();
    let stdin = child.stdin.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(io(stdout, stdin));
    });
    let result = (|| {
        let result = rx
            .recv_timeout(Duration::from_secs(40))
            .context("WSL timed out or disconnected.")??;
        ensure!(
            child
                .wait_timeout(Duration::from_secs(3))?
                .is_some_and(|s| s.success()),
            "WSL exited unexpectedly."
        );
        Ok(result)
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn names(bytes: Vec<u8>) -> Result<Vec<String>> {
    let text = if bytes.contains(&0) || bytes.starts_with(&[255, 254]) {
        ensure!(bytes.len().is_multiple_of(2), "Malformed WSL list.");
        String::from_utf16(
            &bytes
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .collect::<Vec<_>>(),
        )?
    } else {
        String::from_utf8(bytes)?
    };
    Ok(text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|n| valid_distro(n))
        .map(str::to_owned)
        .collect())
}

pub fn distros() -> Result<Vec<String>> {
    let mut cmd = command()?;
    cmd.args(["--list", "--quiet"]);
    run(cmd, |stdout, _| {
        let mut bytes = vec![];
        stdout.take(65537).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= 65536, "WSL list too large.");
        names(bytes)
    })
}

fn exchange(mut source: impl Read, dest: impl Write, req: Request) -> Result<Value> {
    let hello: Hello = read(&mut source)
        .context("WSL helper unavailable. Check the distro and reinstall JAB if necessary.")?;
    ensure!(
        hello.version == VERSION,
        "Incompatible WSL helper. Reinstall the matching JAB build."
    );
    write(dest, &req)?;
    let reply: Response =
        read(source).context("WSL disconnected or returned an invalid response.")?;
    ensure!(
        reply.version == VERSION && reply.id == req.id,
        "Unexpected WSL response."
    );
    match reply.result {
        Ok(value) => Ok(value),
        Err(Failure::Unavailable(reason)) => bail!("{reason}"),
        Err(Failure::PermissionDenied) => bail!("WSL permission denied."),
        Err(Failure::Transient) => bail!("WSL interrupted. Retry shortly."),
    }
}

fn distro(p: &Value) -> Result<&str> {
    ensure!(p["enabled"] == true, "Enable this WSL profile in Settings.");
    p["distro"]
        .as_str()
        .filter(|d| valid_distro(d))
        .context("Select a WSL distro.")
}

fn request(p: &Value, operation: Operation) -> Result<Value> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let mut cmd = command()?;
    let helper = std::env::current_exe()?.with_file_name("jab-wsl");
    ensure!(helper.is_file(), "Missing WSL helper. Reinstall JAB.");
    let dir = helper.parent().context("Invalid WSL helper path.")?;
    cmd.args(["--distribution", distro(p)?, "--cd"])
        .arg(dir)
        .args(["--exec", "./jab-wsl"]);
    let req = Request {
        version: VERSION,
        id: NEXT.fetch_add(1, Ordering::Relaxed),
        profile: p["id"].as_str().context("Missing profile.")?.into(),
        home: p["home"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        operation,
    };
    run(cmd, move |src, dest| exchange(src, dest, req))
}

fn selection(p: &Value) -> Value {
    json!({"id":"selection","enabled":true,"distro":p["distro"]})
}
pub(crate) fn candidates(p: &Value) -> Result<Vec<Value>> {
    let found: Vec<Value> = serde_json::from_value(request(&selection(p), Operation::Candidates)?)?;
    ensure!(
        found.len() <= 16
            && found.iter().all(|v| matches!(
                crate::harnesses::kind(v),
                "codex" | "cursor" | "opencode" | "claude"
            )),
        "Invalid Linux profiles."
    );
    Ok(found)
}
pub(crate) fn root(p: &Value) -> Result<Value> {
    let mut row = selection(p);
    ensure!(
        p["home"]
            .as_str()
            .is_some_and(|s| s.starts_with('/') && s.len() <= 4096 && !s.contains('\0')),
        "Choose a Linux directory."
    );
    row["home"] = p["home"].clone();
    request(&row, Operation::SelectRoot)
}
pub(crate) fn preview(p: &Value) -> Result<Vec<Value>> {
    checked_rows(p, request(p, Operation::Preview)?)
}
pub(crate) fn indexed_history(p: &Value) -> Result<bool> {
    Ok(request(p, Operation::IndexedHistory)? == true)
}
pub(crate) fn scan(
    p: &Value,
    page: Option<&str>,
    changes: &Value,
) -> Result<crate::harnesses::Page> {
    let result = request(
        p,
        Operation::Scan {
            harness: crate::harnesses::kind(p).to_owned(),
            config: p["config"].clone(),
            page: page.map(str::to_owned),
            changes: changes.clone(),
        },
    )?;
    Ok(serde_json::from_value(result)?)
}

fn checked_rows(p: &Value, result: Value) -> Result<Vec<Value>> {
    let mut rows: Vec<Value> = serde_json::from_value(result)?;
    for row in &mut rows {
        ensure!(
            row["threadId"].as_str().is_some_and(|s| !s.is_empty()) && row["instanceId"] == p["id"],
            "Unexpected WSL session."
        );
        row.as_object_mut().unwrap().retain(|k, _| {
            matches!(
                k.as_str(),
                "instanceId"
                    | "threadId"
                    | "attachedParentId"
                    | "createdThreadIds"
                    | "title"
                    | "titlePending"
                    | "project"
                    | "projectFolder"
                    | "mainProjectFolder"
                    | "repo"
                    | "branch"
                    | "createdAt"
                    | "updatedAt"
                    | "codexStatus"
                    | "codexGenerated"
                    | "generatedOrigin"
                    | "turn"
                    | "userMessageCount"
                    | "pullSuggestions"
                    | "pull"
                    | "match"
                    | "linkSource"
            )
        });
    }
    Ok(rows)
}

#[derive(Default)]
struct Retry {
    failures: u32,
    after: Option<Instant>,
}
impl Retry {
    fn record(&mut self, now: Instant, failed: bool) {
        if failed {
            self.failures = (self.failures + 1).min(6);
            self.after = Some(now + Duration::from_secs(1 << self.failures));
        } else {
            *self = Self::default();
        }
    }
}

pub fn discover(p: &Value, since: i64) -> Result<Vec<Value>> {
    static RETRIES: LazyLock<Mutex<HashMap<String, Retry>>> = LazyLock::new(Default::default);
    let id = p["id"].as_str().context("Missing WSL profile.")?;
    ensure!(
        !RETRIES
            .lock()
            .unwrap()
            .get(id)
            .and_then(|r| r.after)
            .is_some_and(|t| t > Instant::now()),
        "WSL data is stale. Retrying automatically."
    );
    let result = request(p, Operation::Discover { since }).and_then(|v| checked_rows(p, v));
    RETRIES
        .lock()
        .unwrap()
        .entry(id.into())
        .or_default()
        .record(Instant::now(), result.is_err());
    result.map_err(|e| anyhow::anyhow!("WSL data is stale. {e} Retrying automatically."))
}
pub fn conversation(p: &Value, thread: &str, cursor: Option<&str>) -> Result<Value> {
    let result = request(
        p,
        Operation::Conversation {
            thread: thread.into(),
            cursor: cursor.map(str::to_owned),
        },
    )?;
    Ok(json!({"messages":result["messages"],"nextCursor":result["nextCursor"]}))
}
pub fn projects(p: &Value) -> Result<Value> {
    let value = request(p, Operation::Projects)?;
    let projects = value.as_array().context("Invalid Linux projects.")?;
    Ok(Value::Array(
        projects
            .iter()
            .map(
                |item| json!({"name":item["name"],"path":item["path"],"lastUsed":item["lastUsed"]}),
            )
            .collect(),
    ))
}
pub fn refresh_pull(p: &Value, row: &Value) -> Result<Value> {
    // Notes and other host-only board state must stay out of the distro.
    let task = json!({"pull":row["pull"],"repo":row["repo"],"branch":row["branch"],"match":row["match"],"createdAt":row["createdAt"]});
    let mut patch = request(p, Operation::Pull { task })?;
    patch
        .as_object_mut()
        .context("Invalid WSL PR data.")?
        .retain(|k, _| {
            matches!(
                k.as_str(),
                "githubError"
                    | "pull"
                    | "linkSource"
                    | "match"
                    | "pullState"
                    | "mergedAt"
                    | "pullTitle"
            )
        });
    Ok(patch)
}
fn terminal_args<'a>(name: &'a str, cwd: &'a str) -> Result<[&'a str; 4]> {
    // Windows Terminal treats semicolons as command separators even in arguments.
    ensure!(
        valid_distro(name)
            && cwd.starts_with('/')
            && !cwd.contains([';', '"'])
            && !cwd.chars().any(char::is_control),
        "Unsupported Windows Terminal path."
    );
    Ok(["--distribution", name, "--cd", cwd])
}
pub fn terminal(p: &Value, cwd: &str) -> Result<Value> {
    let args = terminal_args(distro(p)?, cwd)?;
    let wt = executable("wt").context("Windows Terminal unavailable.")?;
    ensure!(
        request(p, Operation::Directory { path: cwd.into() })? == true,
        "Missing WSL folder."
    );
    Command::new(wt)
        .arg(executable("wsl").context("Missing WSL.")?)
        .args(args)
        .spawn()?;
    Ok(json!({"requested":true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scan() -> Request {
        Request {
            version: VERSION,
            id: 7,
            profile: "test".into(),
            home: None,
            operation: Operation::Discover { since: 0 },
        }
    }

    #[test]
    fn handshake_precedes_requests_and_recovery_uses_new_snapshot() -> Result<()> {
        let mut input = vec![];
        let mut output = vec![];
        write(
            &mut input,
            &Hello {
                version: VERSION + 1,
            },
        )?;
        assert!(exchange(&input[..], &mut output, scan()).is_err());
        assert!(output.is_empty());

        input.clear();
        write(&mut input, &Hello { version: VERSION })?;
        let mut retry = Retry::default();
        let now = Instant::now();
        let disconnected = exchange(&input[..], &mut output, scan());
        assert!(disconnected.is_err());
        let req: Request = read(&output[..])?;
        assert_eq!(req.id, 7);
        retry.record(now, disconnected.is_err());
        assert!(retry.after.unwrap() > now);
        for _ in 0..8 {
            retry.record(now, true);
        }
        assert_eq!(retry.after, Some(now + Duration::from_secs(64)));

        let mut wrong = input.clone();
        write(
            &mut wrong,
            &Response {
                version: VERSION,
                id: 8,
                result: Ok(json!([])),
            },
        )?;
        assert!(exchange(&wrong[..], Vec::new(), scan()).is_err());
        write(
            &mut input,
            &Response {
                version: VERSION,
                id: 7,
                result: Ok(json!([])),
            },
        )?;
        let fresh = exchange(&input[..], Vec::new(), scan());
        retry.record(now, fresh.is_err());
        assert_eq!(fresh?, json!([]));
        assert!(retry.after.is_none());
        Ok(())
    }

    #[test]
    fn profiles_cannot_overwrite_another_profiles_session_or_manual_fields() -> Result<()> {
        let p = json!({"id":"linux"});
        assert!(checked_rows(&p, json!([{"threadId":"same","instanceId":"personal"}])).is_err());
        let rows = checked_rows(
            &p,
            json!([{"threadId":"same","instanceId":"linux","codexGenerated":true,"generatedOrigin":true,"createdThreadIds":["child"],"createdByTaskId":"host","id":"host","note":"oops"}]),
        )?;
        assert_eq!(
            rows[0],
            json!({"threadId":"same","instanceId":"linux","codexGenerated":true,"generatedOrigin":true,"createdThreadIds":["child"]})
        );
        Ok(())
    }

    #[test]
    fn unicode_distros_and_terminal_paths_are_bound_to_selection() -> Result<()> {
        let list = "Demo 1\r\nDémo\r\n";
        let bytes = list.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(names(bytes)?, ["Demo 1", "Démo"]);
        assert_eq!(names(list.as_bytes().to_vec())?, ["Demo 1", "Démo"]);
        for name in ["Demo 1", "Démo"] {
            assert_eq!(
                terminal_args(name, "/home/Δ/My App")?,
                ["--distribution", name, "--cd", "/home/Δ/My App"]
            );
        }
        assert!(terminal_args("--help", "/tmp").is_err());
        assert!(terminal_args("Demo", "/tmp;anything").is_err());
        assert!(terminal_args("Demo", "C:/tmp").is_err());
        Ok(())
    }
}
