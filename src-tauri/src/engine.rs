use crate::{
    harnesses::kind,
    registry::{self, monitor},
};
mod todos;
pub(crate) use todos::TodoChange;
mod watches;
use crate::{board::*, discovery, lifecycle::*, platform, wsl};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{mpsc, Arc, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

fn refresh_pull(p: &Value, row: &Value) -> Result<Value> {
    if p["distro"].is_string() {
        wsl::refresh_pull(p, row)
    } else {
        discovery::refresh_pull(row)
    }
}
pub struct Engine {
    state: Mutex<Board>,
    change: Box<dyn Fn(u64) + Send + Sync>,
    notify: Box<dyn Fn() + Send + Sync>,
    local: mpsc::SyncSender<()>,
    git: mpsc::SyncSender<()>,
    refresh_remote: std::sync::atomic::AtomicBool,
}
impl Engine {
    pub fn start(
        board: Board,
        change: impl Fn(u64) + Send + Sync + 'static,
        notify: impl Fn() + Send + Sync + 'static,
    ) -> Arc<Self> {
        let (local, listen) = mpsc::sync_channel(1);
        let (git, github) = mpsc::sync_channel(1);
        let engine = Arc::new(Self {
            state: Mutex::new(board),
            change: Box::new(change),
            notify: Box::new(notify),
            local,
            git,
            refresh_remote: Default::default(),
        });
        for (remote, queue) in [(false, listen), (true, github)] {
            let weak = Arc::downgrade(&engine);
            thread::spawn(move || {
                let mut watches = watches::Watches::default();
                let mut previous = vec![];
                let mut last_scan = Instant::now();
                let mut next_monitor = Instant::now();
                let mut tick = 0;
                let mut next_poll = Instant::now() + Duration::from_secs(60);
                loop {
                    let forced = match queue.recv_timeout(Duration::from_secs(1)) {
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(_) => false,
                        Ok(_) => true,
                    };
                    let Some(engine) = weak.upgrade() else { break };
                    let run =
                        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
                            if remote {
                                let full = forced || Instant::now() >= next_poll;
                                let result = engine.github(full, refresh_pull, thread::sleep);
                                if full {
                                    next_poll = Instant::now() + Duration::from_secs(60);
                                }
                                return result;
                            }
                            tick += 1;
                            let profiles = engine.lock().profiles.clone();
                            watches.update(&profiles, weak.clone());
                            let files = fingerprint(&profiles);
                            let monitor_due = Instant::now() >= next_monitor
                                || engine
                                    .refresh_remote
                                    .load(std::sync::atomic::Ordering::Acquire);
                            if forced
                                || monitor_due
                                || files != previous
                                || tick >= 15
                                || discovery::rollout::active_changed(last_scan)
                                || engine.due()?
                            {
                                previous = files;
                                tick = 0;
                                last_scan = Instant::now();
                                if monitor_due {
                                    engine.sync()?;
                                    next_monitor = Instant::now() + Duration::from_secs(15);
                                } else {
                                    // A Codex watcher event must not launch unrelated ACP peers.
                                    engine.sync_sources(false)?;
                                }
                                if engine
                                    .refresh_remote
                                    .swap(false, std::sync::atomic::Ordering::AcqRel)
                                {
                                    let _ = engine.git.try_send(());
                                }
                            }
                            Ok(())
                        }));
                    if !matches!(run, Ok(Ok(()))) {
                        let mut b = engine.lock();
                        if remote {
                            b.github = false
                        } else {
                            b.finish_sync(false);
                        }
                        b.sources[if remote { "github" } else { "board" }] = json!(match run {
                            Ok(Err(e)) => e.to_string(),
                            _ => "Sync interrupted. Refresh to retry.".into(),
                        });
                        engine.publish(&mut b);
                    }
                }
            });
        }
        engine.refresh();
        engine
    }
    pub fn lock(&self) -> MutexGuard<'_, Board> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn publish(&self, b: &mut Board) {
        b.revision += 1;
        (self.change)(b.revision);
    }
    fn refresh(&self) {
        self.refresh_remote
            .store(true, std::sync::atomic::Ordering::Release);
        let _ = self.local.try_send(());
    }
    fn due(&self) -> Result<bool> {
        let b = self.lock();
        Ok(b.store.due(now())?.iter().any(|task| {
            // Failed sources retry on file changes, refresh or the regular poll.
            !b.unavailable_profiles.contains(text(&task["instanceId"]))
                && b.settings.visible(task)
                && profile(&b.profiles, &task["instanceId"]).is_ok()
        }))
    }
    fn sync(&self) -> Result<()> {
        self.sync_sources(true)
    }
    fn sync_sources(&self, monitors: bool) -> Result<()> {
        enum Update {
            Codex(Vec<Value>, Option<String>, Value),
            Monitor(Value),
        }
        let (profiles, since, before, drafts, generation) = {
            let mut b = self.lock();
            b.begin_sync();
            (
                b.profiles.clone(),
                b.since(),
                index(b.visible()?),
                b.drafts()?,
                b.monitors.generation,
            )
        };
        let mut errors = vec![];
        // A supplemental lookup for pending Todos can warn even when the
        // main history scan has delivered all chats for the requested dates.
        let mut unavailable = HashSet::new();
        let enabled: Vec<_> = profiles
            .iter()
            .filter(|p| p["enabled"] == true && (monitors || kind(p) == "codex"))
            .collect();
        for batch in enabled.chunks(4) {
            thread::scope(|scope| -> Result<()> {
                let (send, results) = mpsc::channel();
                for &p in batch {
                    let send = send.clone();
                    let drafts = &drafts;
                    let visible = &before;
                    scope.spawn(move || {
                        let result = if kind(p) != "codex" {
                            monitor::sync(self, p, generation).map(Update::Monitor)
                        } else {
                            let mut source = p.clone();
                            let scan = if p["distro"].is_string() {
                                wsl::discover(p, since).map(|rows| {
                                    source["historyAvailable"] =
                                        json!(wsl::indexed_history(p).unwrap_or(false));
                                    (rows, None)
                                })
                            } else {
                                let ids = drafts::discovery_ids(drafts, visible, p, since);
                                discovery::discover(p, since, &ids)
                            };
                            scan.map(|(rows, warning)| {
                                let report = monitor::codex_report(
                                    &source,
                                    rows.is_empty(),
                                    warning.as_deref(),
                                );
                                Update::Codex(rows, warning, report)
                            })
                        };
                        let _ = send.send((p, result));
                    });
                }
                drop(send);
                for (p, result) in results {
                    let mut b = self.lock();
                    if b.profiles != profiles || b.monitors.generation != generation {
                        break;
                    }
                    b.scanned_running.remove(text(&p["id"]));
                    let key = text(&p["id"]);
                    let report = match &result {
                        Ok(Update::Codex(_, _, report) | Update::Monitor(report)) => report.clone(),
                        Err(error) => monitor::failure(p, error),
                    };
                    b.sources[key] = report["health"]["error"].clone();
                    b.monitors.reports.insert(key.to_owned(), report);
                    match result {
                        Ok(Update::Monitor(_)) => {
                            b.last_sync = json!(chrono::Utc::now().to_rfc3339());
                            self.publish(&mut b);
                        }
                        Ok(Update::Codex(rows, warning, _)) => {
                            if let Some(message) = warning {
                                errors.push(format!("{}: {message}", text(&p["name"])));
                            }
                            let running = rows
                                .iter()
                                .filter(|row| {
                                    matches!(
                                        text(&row["codexStatus"]),
                                        "Codex running" | "Last recorded turn is in progress"
                                    )
                                })
                                .map(|row| text(&row["threadId"]).to_owned())
                                .collect();
                            let result = b.merge(p, rows, &before)?;
                            b.scanned_running.insert(text(&p["id"]).to_owned(), running);
                            for id in result.checks {
                                b.schedule_pull(id, Instant::now());
                            }
                            b.last_sync = json!(chrono::Utc::now().to_rfc3339());
                            self.publish(&mut b);
                            drop(b);
                            if result.notify {
                                (self.notify)()
                            }
                        }
                        Err(e) => {
                            unavailable.insert(text(&p["id"]).to_owned());
                            if kind(p) == "codex" {
                                errors.push(format!("{}: {e}", text(&p["name"])));
                            }
                        }
                    }
                }
                Ok(())
            })?;
        }
        let mut b = self.lock();
        b.finish_sync(
            !profiles
                .iter()
                .any(|p| kind(p) == "codex" && unavailable.contains(text(&p["id"]))),
        );
        b.sources["board"] = Value::Null;
        if b.profiles == profiles && b.monitors.generation == generation {
            if !monitors {
                unavailable.extend(
                    profiles
                        .iter()
                        .filter(|p| {
                            kind(p) != "codex" && b.unavailable_profiles.contains(text(&p["id"]))
                        })
                        .map(|p| text(&p["id"]).to_owned()),
                );
            }
            b.unavailable_profiles = unavailable;
            b.sources["codex"] = if errors.is_empty() {
                Value::Null
            } else {
                json!(errors.join(" "))
            };
        }
        self.publish(&mut b);
        Ok(())
    }
    fn github(
        &self,
        full: bool,
        mut refresh: impl FnMut(&Value, &Value) -> Result<Value>,
        mut sleep: impl FnMut(Duration),
    ) -> Result<()> {
        let (rows, profiles, due) = {
            let mut b = self.lock();
            let due = b.take_pull_checks(Instant::now(), full);
            if !full && due.is_empty() {
                return Ok(());
            }
            b.github = true;
            (b.visible()?, b.profiles.clone(), due)
        };
        let key = |t: &Value| {
            format!(
                "{}:{}:{}",
                t["environmentId"].as_str().unwrap_or("local"),
                discovery::repo_key(&t["repo"]),
                text(&t["branch"])
            )
        };
        let mut counts = HashMap::new();
        for t in &rows {
            *counts.entry(key(t)).or_insert(0) += 1;
        }
        let mut pending = Vec::new();
        for old in rows {
            if (!full && !due.contains(text(&old["id"])))
                || old["pullState"] == "merged"
                || (old["pull"].is_null()
                    && (old["repo"].is_null()
                        || old["branch"].is_null()
                        || counts[&key(&old)] != 1))
            {
                continue;
            }
            if let Ok(p) = profile(&profiles, &old["instanceId"]) {
                pending.push((p, old));
            }
        }
        let mut error = Value::Null;
        // Share each backoff across failed tasks so other pulls can update immediately.
        let mut delays = [1, 2, 4].into_iter();
        while !pending.is_empty() {
            let delay = delays.next();
            for (p, old) in std::mem::take(&mut pending) {
                let result = refresh(p, &old);
                let mut b = self.lock();
                let current = b.find(text(&old["id"]))?;
                if ["revision", "pull", "repo", "branch"]
                    .iter()
                    .any(|k| current[*k] != old[*k])
                    || profile(&b.profiles, &current["instanceId"]).is_err()
                {
                    continue;
                }
                let patch = match result {
                    Ok(patch) => patch,
                    Err(_) if delay.is_some() => {
                        pending.push((p, old));
                        continue;
                    }
                    Err(e) => {
                        error = json!(format!("GitHub sync failed. Check gh auth status. {e}"));
                        json!({"githubError":true})
                    }
                };
                let mut t = current.clone();
                extend(&mut t, patch);
                pull_change(&mut t, &current, &b.settings, now());
                if t != current {
                    b.write(&current, t)?;
                    self.publish(&mut b)
                }
            }
            if !pending.is_empty() {
                if let Some(seconds) = delay {
                    sleep(Duration::from_secs(seconds));
                }
            }
        }
        let mut b = self.lock();
        b.github = false;
        if full || !error.is_null() {
            b.sources["github"] = error;
        }
        self.publish(&mut b);
        Ok(())
    }
    pub fn execute(self: &Arc<Self>, action: &str, input: Input) -> Result<Value> {
        let v = input.body;
        if action == "agents_reconnect" {
            let mut b = self.lock();
            let id = field(&v["id"], 128)?;
            enabled_profile(&b.profiles, &v["id"])?;
            b.monitors.reports.remove(id);
            self.refresh();
            return Ok(json!({"refreshing":true}));
        }
        if action.starts_with("agents_") {
            return registry::command(self, action, &v);
        }
        if action == "todo" {
            return self.todo(serde_json::from_value::<TodoChange>(v)?, &todos::DESKTOP);
        }
        let mut b = self.lock();
        let id = input.id.as_deref().unwrap_or_default();
        let mut reply = None;
        match action {
            "board" => return b.snapshot(),
            "todo_skills" => {
                let p = profile(&b.profiles, &v["instanceId"])?.clone();
                ensure!(p["distro"].is_null(), "Choose a local instance.");
                let cwd = field(&v["cwd"], 4096)?;
                let browsed = v["browsed"] == true;
                if browsed {
                    todos::check_folder(&b, field(&v["id"], 36)?, &p, cwd)?;
                }
                drop(b);
                return Ok(json!(platform::skills(&p, cwd, browsed)?));
            }
            "todo_detail" => {
                let draft = drafts::Draft::find(&b, field(&v["id"], 36)?)?;
                return Ok(json!({"prompt":draft.prompt(&b)?,"skills":draft.skills}));
            }
            "briefing_settings" => crate::briefing::configure(&b, serde_json::from_value(v)?)?,
            "mcp_settings" => crate::mcp::configure(&b, serde_json::from_value(v)?)?,
            "briefing_history" => return crate::briefing::history(&b, text(&v["project"])),
            "briefing_models" => return crate::briefing::models(&b, serde_json::from_value(v)?),
            "briefing_groups" => return crate::briefing::regroup(&b, serde_json::from_value(v)?),
            "briefing_generate" => {
                drop(b);
                return crate::briefing::generate(self, serde_json::from_value(v)?);
            }
            "preferences" => return b.store.preferences(),
            "save_preferences" => return b.store.update_preferences(&v),
            "column_layout" => return b.layout(&v).inspect(|_| self.publish(&mut b)),
            "columns" => {
                let changes = b.change_columns(serde_json::from_value(v)?)?;
                for id in changes.checks {
                    b.schedule_pull(id, Instant::now());
                }
                self.publish(&mut b);
                let mut snapshot = b.snapshot()?;
                if let Some(ids) = changes.moved_task_ids {
                    snapshot["movedTaskIds"] = json!(ids);
                }
                return Ok(snapshot);
            }
            "tag" => b.change_tag(serde_json::from_value(v)?)?,
            "settings" => {
                let show = b.settings.show_generated;
                b.configure(&v["autoResolve"])?;
                if show != b.settings.show_generated {
                    b.queue_history();
                    self.refresh();
                }
            }
            "instances" => {
                ensure!(
                    b.active_handoffs.is_empty(),
                    "Conflict: wait for Todo handoff to finish before changing instances."
                );
                registry::save(&mut b, &v)?;
                b.queue_history();
                reply = Some(json!({"instances":b.monitors.instances(&b.profiles)}));
                self.refresh();
            }
            "history_more" => {
                b.load_more_history(v.get("since").map(|date| field(date, 10)).transpose()?)?;
                self.refresh();
            }
            "refresh" => {
                self.refresh();
                return Ok(json!({"refreshing":true}));
            }
            "open_codex" => {
                let url = field(&v["url"], 32768)?;
                if let Some(launch) = platform::agent_chat::resolve(&b, url)? {
                    drop(b);
                    return launch.open();
                }
                let profiles = b.profiles.clone();
                drop(b);
                return platform::open(&profiles, url);
            }
            "browse_folder" => {
                let id = field(&v["id"], 36)?;
                let p = profile(&b.profiles, &json!(input.instance_id))?.clone();
                ensure!(p["distro"].is_null(), "Choose a local instance.");
                drop(b);
                let Some(path) = rfd::FileDialog::new()
                    .set_title("Choose a task folder")
                    .pick_folder()
                else {
                    return Ok(Value::Null);
                };
                ensure!(
                    path.is_absolute() && path.is_dir(),
                    "Choose an existing folder."
                );
                let cwd = path.to_str().context("Unsupported folder name.")?;
                ensure!(
                    cwd.encode_utf16().count() <= 4096,
                    "Folder path is too long."
                );
                self.lock().picked_folder = Some(drafts::PickedFolder::new(id, &p, cwd));
                return Ok(json!(cwd));
            }
            "projects" | "project_terminal" => {
                let instance = input
                    .instance_id
                    .map(Value::String)
                    .context("Choose a Codex instance.")?;
                let p = profile(&b.profiles, &instance)?.clone();
                drop(b);
                let mut projects = if p["distro"].is_string() {
                    wsl::projects(&p)?
                } else {
                    platform::projects(&p)?
                };
                if action == "project_terminal" {
                    let path = field(&v["path"], 4096)?;
                    ensure!(
                        projects
                            .as_array()
                            .is_some_and(|items| items.iter().any(|item| item["path"] == path)),
                        "Refresh saved projects and choose an existing folder."
                    );
                    return if p["distro"].is_string() {
                        wsl::terminal(&p, path)
                    } else {
                        platform::terminal(&p, path)
                    };
                }
                for item in projects.as_array_mut().context("Invalid projects")? {
                    item["environmentId"] = json!(environment(&p));
                    if p["distro"].is_string() {
                        item["projectOpenUrl"] = Value::Null;
                    }
                }
                return Ok(projects);
            }
            "conversation" | "open_terminal" => {
                let row = b.find(id)?;
                if kind(&row) != "codex" {
                    ensure!(
                        action == "conversation",
                        "Only Codex supports terminal links."
                    );
                    // A paused profile retains its local cache. Removal revokes access.
                    let p = b
                        .profiles
                        .iter()
                        .find(|p| p["id"] == row["instanceId"])
                        .context("This profile was removed. Add it again to read history.")?;
                    return monitor::conversation(&b, &row, p, input.before.as_deref());
                }
                let p = profile(&b.profiles, &row["instanceId"])?.clone();
                drop(b);
                if action == "open_terminal" {
                    let terminal = if p["distro"].is_string() {
                        wsl::terminal
                    } else {
                        platform::terminal
                    };
                    return terminal(
                        &p,
                        row["cwd"]
                            .as_str()
                            .or(row["projectFolder"].as_str())
                            .context("Conflict: no working directory")?,
                    );
                }
                let thread = row["threadId"]
                    .as_str()
                    .context("No conversation attached.")?;
                ensure!(
                    input.before.as_ref().is_none_or(|s| s.len() <= 2048),
                    "Invalid cursor"
                );
                let conversation = if p["distro"].is_string() {
                    wsl::conversation
                } else {
                    discovery::conversation
                };
                let mut value = conversation(&p, thread, input.before.as_deref())?;
                extend(
                    &mut value,
                    json!({"title":row["customTitle"].as_str().or(row["title"].as_str()),"project":row["project"],"instance":p["name"],"openUrl":platform::chat_link(&p,thread)}),
                );
                return Ok(value);
            }
            _ => {
                let mut old = b.find(id)?;
                let mut t = old.clone();
                if action != "note"
                    && (kind(&t) == "codex" || !matches!(action, "rename" | "done" | "later"))
                {
                    enabled_profile(&b.profiles, &t["instanceId"])?;
                }
                match action {
                    "note" => {
                        let note = v["note"].as_str().context("Expected text.")?;
                        ensure!(
                            note.encode_utf16().count() <= 4000,
                            "Notes must be at most 4000 characters."
                        );
                        t["note"] = json!(note.trim());
                    }
                    "rename" => {
                        t["customTitle"] = json!(field(&v["title"], 240)?.trim());
                    }
                    "done" | "later" => {
                        let value = v[action].as_bool().context("Expected boolean")?;
                        let to = match (action, value, v.get("columnId")) {
                            ("later", true, Some(id)) => {
                                let id = id.as_str().context("Invalid column.")?;
                                ensure!(
                                    crate::columns::custom_id(id)
                                        && b.columns()?.iter().any(|c| c.id == id),
                                    "Column was not found."
                                );
                                id
                            }
                            ("later", true, _) => "later",
                            ("done", true, _) => "resolved",
                            _ => "open",
                        };
                        crate::columns::place(&mut t, to);
                    }
                    "auto_resolve" => {
                        let enabled = v.get("enabled").context("Choose On, Off or default")?;
                        ensure!(
                            enabled.is_boolean() || enabled.is_null(),
                            "Invalid auto-resolve preference"
                        );
                        t["autoResolveOverride"] = enabled.clone();
                        if !b.settings.enabled_for(&t) && t["autoResolve"]["state"] == "pending" {
                            cancel(&mut t)
                        }
                    }
                    "cancel_auto_resolve" => {
                        ensure!(
                            t["autoResolve"]["turnId"] == field(&v["turnId"], 2048)?
                                && matches!(
                                    t["autoResolve"]["state"].as_str(),
                                    Some("pending" | "resolved")
                                ),
                            "Conflict: this countdown is no longer available."
                        );
                        cancel(&mut t);
                        t["reopened"] = json!(true);
                    }
                    "pull" => {
                        let url = v.get("url").context("Choose a pull request")?;
                        if url.is_null() {
                            clear_pull(&mut t);
                            self.refresh();
                        } else {
                            let pull = discovery::parse_pull(field(url, 4096)?)
                                .context("Enter a GitHub pull request URL.")?;
                            let p = profile(&b.profiles, &old["instanceId"])?.clone();
                            drop(b);
                            let patch = refresh_pull(&p, &json!({"pull":pull})).context(
                                "Could not verify the PR. Check the link and GitHub access.",
                            )?;
                            b = self.lock();
                            let latest = b.find(id)?;
                            profile(&b.profiles, &latest["instanceId"])?;
                            ensure!(
                                latest["revision"] == old["revision"]
                                    && latest["pull"] == old["pull"],
                                "Conflict: task changed during verification."
                            );
                            old = latest;
                            t = old.clone();
                            clear_pull(&mut t);
                            t["pull"] = pull;
                            t["linkSource"] = json!("manual");
                            extend(&mut t, patch);
                            pull_change(&mut t, &old, &b.settings, now());
                        }
                    }
                    _ => anyhow::bail!("Unknown command"),
                }
                record_edit(&mut t, matches!(action, "note" | "rename"));
                if b.write(&old, t)? && action != "pull" {
                    b.schedule_pull(text(&old["id"]).to_owned(), Instant::now());
                }
            }
        }
        self.publish(&mut b);
        match reply {
            Some(value) => Ok(value),
            None => b.snapshot(),
        }
    }
}

fn fingerprint(profiles: &[Value]) -> Vec<(std::path::PathBuf, std::time::SystemTime)> {
    let mut files = vec![];
    for p in profiles
        .iter()
        .filter(|p| kind(p) == "codex" && p["enabled"] == true && p["distro"].is_null())
    {
        if let Ok(entries) = std::fs::read_dir(text(&p["home"])) {
            for file in entries.flatten() {
                let name = file.file_name();
                let name = name.to_string_lossy();
                if watches::relevant(&file.path())
                    && (name.ends_with(".sqlite")
                        || name.ends_with(".sqlite-wal")
                        || name == "session_index.jsonl")
                {
                    if let Ok(time) = file.metadata().and_then(|m| m.modified()) {
                        files.push((file.path(), time))
                    }
                }
            }
        }
    }
    files.sort();
    files
}
#[cfg(test)]
mod tests;

#[cfg(test)]
mod monitor_tests;
