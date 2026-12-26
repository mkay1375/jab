//! Only an explicit Todo send may create a thread. Keep this transport separate
//! from the read-only discovery socket and don't accept arbitrary RPCs or URLs.
#[cfg(all(test, unix))]
use super::helper::STOPPING;
use super::helper::{check_project, identity, same_project, Helper};
use super::*;
use std::sync::Arc;
#[cfg(all(test, unix))]
use std::time::Duration;

#[cfg(unix)]
pub(crate) fn default_profile() -> Option<PathBuf> {
    Some(env::home_dir()?.join("Library/Application Support/Codex"))
}

#[cfg(unix)]
pub(crate) fn desktop_identity(p: &Value, default: Option<&Path>) -> Option<(u64, u64)> {
    match p["profile"].as_str() {
        Some(path) => identity(Path::new(path)),
        None if matches!(p["id"].as_str(), Some("personal" | "local")) => identity(default?),
        None => None,
    }
}

#[cfg(unix)]
fn check_profile(profiles: &[Value], profile: &Value) -> Result<()> {
    let default = default_profile().context("Missing user home.")?;
    check_profile_at(profiles, profile, &default)
}

#[cfg(unix)]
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

#[cfg(windows)]
pub(crate) use super::windows_links::verified_cli;

#[cfg(windows)]
fn check_profile(profiles: &[Value], profile: &Value) -> Result<()> {
    ensure!(
        profiles.contains(profile) && windows_links::eligible(profile),
        "Windows can only start Todos in the default Codex home."
    );
    let selected =
        identity(Path::new(home(profile)?)).context("Cannot verify the selected Codex home.")?;
    ensure!(
        !profiles.iter().any(|other| other["id"] != profile["id"]
            && other["distro"].is_null()
            && other["home"].as_str().map(Path::new).and_then(identity) == Some(selected)),
        "Multiple Codex instances share this home. Choose separate directories."
    );
    Ok(())
}

#[cfg(windows)]
fn verified_target(profile: &Value) -> Result<()> {
    ensure!(
        windows_links::eligible(profile) && windows_links::supports_links()?,
        "Open the default Codex Desktop installation and restart JAB."
    );
    verified_cli()?;
    Ok(())
}

fn empty_page(page: &Value) -> bool {
    page["data"].as_array().is_some_and(Vec::is_empty) && page["nextCursor"].is_null()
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
    #[cfg(windows)]
    identity(Path::new(cwd)).context("Cannot verify the selected project folder.")?;
    // A cached project may be available even when the configured read
    // socket is down. Check this dependency before creating a persistent chat.
    if profile["socket"].is_string() {
        rpc(profile).context("Check the configured Codex socket before starting this Todo.")?;
    }
    Ok(())
}

#[cfg(any(target_os = "macos", windows))]
pub fn prepare(profiles: &[Value], profile: &Value, cwd: &str, browsed: bool) -> Result<()> {
    check_setup(profiles, profile, cwd, browsed)?;
    verified_target(profile)?;
    Ok(())
}

#[cfg(any(target_os = "macos", windows))]
pub fn prepare_wake(profiles: &[Value], profile: &Value) -> Result<()> {
    check_profile(profiles, profile)?;
    verified_target(profile)?;
    Ok(())
}

#[cfg(unix)]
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

#[cfg(unix)]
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

#[cfg(any(target_os = "macos", windows))]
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

#[cfg(any(target_os = "macos", windows))]
pub fn queue(
    profile: &Value,
    cwd: &str,
    thread: &str,
    message_id: &str,
    input: Vec<Value>,
    reserve: Reserve,
) -> Result<()> {
    let cli = verified_cli()?;
    Helper::new(profile, cwd, &cli)?.queue(thread, message_id, input, reserve)
}

fn wake_link(thread: &str) -> Result<String> {
    Ok(format!("codex://threads/wake/{}", thread_id(thread)?))
}

#[cfg(any(target_os = "macos", windows))]
pub fn open(profile: &Value, thread: &str) -> Result<()> {
    let link = format!("codex://threads/{}", thread_id(thread)?);
    #[cfg(windows)]
    return windows_links::launch(profile, &link);
    #[cfg(unix)]
    desktop::open_link(verified_target(profile)?, &link)
}

#[cfg(any(target_os = "macos", windows))]
pub fn wake(profile: &Value, thread: &str) -> Result<()> {
    // A wake is a delivery request, not proof of acceptance or execution.
    let link = wake_link(thread)?;
    #[cfg(windows)]
    return windows_links::launch(profile, &link);
    #[cfg(unix)]
    desktop::send_link(verified_target(profile)?, &link)
}

impl Helper {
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

    fn queue(
        self,
        thread: &str,
        message_id: &str,
        input: Vec<Value>,
        reserve: Reserve,
    ) -> Result<()> {
        // A server that has loaded the thread may drain its own queue and
        // interrupt the turn on exit. This helper never starts or resumes it.
        let params = json!({
            "threadId": thread_id(thread)?, "clientUserMessageId": message_id,
            "input":input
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
}

#[cfg(all(test, unix))]
#[path = "handoff/tests.rs"]
mod tests;
