//! Bounded stdio transport for Codex skill discovery and Todo handoff.
use super::*;
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    process::{ChildStdin, ChildStdout, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

// A helper owns a read guard until its child is reaped. Normal quit waits
// for the bounded operation to finish and prevents the next helper starting.
pub(super) static STOPPING: std::sync::RwLock<bool> = std::sync::RwLock::new(false);

pub fn shutdown() {
    *STOPPING.write().unwrap_or_else(|e| e.into_inner()) = true;
}

pub(super) fn check_project(profile: &Value, cwd: &str, browsed: bool) -> Result<()> {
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

#[cfg(unix)]
pub(super) fn identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = fs::metadata(path).ok()?;
    m.is_dir().then(|| (m.dev(), m.ino()))
}

#[cfg(windows)]
pub(crate) fn identity(path: &Path) -> Option<(u64, [u8; 16])> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            FileIdInfo, GetFileInformationByHandleEx, FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_INFO,
        },
    };
    if !absolute(path.to_str()?) {
        return None;
    }
    let path = path.canonicalize().ok()?;
    if !absolute(path.to_str()?) || !path.is_dir() {
        return None;
    }
    let dir = fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path)
        .ok()?;
    // Dev Drives can use ReFS, which needs the full 128-bit file ID.
    let mut info = FILE_ID_INFO::default();
    // SAFETY: dir owns the handle for the duration of this synchronous call.
    // FileIdInfo writes exactly one FILE_ID_INFO into the supplied buffer.
    unsafe {
        GetFileInformationByHandleEx(
            HANDLE(dir.as_raw_handle()),
            FileIdInfo,
            std::ptr::from_mut(&mut info).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    }
    .ok()?;
    Some((info.VolumeSerialNumber, info.FileId.Identifier))
}

pub(super) fn same_project(cwd: &str, reported: &Value) -> bool {
    let Some(path) = reported.as_str().filter(|path| absolute(path)) else {
        return false;
    };
    if path == cwd {
        return true;
    }
    #[cfg(unix)]
    {
        identity(Path::new(cwd)).is_some_and(|id| identity(Path::new(path)) == Some(id))
    }
    #[cfg(windows)]
    {
        fs::canonicalize(cwd)
            .is_ok_and(|dir| fs::canonicalize(path).is_ok_and(|other| other == dir))
    }
}

pub fn skills(profile: &Value, cwd: &str, browsed: bool) -> Result<Vec<Value>> {
    check_project(profile, cwd, browsed)?;
    #[cfg(any(target_os = "macos", windows))]
    let command = handoff::verified_cli().ok().map(Command::new);
    #[cfg(not(any(target_os = "macos", windows)))]
    let command = None;
    let command = command
        .or_else(executable::standalone_command)
        .context(if cfg!(windows) { "Install Codex Desktop from the Microsoft Store or install the Codex CLI to list skills." } else { "Install the Codex CLI to list skills." })?;
    Helper::with_command(profile, cwd, command)?.skills(cwd)
}

pub(super) struct Helper {
    pub(super) command: Command,
    pub(super) timeout: Duration,
}

impl Helper {
    #[cfg(any(target_os = "macos", windows, all(test, unix)))]
    pub(super) fn new(profile: &Value, cwd: &str, binary: &Path) -> Result<Self> {
        Self::with_command(profile, cwd, Command::new(binary))
    }
    fn with_command(profile: &Value, cwd: &str, mut command: Command) -> Result<Self> {
        directory(cwd).context("Check the selected project folder.")?;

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
            .stderr(Stdio::null());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x08000000);
        Ok(Self {
            command,
            timeout: Duration::from_secs(30),
        })
    }

    pub(super) fn skills(self, cwd: &str) -> Result<Vec<Value>> {
        let cwd = cwd.to_owned();
        self.run(move |client| {
            let response = client.call("skills/list", json!({"cwds":[cwd]}))?;
            let skills = response["data"].as_array()
                .and_then(|rows| rows.iter().find(|row| same_project(&cwd, &row["cwd"])))
                .and_then(|row| row["skills"].as_array())
                .context("Could not read skills for this project.")?;
            Ok(skills.iter().filter(|s| s["enabled"] == true && s["name"].is_string()
                && s["path"].as_str().is_some_and(absolute))
                .map(|s| json!({"name":s["name"],"path":s["path"],
                    "description":s["interface"]["shortDescription"].as_str()
                        .or_else(||s["shortDescription"].as_str()).unwrap_or_else(||s["description"].as_str().unwrap_or_default())}))
                .collect())
        })
    }

    pub(super) fn run<T: Send + 'static>(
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
            .context("Cannot start the Codex helper.")?;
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
        #[cfg(unix)]
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        #[cfg(windows)]
        if matches!(child.try_wait(), Ok(None)) {
            // npm's Node wrapper passes our pipes to its native child.
            // Terminate the tree before reaping the wrapper.
            if let Some(tool) = executable("taskkill") {
                use std::os::windows::process::CommandExt;
                let _ = Command::new(tool)
                    .args(["/T", "/F", "/PID", &child.id().to_string()])
                    .creation_flags(0x08000000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            let _ = child.kill();
        }
        let _ = child.wait();
        result?;
        bail!("Codex did not exit in time.")
    }
}

pub(super) struct Client {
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

    pub(super) fn call(&mut self, method: &str, params: impl serde::Serialize) -> Result<Value> {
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
