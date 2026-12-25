//! Only an explicit Todo send may create a thread. Keep this transport separate
//! from the read-only discovery socket and don't accept arbitrary RPCs or URLs.
use super::*;
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::{fs::MetadataExt, process::CommandExt},
    process::{ChildStdin, ChildStdout, Stdio},
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

// A helper owns a read guard until its child is reaped. Normal quit waits
// for the bounded operation to finish and prevents the next helper starting.
static STOPPING: std::sync::RwLock<bool> = std::sync::RwLock::new(false);

#[cfg(target_os = "macos")]
pub fn shutdown() {
    *STOPPING.write().unwrap_or_else(|e| e.into_inner()) = true;
}

pub(crate) fn default_profile() -> Option<PathBuf> {
    Some(env::home_dir()?.join("Library/Application Support/Codex"))
}

fn identity(path: &Path) -> Option<(u64, u64)> {
    let m = fs::metadata(path).ok()?;
    m.is_dir().then(|| (m.dev(), m.ino()))
}

pub(crate) fn desktop_identity(p: &Value, default: Option<&Path>) -> Option<(u64, u64)> {
    match p["profile"].as_str() {
        Some(path) => identity(Path::new(path)),
        None if matches!(p["id"].as_str(), Some("personal" | "local")) => identity(default?),
        None => None,
    }
}

fn check_profile(profiles: &[Value], profile: &Value) -> Result<()> {
    let default = default_profile().context("Missing user home.")?;
    check_profile_at(profiles, profile, &default)
}

fn check_profile_at(profiles: &[Value], profile: &Value, default: &Path) -> Result<()> {
    ensure!(
        profiles.contains(profile) && base(profile).is_some(),
        "Choose an enabled local Codex instance with a desktop profile."
    );
    let selected = identity(Path::new(
        home(profile).context("Check the selected Codex home.")?,
    ))
    .context("Cannot verify the selected Codex home.")?;
    let desktop = desktop_identity(profile, Some(default));
    if let Some(path) = profile["profile"].as_str() {
        directory(path).context("Check the selected desktop profile.")?;
    }
    desktop.context("Open the selected desktop profile once, then save the Todo again.")?;
    // Compare directory identities so case variants and symlinks can't route
    // different instances to the same queue or desktop user data directory.
    for other in profiles {
        if other["id"] == profile["id"] || !other["distro"].is_null() {
            continue;
        }
        ensure!(
            other["home"].as_str().map(Path::new).and_then(identity) != Some(selected)
                && (desktop.is_none() || desktop_identity(other, Some(default)) != desktop),
            "Multiple Codex instances share a home or desktop profile. Choose separate directories."
        );
    }
    Ok(())
}

fn check_project(profile: &Value, cwd: &str, browsed: bool) -> Result<()> {
    directory(cwd).context("Check the selected project folder.")?;
    if browsed {
        return Ok(());
    }
    ensure!(
        projects(profile)
            .context("Cannot load this instance's Codex projects.")?
            .as_array()
            .is_some_and(|rows| rows.iter().any(|row| row["path"] == cwd)),
        "Select a project saved in this Codex instance."
    );
    Ok(())
}

fn empty_page(page: &Value) -> bool {
    page["data"].as_array().is_some_and(Vec::is_empty) && page["nextCursor"].is_null()
}

fn same_project(cwd: &str, reported: &Value) -> bool {
    let Some(path) = reported.as_str().filter(|path| absolute(path)) else {
        return false;
    };
    path == cwd || identity(Path::new(cwd)).is_some_and(|id| identity(Path::new(path)) == Some(id))
}

fn inactive_thread(info: &Value, id: &str, cwd: &str) -> bool {
    let omitted_or_empty =
        |field: Option<&Value>| field.is_none_or(|v| v.as_array().is_some_and(Vec::is_empty));
    info["id"] == id
        && same_project(cwd, &info["cwd"])
        && matches!(info["status"]["type"].as_str(), Some("idle" | "notLoaded"))
        && omitted_or_empty(info["status"].get("activeFlags"))
        && omitted_or_empty(info.get("turns"))
}

// A previous attempt may have left an empty thread in Desktop. The user
// could have started a different task in it since the last board refresh.
// Read it immediately before reservation, without resuming it in a helper.
pub fn require_empty(profile: &Value, cwd: &str, thread: &str) -> Result<()> {
    let rows = crate::discovery::exact_threads(profile, &[thread])
        .context("Could not check the unfinished chat in Codex.")?;
    let task = rows
        .first()
        .context("Could not find the unfinished chat in Codex.")?;
    ensure!(
        same_project(cwd, &task["projectFolder"])
            && task["unverifiedEmpty"] == false
            && !crate::discovery::started(task)
            && (task["hasFirstUserMessage"] == false || task["userMessageCount"] == 0),
        "Could not verify an empty chat in this project. Check Codex before continuing."
    );
    if profile["socket"].is_string() {
        let mut client =
            rpc(profile).context("Could not connect to the configured Codex socket.")?;
        let turns = client
            .call(
                "thread/turns/list",
                json!({"threadId":thread,"limit":1,"itemsView":"full"}),
            )
            .context("Could not verify the chat history through the configured Codex socket.")?;
        // A live turn can be active before it appears in the paged history.
        let response = client
            .call(
                "thread/read",
                json!({"threadId":thread,"includeTurns":false}),
            )
            .context(
                "Could not verify the live chat status through the configured Codex socket.",
            )?;
        ensure!(
            empty_page(&turns) && inactive_thread(&response["thread"], thread, cwd),
            "This chat may already be in use. Check Codex before continuing."
        );
    }
    Ok(())
}

fn check_setup(profiles: &[Value], profile: &Value, cwd: &str, browsed: bool) -> Result<()> {
    check_profile(profiles, profile)?;
    check_project(profile, cwd, browsed)?;
    // A cached project may be available even when the configured read
    // socket is down. Check this dependency before creating a persistent chat.
    if profile["socket"].is_string() {
        rpc(profile).context("Check the configured Codex socket before starting this Todo.")?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn prepare(profiles: &[Value], profile: &Value, cwd: &str, browsed: bool) -> Result<()> {
    check_setup(profiles, profile, cwd, browsed)?;
    verified_target(profile)?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn prepare_wake(profiles: &[Value], profile: &Value) -> Result<()> {
    check_profile(profiles, profile)?;
    verified_target(profile)?;
    Ok(())
}

const CLI: &str = "Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";

// Launch Services resolves by bundle ID, which isn't proof of authorship.
// Check both code objects before using them. A decimal target verifies the
// actual running process, including when another copy is already open.
#[cfg(target_os = "macos")]
fn verify_signature(target: &Path, identifier: &str) -> Result<()> {
    let requirement = format!(
        r#"-R=identifier "{identifier}" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2""#
    );
    desktop::run(
        Command::new("/usr/bin/codesign")
            .env_clear()
            .args(["--verify", "--strict", "--all-architectures"])
            .arg(requirement)
            .arg(target),
    )
    .context("Cannot verify the OpenAI signature. Reinstall ChatGPT Desktop.")
}

fn installation_paths(candidate: &Path) -> Result<(PathBuf, PathBuf)> {
    ensure!(
        candidate.is_absolute() && candidate.is_dir(),
        "Invalid ChatGPT application path."
    );
    let app = candidate.canonicalize()?;
    let binary = app.join(CLI);
    ensure!(
        binary.is_file() && binary.canonicalize()? == binary,
        "Update ChatGPT Desktop to a version with the bundled Codex CLI."
    );
    Ok((app, binary))
}

#[cfg(target_os = "macos")]
fn verified_installation(candidate: &Path) -> Result<(PathBuf, PathBuf)> {
    let (app, binary) = installation_paths(candidate)?;
    verify_signature(&app, desktop::BUNDLE)?;
    verify_signature(&binary, "codex")?;
    Ok((app, binary))
}

#[cfg(target_os = "macos")]
pub(crate) fn verified_cli() -> Result<PathBuf> {
    let (_, cli) = verified_installation(&desktop::bundle()?)?;
    Ok(cli)
}

#[cfg(target_os = "macos")]
fn verified_target(profile: &Value) -> Result<i32> {
    let (app, _) = verified_installation(&desktop::bundle()?)?;
    let pid = desktop::ensure_running(profile, Some(&app))?;
    verify_signature(Path::new(&pid.to_string()), desktop::BUNDLE)?;
    Ok(pid)
}

fn thread_id(id: &str) -> Result<&str> {
    ensure!(
        Uuid::parse_str(id).is_ok_and(|parsed| !parsed.is_nil() && parsed.to_string() == id),
        "Invalid Codex thread ID."
    );
    Ok(id)
}

pub type Created = Arc<dyn Fn(&str) -> Result<()> + Send + Sync>;

#[cfg(target_os = "macos")]
pub fn create(
    profile: &Value,
    cwd: &str,
    title: &str,
    model: &str,
    reasoning: &str,
    created: Created,
) -> Result<String> {
    let cli = verified_cli()?;
    Helper::new(profile, cwd, &cli)?.create(cwd, title, model, reasoning, created)
}

pub type Reserve = Box<dyn FnOnce() -> Result<()> + Send>;

#[cfg(target_os = "macos")]
pub fn queue(
    profile: &Value,
    cwd: &str,
    thread: &str,
    message_id: &str,
    prompt: &str,
    reserve: Reserve,
) -> Result<()> {
    let cli = verified_cli()?;
    Helper::new(profile, cwd, &cli)?.queue(thread, message_id, prompt, reserve)
}

fn wake_link(thread: &str) -> Result<String> {
    Ok(format!("codex://threads/wake/{}", thread_id(thread)?))
}

#[cfg(target_os = "macos")]
pub fn open(profile: &Value, thread: &str) -> Result<()> {
    let link = format!("codex://threads/{}", thread_id(thread)?);
    desktop::open_link(verified_target(profile)?, &link)
}

#[cfg(target_os = "macos")]
pub fn wake(profile: &Value, thread: &str) -> Result<()> {
    // A wake is a delivery request, not proof of acceptance or execution.
    let link = wake_link(thread)?;
    desktop::send_link(verified_target(profile)?, &link)
}

struct Helper {
    command: Command,
    timeout: Duration,
}

impl Helper {
    fn new(profile: &Value, cwd: &str, binary: &Path) -> Result<Self> {
        directory(cwd).context("Check the selected project folder.")?;
        let mut command = Command::new(binary);
        command
            .args(["app-server", "--listen", "stdio://"])
            .current_dir(cwd)
            .env(
                "CODEX_HOME",
                home(profile).context("Check the selected Codex home.")?,
            )
            .env_remove("CODEX_SQLITE_HOME")
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CODEX_INTERNAL_ORIGINATOR_OVERRIDE")
            .env_remove("CODEX_APP_SERVER_USE_LOCAL_DAEMON")
            .env_remove("CODEX_ELECTRON_USER_DATA_PATH")
            .env_remove("CODEX_API_KEY")
            .env_remove("OPENAI_API_KEY")
            .env_remove("OPENAI_BASE_URL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0);
        Ok(Self {
            command,
            timeout: Duration::from_secs(30),
        })
    }

    fn create(
        self,
        cwd: &str,
        title: &str,
        model: &str,
        reasoning: &str,
        created: Created,
    ) -> Result<String> {
        let mut start = json!({"cwd": cwd, "ephemeral":false});
        let mut settings = json!({});
        if !model.is_empty() {
            start["model"] = json!(model);
            settings["model"] = json!(model);
        }
        if !reasoning.is_empty() {
            start["config"] = json!({"model_reasoning_effort": reasoning});
            settings["effort"] = json!(reasoning);
        }
        let title = title.to_owned();
        self.run(move |client| {
            let response = client.call("thread/start", &start)?;
            let thread = &response["thread"];
            ensure!(
                same_project(start["cwd"].as_str().unwrap_or_default(), &thread["cwd"])
                    && thread["ephemeral"] != true,
                "Codex did not open the requested project."
            );
            let id = thread_id(thread["id"].as_str().unwrap_or_default())?;
            // Save the identity while we still know it, even if naming or
            // shutdown later fails. Never proceed if the board couldn't save it.
            created(id)?;
            // Codex discards a new, unnamed chat when this helper exits.
            // Keep prompt text out of the name even for untitled Todos.
            let name = if title.trim().is_empty() {
                "JAB Todo"
            } else {
                &title
            };
            client.call("thread/name/set", json!({"threadId": id, "name": name}))?;
            // Startup overrides alone are in-memory. Save them after the
            // thread exists on disk so Desktop sees them on its first turn.
            if settings != json!({}) {
                settings["threadId"] = json!(id);
                client.call("thread/settings/update", settings)?;
            }
            Ok(id.to_owned())
        })
    }

    fn queue(self, thread: &str, message_id: &str, prompt: &str, reserve: Reserve) -> Result<()> {
        // A server that has loaded the thread may drain its own queue and
        // interrupt the turn on exit. This helper never starts or resumes it.
        let params = json!({
            "threadId": thread_id(thread)?, "clientUserMessageId": message_id,
            "input":[{"type":"text", "text":prompt}]
        });
        self.run(move |client| {
            // A different client can have pending work before any turn or
            // message appears in history. Read only the queue, never resume.
            let queue = client.call(
                "thread/queue/list",
                json!({"threadId": params["threadId"], "limit": 1}),
            )?;
            ensure!(
                empty_page(&queue),
                "Could not verify an empty queue. Check the chat in Codex."
            );
            // Verification, spawn and initialization cannot have sent anything.
            // After this reservation the request may reach Codex even on error.
            reserve()?;
            let reply = client.call("thread/queue/add", &params)?;
            let receipt = &reply["queuedSubmission"];
            ensure!(
                receipt["id"].as_str().is_some_and(|id| !id.is_empty())
                    && receipt["clientUserMessageId"] == params["clientUserMessageId"],
                "Codex did not confirm the queued message."
            );
            Ok(())
        })
    }

    fn run<T: Send + 'static>(
        mut self,
        exchange: impl FnOnce(&mut Client) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let stopping = STOPPING.read().unwrap_or_else(|e| e.into_inner());
        ensure!(
            !*stopping,
            "JAB is quitting. Check this Todo after reopening."
        );
        let mut child = self
            .command
            .spawn()
            .context("Cannot start the bundled Codex helper.")?;
        let deadline = Instant::now() + self.timeout;
        let mut client = Client {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap().take(8 * 1024 * 1024)),
            id: 0,
        };
        // One deadline covers blocked writes, notifications and shutdown.
        // Return only after closing stdin and reaping the previous writer.
        let (send, receive) = mpsc::channel();
        std::thread::spawn(move || {
            let result = client.initialize().and_then(|_| exchange(&mut client));
            drop(client.input);
            if result.is_ok() {
                let _ = io::copy(&mut client.output, &mut io::sink());
            }
            let _ = send.send(result);
        });
        let result = receive
            .recv_timeout(self.timeout)
            .context("Codex timed out or disconnected.")
            .and_then(|result| result);
        if result.is_ok() {
            if let Ok(Some(status)) =
                child.wait_timeout(deadline.saturating_duration_since(Instant::now()))
            {
                ensure!(status.success(), "The Codex helper exited unsuccessfully.");
                return result;
            }
        }
        // SAFETY: this child leads a private process group and hasn't been
        // reaped. Stop its children too if they are holding our pipes open.
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        let _ = child.wait();
        result?;
        bail!("Codex did not exit in time.")
    }
}

#[cfg(test)]
#[path = "handoff/tests.rs"]
mod tests;

struct Client {
    input: ChildStdin,
    output: BufReader<io::Take<ChildStdout>>,
    id: u64,
}

impl Client {
    fn initialize(&mut self) -> Result<()> {
        self.call(
            "initialize",
            json!({
                "clientInfo":{"name":"jab","version":env!("CARGO_PKG_VERSION")},
                "capabilities":{"experimentalApi":true}
            }),
        )?;
        writeln!(self.input, "{}", json!({"method":"initialized"}))?;
        Ok(())
    }

    fn call(&mut self, method: &str, params: impl serde::Serialize) -> Result<Value> {
        self.id += 1;
        let params = serde_json::to_value(params)?;
        writeln!(
            self.input,
            "{}",
            json!({"method":method, "id":self.id, "params":params})
        )?;
        let mut line = String::new();
        loop {
            line.clear();
            self.output
                .read_line(&mut line)
                .context("Cannot read the Codex response.")?;
            ensure!(line.ends_with('\n'), "Missing or oversized Codex response.");
            let packet: Value = serde_json::from_str(&line).context("Invalid Codex response.")?;
            if packet.get("method").is_some() {
                ensure!(
                    packet.get("id").is_none(),
                    "Codex requires interaction. Check the selected instance in Desktop."
                );
                continue;
            }
            // Never propagate RPC diagnostics or stderr. They can contain the prompt.
            ensure!(packet["id"] == self.id, "Unexpected Codex response.");
            if method == "thread/queue/list" && packet["error"]["code"] == -32603 {
                if let Some(id) = params["threadId"].as_str() {
                    if packet["error"]["message"] == format!("failed to read thread: invalid thread-store request: no rollout found for thread id {id}") {
                        return Err(MissingTodoThread.into());
                    }
                }
            }
            ensure!(
                packet["error"].is_null(),
                "Codex rejected {method}. Check the Desktop version and sign-in."
            );
            return packet
                .get("result")
                .cloned()
                .context("Missing Codex result.");
        }
    }
}
