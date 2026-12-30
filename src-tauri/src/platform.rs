//! Native profiles and privileged actions. Never route a link via the default URL handler.
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};
use uuid::Uuid;

#[derive(Debug)]
pub(crate) struct MissingTodoThread;

impl std::fmt::Display for MissingTodoThread {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Codex did not keep this empty chat. No prompt was sent. Start the Todo again.")
    }
}

impl std::error::Error for MissingTodoThread {}

pub(crate) mod agent_chat;
pub(crate) mod executable;
mod helper;
pub use executable::executable;
#[cfg(windows)]
pub(crate) use helper::identity;
pub use helper::{shutdown as shutdown_helpers, skills};
#[cfg(target_os = "macos")]
mod desktop;
#[cfg(any(target_os = "macos", test))]
mod process_args;
#[cfg(windows)]
mod windows_links;
// Linux tests exercise the Unix helper protocol with stub executables.
#[cfg(any(target_os = "macos", windows, all(test, unix)))]
#[path = "platform/handoff.rs"]
pub mod desktop_handoff;
#[cfg(any(target_os = "macos", windows))]
pub use desktop_handoff as handoff;
#[cfg(not(any(target_os = "macos", windows)))]
pub mod handoff {
    use super::*;
    const UNAVAILABLE: &str =
        "Sending Todos requires a local Codex Desktop profile on macOS or Windows.";
    pub fn prepare(_: &[Value], _: &Value, _: &str, _: bool) -> Result<()> {
        bail!(UNAVAILABLE)
    }
    pub fn require_empty(_: &Value, _: &str, _: &str) -> Result<()> {
        bail!(UNAVAILABLE)
    }
    pub fn prepare_wake(_: &[Value], _: &Value) -> Result<()> {
        bail!(UNAVAILABLE)
    }
    pub type Created = std::sync::Arc<dyn Fn(&str) -> Result<()> + Send + Sync>;
    pub fn create(_: &Value, _: &str, _: &str, _: &str, _: &str, _: Created) -> Result<String> {
        bail!(UNAVAILABLE)
    }
    pub type Reserve = Box<dyn FnOnce() -> Result<()> + Send>;
    pub fn queue(_: &Value, _: &str, _: &str, _: &str, _: Vec<Value>, _: Reserve) -> Result<()> {
        bail!(UNAVAILABLE)
    }
    pub fn open(_: &Value, _: &str) -> Result<()> {
        bail!(UNAVAILABLE)
    }
    pub fn wake(_: &Value, _: &str) -> Result<()> {
        bail!(UNAVAILABLE)
    }
}
mod projects;
pub use projects::projects;
#[cfg(unix)]
mod transport;
#[cfg(windows)]
mod transport {
    use super::*;
    pub struct Rpc;
    pub fn rpc(_: &Value) -> Result<Rpc> {
        bail!("Unix socket transport is unavailable on native Windows. Select a Codex home.")
    }
    impl Rpc {
        pub fn call(&mut self, _: &str, _: Value) -> Result<Value> {
            bail!("Unix socket transport unavailable.")
        }
    }
}
pub use transport::rpc;

pub(crate) fn absolute(path: &str) -> bool {
    #[cfg(windows)]
    if !matches!(Path::new(path).components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return false;
    }
    path.len() <= 4096 && Path::new(path).is_absolute() && !path.contains('\0')
}
fn directory(path: &str) -> Result<()> {
    ensure!(
        absolute(path) && Path::new(path).is_dir(),
        "Choose an existing absolute folder on this computer: {path}"
    );
    Ok(())
}
fn home(profile: &Value) -> Result<&str> {
    ensure!(
        profile["enabled"] == true,
        "Enable this Codex instance in Settings."
    );
    ensure!(
        profile["distro"].is_null(),
        "Use the WSL bridge for Linux paths."
    );
    let path = profile["home"]
        .as_str()
        .context("Set the Codex home in Settings.")?;
    directory(path)?;
    Ok(path)
}
fn variable(key: &str) -> Option<String> {
    env::var(key).ok().filter(|s| !s.is_empty())
}

pub fn profiles(saved: Option<Value>) -> Result<Vec<Value>> {
    let root = env::home_dir().context("Missing user home.")?;
    let personal = root.join(".codex");
    let business = root.join(".chatgpt-business/codex");
    let saved = saved.unwrap_or(json!({}));
    let mut all = vec![];
    let override_home = variable("JAB_CODEX_HOME").or_else(|| variable("CODEX_HOME"));
    let socket = if cfg!(unix) {
        variable("JAB_CODEX_SOCKET")
    } else {
        None
    };
    if override_home.is_some() || socket.is_some() {
        all.push(json!({"id":"local","name":"Codex","enabled":true,"home":override_home.map(PathBuf::from).unwrap_or(personal),"socket":socket}));
    } else {
        if business.is_dir() || saved.get("business").is_some() {
            all.push(json!({"id":"business","name":"ChatGPT Business","enabled":true,"home":business,"profile":root.join(".chatgpt-business/profile")}));
        }
        all.push(json!({"id":"personal","name":"ChatGPT Personal","enabled":true,"home":personal}));
    }
    for profile in &mut all {
        if let Some(value) = saved.get(profile["id"].as_str().unwrap()) {
            profile["name"] = value["name"].clone();
            profile["enabled"] = value["enabled"].clone();
        }
    }
    for (id, value) in saved.as_object().context("Invalid profile settings.")? {
        if value["custom"] == true {
            ensure!(
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    && !matches!(id.as_str(), "personal" | "business" | "local"),
                "Invalid custom profile ID."
            );
            let mut profile = value.clone();
            profile["id"] = json!(id);
            all.push(profile);
        }
    }
    // Never monitor a UNC path (including a link to a WSL share) from Windows.
    // Keep the profile visible when its override is invalid, without falling
    // back to another account or preventing access to the local board.
    #[cfg(windows)]
    for p in all.iter_mut().filter(|p| p["distro"].is_null()) {
        if let Some(path) = p["home"].as_str() {
            if !absolute(path)
                || Path::new(path)
                    .canonicalize()
                    .is_ok_and(|target| !absolute(&target.to_string_lossy()))
            {
                if p["custom"] == true {
                    p["enabled"] = json!(false);
                } else {
                    p["home"] = Value::Null;
                }
            }
        }
    }
    let codex: Vec<_> = all
        .iter()
        .filter(|p| crate::harnesses::kind(p) == "codex")
        .cloned()
        .collect();
    validate_profiles(&codex, &json!(codex))?;
    Ok(all)
}

pub fn validate_profiles(previous: &[Value], input: &Value) -> Result<Value> {
    let mut saved = json!({});
    let mut seen = HashSet::new();
    for row in input.as_array().context("Expected a list of profiles.")? {
        let name = row["name"].as_str().context("Enter a profile name.")?;
        ensure!(
            !name.trim().is_empty() && name.chars().count() <= 80 && row["enabled"].is_boolean(),
            "Choose a profile name and enabled state."
        );
        let (id, custom) = if row["id"].is_null() || row["id"] == "" {
            (Uuid::new_v4().to_string(), true)
        } else {
            let id = row["id"].as_str().context("Invalid profile ID.")?;
            let old = previous
                .iter()
                .find(|p| p["id"] == id)
                .context("Unknown profile.")?;
            ensure!(
                old["distro"] == row["distro"],
                "Create a separate profile to change environments."
            );
            (id.to_owned(), old["custom"] == true)
        };
        ensure!(seen.insert(id.clone()), "Duplicate profile.");
        let mut entry = json!({"name":name.trim(),"enabled":row["enabled"]});
        if custom {
            entry["custom"] = json!(true);
            if !row["distro"].is_null() {
                let distro = row["distro"]
                    .as_str()
                    .context("Choose a WSL distribution.")?;
                ensure!(
                    crate::wsl::valid_distro(distro),
                    "Invalid WSL distribution."
                );
                let home = if row["home"].is_null() {
                    ""
                } else {
                    row["home"].as_str().context("Expected a Linux path.")?
                };
                ensure!(
                    home.is_empty()
                        || (home.starts_with('/') && home.len() <= 4096 && !home.contains('\0')),
                    "Use an absolute Linux path or leave it empty for the default WSL home."
                );
                entry["distro"] = json!(distro);
                entry["home"] = json!((!home.is_empty()).then_some(home));
                saved[id] = entry;
                continue;
            }
            for key in ["home", "profile", "socket"] {
                let path = if row[key].is_null() {
                    ""
                } else {
                    row[key].as_str().context("Expected a path.")?.trim()
                };
                ensure!(
                    absolute(path) || (path.is_empty() && key != "home"),
                    "Enter an absolute path for {key}."
                );
                entry[key] = if path.is_empty() {
                    Value::Null
                } else {
                    json!(path)
                };
            }
        }
        saved[id] = entry;
    }
    ensure!(
        previous
            .iter()
            .filter(|p| p["custom"] != true)
            .all(|p| saved.get(p["id"].as_str().unwrap_or("")).is_some()),
        "Built-in profiles may only be disabled."
    );
    Ok(saved)
}

pub fn public_profiles(profiles: &[Value]) -> Value {
    Value::Array(
        profiles
            .iter()
            .map(|p| {
                let mut public = json!({
                    "harness":crate::harnesses::kind(p),"environmentId":crate::board::environment(p),
                    "id":p["id"], "name":p["name"], "enabled":p["enabled"],
                    "home":p["home"], "distro":p["distro"], "profile":p["profile"],
                    "socket":p["socket"], "custom":p["custom"]==true
                });
                if crate::harnesses::kind(p) != "codex" {
                    public["todoEligible"] = json!(false);
                    public["config"] = p["config"].clone();
                    return public;
                }
                #[cfg(windows)]
                let public = {
                    let mut row = public;
                    row["todoEligible"] = json!(windows_links::eligible(p));
                    row
                };
                public
            })
            .collect(),
    )
}

fn base(p: &Value) -> Option<String> {
    if crate::harnesses::kind(p) != "codex" || !p["distro"].is_null() {
        return None;
    }
    let id = p["id"].as_str()?;
    if p["enabled"] != true || (p["custom"] == true && p["profile"].is_null()) {
        return None;
    }
    Some(if id == "local" {
        "codex://".into()
    } else {
        format!("jab://{id}/")
    })
}
fn links_available(profile: &Value) -> bool {
    #[cfg(windows)]
    {
        windows_links::eligible(profile) && windows_links::available()
    }
    #[cfg(not(windows))]
    {
        let _ = profile;
        cfg!(target_os = "macos")
    }
}

pub fn chat_link(profile: &Value, thread: &str) -> Value {
    if !links_available(profile) {
        return Value::Null;
    }
    desktop_chat_link(profile, thread)
}

fn desktop_chat_link(profile: &Value, thread: &str) -> Value {
    json!(base(profile).map(|b| format!("{b}threads/{thread}")))
}
pub fn project_link(profile: &Value, cwd: &str) -> Value {
    if !links_available(profile) {
        return Value::Null;
    }
    desktop_project_link(profile, cwd)
}

fn desktop_project_link(profile: &Value, cwd: &str) -> Value {
    if !profile["distro"].is_null() || !absolute(cwd) {
        return Value::Null;
    }
    let mut path = String::new();
    for b in cwd.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            path.push(b as char)
        } else {
            path.push_str(&format!("%{b:02X}"))
        }
    }
    json!(base(profile).map(|b| format!("{b}new?path={path}")))
}

#[cfg(any(target_os = "macos", windows, test))]
fn target<'a>(profiles: &'a [Value], url: &str) -> Result<(&'a Value, String)> {
    for p in profiles {
        let Some(prefix) = base(p) else { continue };
        let Some(suffix) = url.strip_prefix(&prefix) else {
            continue;
        };
        if let Some(thread) = suffix.strip_prefix("threads/") {
            ensure!(
                Uuid::parse_str(thread)?.hyphenated().to_string() == thread.to_ascii_lowercase(),
                "Invalid chat link."
            );
        } else {
            let parsed = url::Url::parse(url)?;
            let (_, path) = parsed
                .query_pairs()
                .next()
                .context("Missing project folder.")?;
            ensure!(
                desktop_project_link(p, &path) == url,
                "Invalid project link."
            );
            directory(&path)?;
            #[cfg(windows)]
            ensure!(
                absolute(&Path::new(path.as_ref()).canonicalize()?.to_string_lossy()),
                "Choose a project on a local drive."
            );
        }
        return Ok((p, format!("codex://{suffix}")));
    }
    bail!("Enable this Codex instance and configure its desktop profile to open links.")
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn open(_: &[Value], _: &str) -> Result<Value> {
    bail!("Cannot verify the desktop profile. Open this chat in the selected Codex account.")
}

#[cfg(any(target_os = "macos", windows))]
pub fn open(profiles: &[Value], url: &str) -> Result<Value> {
    let (profile, link) = target(profiles, url)?;
    #[cfg(target_os = "macos")]
    desktop::launch(profile, &link)?;
    #[cfg(windows)]
    windows_links::launch(profile, &link)?;
    Ok(json!({"requested":true}))
}
pub fn terminal(profile: &Value, cwd: &str) -> Result<Value> {
    ensure!(
        profile["enabled"] == true,
        "Enable this Codex instance in Settings."
    );
    ensure!(
        profile["distro"].is_null(),
        "Use the WSL bridge for Linux paths."
    );
    directory(cwd)?;
    #[cfg(not(target_os = "macos"))]
    {
        let (name, binary) =
            terminal_program(executable).context("No supported terminal is installed.")?;
        let mut command = Command::new(binary);
        command.current_dir(cwd);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.args(["-NoProfile", "-NoExit"]).creation_flags(0x10); // CREATE_NEW_CONSOLE
        }
        #[cfg(target_os = "linux")]
        {
            match name {
                "gnome-terminal" => {
                    command.arg("--working-directory").arg(cwd);
                }
                "konsole" => {
                    command.arg("--workdir").arg(cwd);
                }
                _ => {}
            }
        }
        let mut child = command
            .spawn()
            .with_context(|| format!("Cannot open {name}. Check permissions."))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    #[cfg(target_os = "macos")]
    desktop::run(&mut terminal_command(cwd)).context("macOS could not open Terminal.")?;
    Ok(json!({"requested":true}))
}

#[cfg(not(target_os = "macos"))]
fn terminal_program(find: impl Fn(&str) -> Option<PathBuf>) -> Option<(&'static str, PathBuf)> {
    #[cfg(target_os = "linux")]
    let names = ["gnome-terminal", "konsole", "xterm"];
    #[cfg(windows)]
    let names = ["powershell"];
    names
        .into_iter()
        .find_map(|name| find(name).map(|path| (name, path)))
}

pub fn capabilities() -> Value {
    #[cfg(target_os = "macos")]
    let (terminal, desktop) = (
        Path::new("/usr/bin/open").is_file().then_some("Terminal"),
        desktop::bundle().is_ok(),
    );
    #[cfg(not(target_os = "macos"))]
    let terminal = terminal_program(executable).map(|t| t.0);
    #[cfg(not(any(windows, target_os = "macos")))]
    let desktop = false;
    #[cfg(windows)]
    let desktop = windows_links::available() && windows_links::verified_cli().is_ok();
    json!({"terminal":terminal,"desktop":desktop,"notifications":crate::notifications::available(),"wsl":cfg!(windows) && executable("wsl").is_some(),"wslTerminal":cfg!(windows) && executable("wt").is_some(),"os":env::consts::OS,"socket":cfg!(unix)})
}

#[cfg(any(target_os = "macos", test))]
fn terminal_command(cwd: &str) -> Command {
    let mut command = Command::new("/usr/bin/open");
    command.args(["-b", "com.apple.Terminal", cwd]);
    command
}

#[cfg(test)]
mod tests;
