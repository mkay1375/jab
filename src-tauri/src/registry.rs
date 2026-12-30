//! Host-side authorization and routing. A preview is an ephemeral capability,
//! never a saved authorization supplied by the renderer.
use crate::{
    board::{environment, text, Board},
    engine::Engine,
    harnesses::*,
    platform, wsl,
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
use uuid::Uuid;

#[path = "harnesses/acp.rs"]
mod acp;
pub(crate) mod monitor;
use monitor::health;

#[derive(Default)]
pub(crate) struct Monitors {
    // Stable IDs deliberately survive removal. A scan's authority does not.
    pub(crate) generation: u64,
    checks: Arc<AtomicUsize>,
    tickets: VecDeque<(String, Value)>,
    pub(crate) reports: HashMap<String, Value>,
    #[cfg(test)]
    allowed: Option<Value>,
}

impl Monitors {
    fn issue(&mut self, data: Value) -> String {
        if self.tickets.len() >= 256 {
            self.tickets.pop_front();
        }
        let token = Uuid::new_v4().to_string();
        self.tickets.push_back((token.clone(), data));
        token
    }

    fn ticket(&self, token: &Value) -> Result<&Value> {
        self.tickets
            .iter()
            .find(|(t, _)| token == t)
            .map(|(_, data)| data)
            .context("Choose the folder or check access again.")
    }

    pub(crate) fn instances(&self, profiles: &[Value]) -> Value {
        let mut rows = platform::public_profiles(profiles);
        for p in rows.as_array_mut().unwrap() {
            let report = self.reports.get(text(&p["id"]));
            p["capabilities"] = report
                .map(|r| r["capabilities"].clone())
                .unwrap_or_else(|| json!(Capabilities::default()));
            p["health"] = report
                .map(|r| r["health"].clone())
                .unwrap_or_else(|| health(p, "checking", "unknown", None));
            if p["enabled"] != true {
                p["health"]["state"] = json!("paused");
            }
        }
        rows
    }
}

fn root_key(p: &Value) -> Value {
    json!([kind(p), environment(p), p["home"]])
}

fn identity(p: &Value) -> Value {
    let mut key = json!([root_key(p), p["config"]]);
    key.sort_all_objects();
    key
}

// The normalized configuration contains no mutable display or health fields.
// A new grant to the same store restores its task associations after removal.
fn stable_id(p: &Value) -> String {
    let digest = Sha256::digest(identity(p).to_string().as_bytes());
    uuid::Builder::from_custom_bytes(digest[..16].try_into().unwrap())
        .into_uuid()
        .to_string()
}

fn directory(path: &str) -> Result<String> {
    ensure!(platform::absolute(path), "Choose a local absolute folder.");
    let root = Path::new(path)
        .canonicalize()
        .context("Check folder permissions.")?;
    let name = root.to_str().context("Unsupported folder name.")?;
    ensure!(
        platform::absolute(name) && root.is_dir(),
        "Choose a local folder."
    );
    Ok(name.to_owned())
}

pub(crate) fn grant(b: &mut Board, p: &Value) -> Result<Value> {
    ensure!(
        matches!(
            kind(p),
            "codex" | "claude" | "opencode" | "cursor" | "jsonl"
        ),
        "Choose a file source."
    );
    let home = text(&p["home"]);
    if p["distro"].is_null() {
        ensure!(directory(home)? == home, "Choose the resolved folder.");
    } else {
        ensure!(
            wsl::valid_distro(text(&p["distro"])) && home.starts_with('/') && home.len() <= 4096,
            "Choose a Linux folder."
        );
    }
    Ok(json!({"home":home,"grant":b.monitors.issue(root_key(p))}))
}

fn authorized(b: &Board, row: &Value) -> Result<()> {
    ensure!(
        *b.monitors.ticket(&row["grant"])? == root_key(row),
        "Choose the folder again."
    );
    Ok(())
}

fn approved_config(row: &Value) -> Value {
    json!({"harness":kind(row),"distro":row["distro"],"home":row["home"],"config":row["config"]})
}

pub(crate) fn save(b: &mut Board, input: &Value) -> Result<()> {
    let mut rows = Vec::new();
    let mut saved = json!({});
    let mut used = Vec::new();
    for row in input.as_array().context("Expected profiles.")? {
        let id = text(&row["id"]);
        let previous = b.profiles.iter().find(|p| p["id"] == id);
        if let Some(old) = previous {
            ensure!(
                row["harness"].is_null() || kind(old) == kind(row),
                "Cannot change a profile's agent."
            );
        }
        if previous.map(kind).unwrap_or_else(|| kind(row)) == "codex" {
            // Legacy Codex forms have no ticket. Consume the chooser grant
            // when present without changing manual Codex configuration.
            if id.is_empty() && authorized(b, row).is_ok() {
                used.push(row["grant"].clone());
            }
            rows.push(row);
            continue;
        }
        let name = text(&row["name"]).trim();
        ensure!(
            !name.is_empty() && name.chars().count() <= 80 && row["enabled"].is_boolean(),
            "Choose a profile name and enabled state."
        );
        let (key, mut entry) = if let Some(old) = previous {
            for field in ["config", "home", "distro"] {
                ensure!(
                    row.get(field).is_none() || row[field] == old[field],
                    "Add another profile to change the source."
                );
            }
            (id.to_owned(), old.clone())
        } else {
            ensure!(id.is_empty(), "Unknown profile.");
            let checked = b.monitors.ticket(&row["proof"])?;
            ensure!(
                checked.is_object() && identity(checked) == identity(row),
                "Preview this configuration again."
            );
            if kind(row) == "acp" {
                acp::validate(row)?;
                ensure!(
                    checked["trust"] == fingerprint(row)?,
                    "The program changed. Check access again."
                );
            } else {
                authorized(b, row)?;
                used.push(row["grant"].clone());
                validate_files(row)?;
                if row["distro"].is_null() {
                    let home = text(&row["home"]);
                    ensure!(directory(home)? == home, "Choose the folder again.");
                }
            }
            used.push(row["proof"].clone());
            (stable_id(checked), checked.clone())
        };
        ensure!(saved[&key].is_null(), "Profile already added.");
        entry.as_object_mut().unwrap().remove("id");
        entry["name"] = json!(name);
        entry["enabled"] = row["enabled"].clone();
        entry["custom"] = json!(true);
        saved[key] = entry;
    }
    let previous: Vec<_> = b
        .profiles
        .iter()
        .filter(|p| kind(p) == "codex")
        .cloned()
        .collect();
    let codex = platform::validate_profiles(&previous, &json!(rows))?;
    for (id, p) in codex.as_object().unwrap() {
        ensure!(saved[id].is_null(), "Duplicate profile.");
        saved[id] = p.clone();
    }
    let next = platform::profiles(Some(saved.clone()))?;
    let tx = b.store.db.unchecked_transaction()?;
    let removed: Vec<_> = b
        .profiles
        .iter()
        .filter(|p| saved[text(&p["id"])].is_null())
        .collect();
    for &old in &removed {
        if kind(old) == "codex" {
            continue;
        }
        // Forget private history and resumable progress when access is revoked.
        // Board edits and session ownership remain available on a fresh grant.
        let id = text(&old["id"]);
        tx.execute("DELETE FROM settings WHERE key='monitor.v1.cursor.'||?1 OR key IN
            (SELECT 'monitor.v1.transcript.'||task_id FROM task_sessions WHERE profile=?1 AND harness=?2)",[id,kind(old)])?;
        b.store.clear_inventory(id)?;
    }
    b.store.save_instances(&saved)?;
    tx.commit()?;
    if removed.iter().any(|old| kind(old) != "codex") {
        b.monitors.generation = b.monitors.generation.wrapping_add(1);
    }
    for old in &b.profiles {
        let id = text(&old["id"]);
        if kind(old) != "codex" && saved[id]["enabled"] != true {
            if let Some(sources) = b.sources.as_object_mut() {
                sources.remove(id);
            }
            b.unavailable_profiles.remove(id);
        }
    }
    // A second preview may have been issued before removal. Revoke every
    // grant for the removed root and proofs for the removed configuration,
    // leaving unrelated drafts in other Settings windows usable.
    b.monitors.tickets.retain(|(token, ticket)| {
        !used.iter().any(|v| v == token)
            && !removed.iter().any(|old| {
                if ticket.is_array() {
                    *ticket == root_key(old)
                } else {
                    identity(ticket) == identity(old)
                }
            })
    });
    b.monitors.reports.retain(|id, _| {
        next.iter()
            .any(|p| p["id"] == *id && b.profiles.contains(p))
    });
    b.profiles = next;
    Ok(())
}

fn fingerprint(p: &Value) -> Result<Value> {
    use std::io::Read;
    let exe = text(&p["config"]["executable"]);
    ensure!(
        platform::absolute(exe) && p["distro"].is_null(),
        "Choose a local executable."
    );
    let path = Path::new(exe);
    let canonical = path.canonicalize().context("Check executable access.")?;
    ensure!(
        platform::absolute(&canonical.to_string_lossy()) && canonical.is_file(),
        "Choose a local executable."
    );
    let file = std::fs::File::open(&canonical).context("Cannot verify executable.")?;
    let mut hash = Sha256::new();
    hash.update(json!([identity(p), canonical]).to_string());
    const MAX: u64 = 512 * 1024 * 1024;
    let mut reader = file.take(MAX + 1);
    let mut buffer = [0; 65536];
    loop {
        let n = reader
            .read(&mut buffer)
            .context("Cannot verify executable.")?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    ensure!(reader.limit() > 0, "Executable too large to verify.");
    Ok(json!(hash.finalize().as_slice()))
}

#[cfg(test)]
pub(crate) fn allow_test_command(b: &mut Board, config: &Value) {
    b.monitors.allowed = Some(config.clone());
}

fn confirm(_engine: &Engine, config: &Value) -> Result<()> {
    #[cfg(test)]
    let approved = _engine.lock().monitors.allowed.take().as_ref() == Some(config);
    #[cfg(not(test))]
    let approved = {
        use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
        MessageDialog::new().set_title("Trust this ACP command?")
            .set_level(MessageLevel::Warning)
            .set_description(format!("This program will run with your permissions now and during future syncs. Trust only a known executable and arguments. Confirm that history loading is read-only if selected.\n\n{config}"))
            .set_buttons(MessageButtons::YesNo).show() == MessageDialogResult::Yes
    };
    ensure!(approved, "Command was not approved.");
    Ok(())
}

fn detect(engine: &Engine, p: &Value) -> Result<Value> {
    let mut found = if p["distro"].is_null() {
        candidates()?
    } else {
        wsl::candidates(p)?
    };
    let mut b = engine.lock();
    let mut profiles = Vec::new();
    for item in &mut found {
        item["distro"] = p["distro"].clone();
        item["enabled"] = json!(true);
        item["custom"] = json!(true);
        item["id"] = json!("");
        item["environmentId"] = json!(environment(item));
        if let Some(existing) = b.profiles.iter().find(|v| root_key(v) == root_key(item)) {
            item["id"] = existing["id"].clone();
            item["name"] = existing["name"].clone();
            item["enabled"] = existing["enabled"].clone();
            item["custom"] = json!(existing["custom"] == true);
        }
        if let Ok(ticket) = grant(&mut b, item) {
            item["grant"] = ticket["grant"].clone();
            profiles.push(item.clone());
        }
    }
    Ok(json!({"profiles":profiles}))
}

pub(crate) fn command(engine: &Engine, action: &str, p: &Value) -> Result<Value> {
    struct Guard(Arc<AtomicUsize>);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::Relaxed);
        }
    }
    let guard = Guard(engine.lock().monitors.checks.clone());
    let count = guard.0.fetch_add(1, Ordering::Relaxed);
    ensure!(count < 4, "Wait for the current agent checks to finish.");
    ensure!(
        p.to_string().len() <= 32768,
        "Agent configuration is too large."
    );
    ensure!(
        p["distro"].is_null() || wsl::valid_distro(text(&p["distro"])),
        "Invalid WSL distribution."
    );
    match action {
        "agents_detect" => detect(engine, p),
        "agents_folder" => {
            let mut selected = p.clone();
            selected["home"] = if p["distro"].is_null() {
                let Some(folder) = rfd::FileDialog::new()
                    .set_title("Choose an agent history folder")
                    .pick_folder()
                else {
                    return Ok(Value::Null);
                };
                json!(directory(
                    folder.to_str().context("Unsupported folder name.")?
                )?)
            } else {
                let root = wsl::root(p)?;
                #[cfg(not(test))]
                {
                    use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
                    ensure!(
                        MessageDialog::new()
                            .set_title("Allow access to this WSL folder?")
                            .set_description(format!(
                                "Read {} history in {} from {}?",
                                kind(p),
                                p["distro"],
                                root
                            ))
                            .set_buttons(MessageButtons::YesNo)
                            .show()
                            == MessageDialogResult::Yes,
                        "Folder access declined."
                    );
                }
                root
            };
            grant(&mut engine.lock(), &selected)
        }
        "agents_check" => {
            ensure!(
                kind(p) == "acp"
                    && p["trusted"] == true
                    && p["home"].is_null()
                    && p["distro"].is_null(),
                "Trust the exact local command before checking access."
            );
            let mut checked = approved_config(p);
            acp::validate(&checked)?;
            for arg in checked["config"]["args"].as_array().into_iter().flatten() {
                let value = text(arg).to_ascii_lowercase();
                let key = value
                    .split('=')
                    .next()
                    .unwrap_or_default()
                    .trim_start_matches('-')
                    .replace('_', "-");
                ensure!(
                    !matches!(
                        key.as_str(),
                        "token"
                            | "access-token"
                            | "password"
                            | "secret"
                            | "api-key"
                            | "authorization"
                    ) && !value.starts_with("bearer ")
                        && !value.contains("authorization: bearer ")
                        && !value.starts_with("sk-")
                        && !value.starts_with("ghp_"),
                    "Do not include credentials in ACP arguments."
                );
            }
            confirm(engine, &checked["config"])?;
            checked["trust"] = json!(fingerprint(&checked)?);
            monitor::preview(engine, checked)
        }
        "agents_preview" => {
            ensure!(kind(p) != "acp", "Use Check access first.");
            let mut checked = {
                let b = engine.lock();
                if let Some(existing) = b.profiles.iter().find(|v| v["id"] == p["id"]) {
                    ensure!(kind(existing) == kind(p), "Agent does not match.");
                    existing.clone()
                } else {
                    authorized(&b, p)?;
                    let mut candidate = approved_config(p);
                    candidate["custom"] = json!(true);
                    candidate
                }
            };
            checked["enabled"] = json!(true);
            monitor::preview(engine, checked)
        }
        _ => bail!("Unknown agent command."),
    }
}
