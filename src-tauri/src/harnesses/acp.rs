//! Host-only. The registry checks native user approval of the executable,
//! arguments and replay policy before calling scan, including on reconnect.
use super::{Capabilities, Message, Page, Session};
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{ChildStdin, ChildStdout, Command, Stdio},
    sync::mpsc,
    time::Duration,
};

#[cfg(test)]
#[path = "acp/tests.rs"]
mod tests;

#[cfg(windows)]
#[path = "acp/job.rs"]
mod job;

#[derive(Debug)]
pub(super) struct AuthenticationRequired;

impl std::fmt::Display for AuthenticationRequired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ACP requires authentication. Sign in outside JAB.")
    }
}

impl std::error::Error for AuthenticationRequired {}

const INVALID: &str = "Check the ACP executable and literal arguments.";
const PROTOCOL: &str = "Invalid ACP v1 response.";
const DISCONNECTED: &str = "ACP disconnected before discovery finished.";
const LIMIT: &str = "ACP discovery exceeded the supported history size.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Config {
    version: u8,
    executable: String,
    args: Vec<String>,
    #[serde(default)]
    read_only_load: bool,
}

fn config(profile: &Value) -> Result<Config> {
    let c: Config =
        serde_json::from_value(profile["config"].clone()).map_err(|_| anyhow!(INVALID))?;
    let path = Path::new(&c.executable);
    ensure!(
        c.version == 1
            && profile["distro"].is_null()
            && path.is_absolute()
            && !path
                .components()
                .any(|c| c == std::path::Component::ParentDir)
            && c.executable.len() <= 4096
            && !c.executable.contains(char::is_control)
            && c.args.len() <= 64
            && c.args
                .iter()
                .all(|arg| arg.len() <= 4096 && !arg.contains(char::is_control))
            && c.args.iter().map(String::len).sum::<usize>() <= 16384,
        INVALID
    );
    #[cfg(windows)]
    ensure!(
        path.extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("exe")),
        "Choose an absolute .exe file."
    );
    Ok(c)
}

pub(crate) fn validate(profile: &Value) -> Result<()> {
    config(profile).map(drop)
}

pub(crate) fn scan(profile: &Value, page: Option<&str>, _changes: &Value) -> Result<Page> {
    ensure!(page.is_none(), "Restart ACP discovery.");
    run(config(profile)?, Duration::from_secs(5))
}

fn run(c: Config, timeout: Duration) -> Result<Page> {
    let mut command = Command::new(&c.executable);
    command
        .args(&c.args)
        .env_clear()
        .current_dir(Path::new(&c.executable).parent().context(INVALID)?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    {
        if let Some(system) = std::env::var_os("SystemRoot") {
            command.env("SystemRoot", system);
        }
    }
    #[cfg(windows)]
    let (mut child, job) = job::spawn(&mut command)?;
    #[cfg(unix)]
    let mut child = command
        .spawn()
        .map_err(|_| anyhow!("Cannot start the trusted ACP executable."))?;
    let peer = Peer {
        input: child.stdin.take().unwrap(),
        output: BufReader::new(child.stdout.take().unwrap()),
        id: 0,
        remaining: 4 * 1024 * 1024,
        frames: 0,
    };
    // Bound the entire exchange, including blocked writes and peers that drip bytes.
    let (tx, rx) = mpsc::sync_channel(1);
    let worker = std::thread::Builder::new().spawn(move || {
        let _ = tx.send(peer.discover(c.read_only_load));
    });
    let result = if worker.is_ok() {
        rx.recv_timeout(timeout)
            .unwrap_or_else(|_| Err(anyhow!("ACP discovery timed out or stopped.")))
    } else {
        Err(anyhow!("Cannot start the ACP reader."))
    };
    #[cfg(unix)]
    // SAFETY: the unreaped child leads a new private process group.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    drop(job);
    let _ = child.kill();
    #[cfg(windows)]
    let reaped = job::reap(&mut child);
    #[cfg(unix)]
    let _ = child.wait();

    if let Ok(worker) = worker {
        // Wait for the worker to release both pipes, even after timeout.
        let deadline = std::time::Instant::now() + Duration::from_secs(1);
        while !worker.is_finished() {
            ensure!(
                std::time::Instant::now() < deadline,
                "ACP reader did not stop."
            );
            #[cfg(windows)]
            job::cancel_io(&worker);
            std::thread::sleep(Duration::from_millis(5));
        }
        let _ = worker.join();
    }
    #[cfg(windows)]
    reaped?;
    result
}

struct Peer {
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    id: u64,
    remaining: usize,
    frames: usize,
}

impl Peer {
    fn receive(&mut self) -> Result<Value> {
        self.frames += 1;
        ensure!(self.frames <= 10000, LIMIT);
        let mut line = Vec::new();
        (&mut self.output)
            .take(256 * 1024 + 1)
            .read_until(b'\n', &mut line)
            .map_err(|_| anyhow!(DISCONNECTED))?;
        ensure!(!line.is_empty(), DISCONNECTED);
        ensure!(line.len() <= 256 * 1024 && line.ends_with(b"\n"), LIMIT);
        self.remaining = self.remaining.checked_sub(line.len()).context(LIMIT)?;
        let frame: Value = serde_json::from_slice(&line).map_err(|_| anyhow!(PROTOCOL))?;
        ensure!(frame["jsonrpc"] == "2.0", PROTOCOL);
        Ok(frame)
    }

    fn call(
        &mut self,
        method: &str,
        params: Value,
        mut replay: Option<&mut Session>,
    ) -> Result<Value> {
        self.id += 1;
        writeln!(
            self.input,
            "{}",
            json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params})
        )
        .map_err(|_| anyhow!(DISCONNECTED))?;
        let mut previous = None;
        loop {
            let mut frame = self.receive()?;
            if let Some(method) = frame.get("method") {
                // Refuse all incoming requests, including permission, file and terminal access.
                ensure!(
                    frame.get("id").is_none() && method != "session/request_permission",
                    "ACP requested an unsupported client action."
                );
                if method == "session/update" {
                    let session = replay.as_deref_mut().context(PROTOCOL)?;
                    let params = &frame["params"];
                    ensure!(params["sessionId"] == session.id, PROTOCOL);
                    append(session, &params["update"], &mut previous)?;
                }
                continue;
            }
            ensure!(frame["id"] == self.id, PROTOCOL);
            if let Some(error) = frame.get("error") {
                if error["code"] == -32000 {
                    bail!(AuthenticationRequired);
                }
                bail!("ACP refused a discovery request.");
            }
            ensure!(frame["result"].is_object(), PROTOCOL);
            return Ok(frame["result"].take());
        }
    }

    fn discover(mut self, read_only: bool) -> Result<Page> {
        let init = self.call(
            "initialize",
            json!({"protocolVersion":1,"clientCapabilities":{}}),
            None,
        )?;
        ensure!(
            init["protocolVersion"] == 1 && init["agentCapabilities"].is_object(),
            PROTOCOL
        );
        let caps = &init["agentCapabilities"];
        let list = caps["sessionCapabilities"]["list"].is_object();
        let history = read_only && caps["loadSession"] == true;
        let mut page = Page {
            capabilities: Capabilities {
                list,
                history,
                follow: list,
                ..Default::default()
            },
            ..Default::default()
        };
        if !list {
            page.warning = Some("This ACP peer cannot list existing sessions.".into());
            return Ok(page);
        }
        // ACP cursors are opaque and must not be persisted between connections.
        let mut cursors = HashSet::new();
        let mut seen = HashSet::new();
        let mut params = json!({});
        loop {
            let result = self.call("session/list", params, None)?;
            let rows = result["sessions"].as_array().context(PROTOCOL)?;
            ensure!(rows.len() <= 500, LIMIT);
            for row in rows {
                let id = row["sessionId"].as_str().context(PROTOCOL)?;
                ensure!(
                    !id.trim().is_empty() && id.len() <= 1024 && !id.contains(char::is_control),
                    PROTOCOL
                );
                if !seen.insert(id.to_owned()) {
                    continue;
                }
                ensure!(seen.len() <= 50, LIMIT);
                let cwd = row["cwd"]
                    .as_str()
                    .filter(|s| {
                        s.len() <= 4096
                            && !s.contains(char::is_control)
                            && (s.starts_with('/') || Path::new(s).is_absolute())
                    })
                    .context(PROTOCOL)?;
                let updated_at = row["updatedAt"]
                    .as_str()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.timestamp_millis());
                let title = row["title"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty() && s.len() <= 4096)
                    .unwrap_or(id);
                page.sessions.push(Session {
                    id: id.into(),
                    title: title.into(),
                    cwd: Some(cwd.into()),
                    updated_at,
                    metadata: json!({"format":"acp","version":1,"history":history}),
                    ..Default::default()
                });
            }
            if result["nextCursor"].is_null() {
                break;
            }
            let cursor = result["nextCursor"].as_str().context(PROTOCOL)?;
            ensure!(
                cursor.len() <= 4096 && cursors.len() < 15 && cursors.insert(cursor.to_owned()),
                "Invalid or excessive ACP pagination."
            );
            params = json!({"cursor":cursor});
        }
        if history {
            for s in &mut page.sessions {
                self.call(
                    "session/load",
                    json!({"sessionId":s.id,"cwd":s.cwd,"mcpServers":[]}),
                    Some(s),
                )?;
            }
        } else {
            page.warning = Some(
                "Metadata only. History needs load support and a confirmed read-only replay."
                    .into(),
            );
        }
        Ok(page)
    }
}

fn append(session: &mut Session, update: &Value, previous: &mut Option<String>) -> Result<()> {
    let role = match update["sessionUpdate"].as_str().context(PROTOCOL)? {
        "user_message_chunk" => "user",
        "agent_message_chunk" => "assistant",
        _ => return Ok(()),
    };
    let content = &update["content"];
    if content["type"] != "text" {
        return Ok(());
    }
    let text = content["text"].as_str().context(PROTOCOL)?;
    let id = update["messageId"].as_str();
    if let Some(last) = session
        .messages
        .last_mut()
        .filter(|m| m.role == role && previous.as_deref() == id)
    {
        last.text.push_str(text);
    } else {
        session.messages.push(Message {
            role: role.into(),
            text: text.into(),
            at: None,
        });
    }
    *previous = id.map(String::from);
    Ok(())
}
