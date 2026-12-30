pub(crate) mod briefing;
pub(crate) mod drafts;
use crate::{discovery, lifecycle::*, platform, storage::Store};
use anyhow::{ensure, Context, Result};
use chrono::{Days, Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
pub fn now() -> i64 {
    Local::now().timestamp_millis()
}
pub fn extend(row: &mut Value, fields: Value) {
    if let (Some(map), Value::Object(fields)) = (row.as_object_mut(), fields) {
        map.extend(fields);
    }
}
// Older rows only have the shared edit revision.
fn lifecycle_revision(task: &Value) -> u64 {
    task["lifecycleRevision"]
        .as_u64()
        .or_else(|| task["revision"].as_u64())
        .unwrap_or_default()
}

pub fn record_edit(task: &mut Value, metadata_only: bool) {
    let next = task["revision"]
        .as_u64()
        .unwrap_or_default()
        .saturating_add(1);
    task["lifecycleRevision"] = json!(if metadata_only {
        lifecycle_revision(task)
    } else {
        next
    });
    task["revision"] = json!(next);
}

pub fn enabled_profile<'a>(profiles: &'a [Value], id: &Value) -> Result<&'a Value> {
    profiles
        .iter()
        .find(|p| p["id"] == *id && p["enabled"] == true)
        .context("Choose an enabled profile.")
}

// Privileged operations, Todo handoff, briefing and MCP are Codex-only.
pub fn profile<'a>(profiles: &'a [Value], id: &Value) -> Result<&'a Value> {
    profiles
        .iter()
        .find(|p| p["id"] == *id && p["enabled"] == true)
        .filter(|p| crate::harnesses::kind(p) == "codex")
        .context("Choose an enabled Codex instance.")
}
pub fn environment(profile: &Value) -> String {
    profile["distro"]
        .as_str()
        .map(|d| format!("wsl:{d}"))
        .unwrap_or_else(|| "local".into())
}
pub fn field(v: &Value, max: usize) -> Result<&str> {
    let value = v.as_str().context("Expected text")?;
    ensure!(
        !value.trim().is_empty() && value.encode_utf16().count() <= max && !value.contains('\0'),
        "Missing or oversized text"
    );
    Ok(value)
}
#[derive(Default)]
pub struct MergeResult {
    pub notify: bool,
    pub checks: Vec<String>,
}

const MAX_HISTORY_DAYS: u64 = 365;

// The local worker reads one window at a time. A new request switches Reading
// back to Queued, so the older scan cannot finish the new request.
#[derive(PartialEq)]
enum History {
    Queued,
    Reading,
    Failed,
    Ready,
}

pub struct Board {
    pub store: Store,
    pub(crate) tag_cache: std::cell::OnceCell<Vec<crate::tags::SnapshotTag>>,
    pub profiles: Vec<Value>,
    pub(crate) monitors: crate::registry::Monitors,
    // In-flight work is process-local. Durable draft states are always safe
    // to show again after a crash or a failed final SQLite write.
    pub(crate) picked_folder: Option<drafts::PickedFolder>,
    pub(crate) active_handoffs: HashMap<String, Uuid>,
    pub settings: Settings,
    pub revision: u64,
    pub days: u64,
    history: History,
    pub last_sync: Value,
    // Process-local evidence only. A cached task can outlive its thread.
    pub(crate) scanned_running: HashMap<String, HashSet<String>>,
    pub(crate) unavailable_profiles: HashSet<String>,
    pub sources: Value,
    pub syncing: bool,
    pub github: bool,
    pull_checks: HashMap<String, Instant>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    revision: u64,
    server_now: i64,
    history_since: i64,
    history_status: Option<String>,
    loaded_days: u64,
    has_more: bool,
    last_sync: Value,
    refreshing: bool,
    github_refreshing: bool,
    sources: Value,
    poll_seconds: u32,
    column_layout: Value,
    columns: Vec<crate::columns::Column>,
    #[serde(skip_serializing_if = "Option::is_none")]
    moved_task_ids: Option<Vec<String>>,
    instances: Value,
    auto_resolve: Settings,
    briefing: crate::briefing::Settings,
    #[serde(default)]
    mcp: Value,
    tags: Vec<crate::tags::SnapshotTag>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    drafts: Vec<Value>,
    tasks: Vec<Value>,
}
pub(crate) fn repository_name(task: &Value) -> Option<String> {
    let repo = task["repo"].as_object()?;
    Some(format!("{}/{}", text(&repo["owner"]), text(&repo["name"])))
}
pub(crate) fn public_pull(p: &Value) -> Value {
    if p.is_null() {
        return Value::Null;
    }
    json!({"url":discovery::pull_url(p),"number":p["number"],"repository":format!("{}/{}",text(&p["owner"]),text(&p["name"]))})
}
fn links(t: &mut Value, p: &Value) {
    t["openUrl"] = t["threadId"]
        .as_str()
        .map(|id| platform::chat_link(p, id))
        .unwrap_or_default();
    t["projectOpenUrl"] = ["mainProjectFolder", "projectFolder", "cwd"]
        .iter()
        .find_map(|k| t[*k].as_str())
        .map(|path| platform::project_link(p, path))
        .unwrap_or_default();
}
fn activity_status(t: &Value) -> Value {
    json!([
        t["codexStatus"],
        t["sourceStatus"],
        t["pullState"],
        t["later"] == true,
        t["columnId"],
        t["manualDone"] == true,
        t["autoResolve"]["state"] == "resolved"
    ])
}
impl Board {
    pub fn new(store: Store) -> Result<Self> {
        let profiles = platform::profiles(store.instances()?)?;
        let saved = store.setting("settings")?;
        let settings = if saved.is_null() {
            Settings::default()
        } else {
            Settings::parse(&saved["autoResolve"])?
        };
        for mut task in store.tasks()? {
            if task["linkSource"] == "chat" {
                let mut items = task["pullSuggestions"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                if task["pull"].is_object() && !items.contains(&task["pull"]) {
                    items.push(task["pull"].clone())
                }
                items.retain(|pull| {
                    task["repo"].is_null()
                        || discovery::repo_key(pull) == discovery::repo_key(&task["repo"])
                });
                task["pullSuggestions"] = json!(items);
                clear_pull(&mut task);
                store.put(&task)?;
            }
        }
        Ok(Self {
            monitors: Default::default(),
            picked_folder: None,
            active_handoffs: HashMap::new(),
            store,
            profiles,
            settings,
            revision: 0,
            days: 0,
            history: History::Queued,
            last_sync: Value::Null,
            scanned_running: HashMap::new(),
            unavailable_profiles: HashSet::new(),
            sources: json!({}),
            syncing: false,
            github: false,
            pull_checks: HashMap::new(),
            tag_cache: Default::default(),
        })
    }
    pub fn since(&self) -> i64 {
        Self::day_start(Local::now().date_naive() - Days::new(self.days)) / 1000
    }
    pub fn queue_history(&mut self) {
        self.history = History::Queued;
    }
    pub fn begin_sync(&mut self) {
        self.syncing = true;
        if self.history == History::Queued {
            self.history = History::Reading;
        }
    }
    pub fn finish_sync(&mut self, success: bool) {
        self.syncing = false;
        if self.history != History::Queued {
            self.history = if success {
                History::Ready
            } else {
                History::Failed
            };
        }
    }
    pub fn load_more_history(&mut self, start: Option<&str>) -> Result<()> {
        let today = Local::now().date_naive();
        let days = if let Some(start) = start {
            let date = start
                .parse::<chrono::NaiveDate>()
                .context("Invalid history date.")?;
            let offset = (today - date).num_days();
            ensure!(
                date.to_string() == start && (0..=MAX_HISTORY_DAYS as i64).contains(&offset),
                "Choose a history date within the previous {MAX_HISTORY_DAYS} days or today."
            );
            offset as u64
        } else {
            (self.days + 7).min(MAX_HISTORY_DAYS)
        };
        // Expanding or retrying discovery must never change a cached card's column.
        self.days = self.days.max(days);
        self.queue_history();
        Ok(())
    }
    pub(crate) fn day_start(date: chrono::NaiveDate) -> i64 {
        (0..24)
            .find_map(|h| {
                Local
                    .from_local_datetime(&date.and_hms_opt(h, 0, 0)?)
                    .earliest()
            })
            .map(|d| d.timestamp_millis())
            .unwrap_or_default()
    }
    pub fn visible(&self) -> Result<Vec<Value>> {
        let since = self.since();
        Ok(self
            .store
            .board_candidates(since)?
            .into_iter()
            .filter(|t| {
                (self.task_column(t) != "resolved"
                    || crate::storage::visible_at(t).is_some_and(|at| at >= since as f64))
                    && self.settings.visible(t)
                    && (crate::harnesses::kind(t) != "codex"
                        || t["instanceId"].is_null()
                        || profile(&self.profiles, &t["instanceId"]).is_ok())
            })
            .collect())
    }
    // A child can arrive in a later refresh or only after loading more history.
    // Resolve private native IDs against this snapshot, never against hidden
    // tasks, another environment or a previous home with the same profile ID.
    fn creation_links(&self, tasks: &mut [Value]) {
        let mut sessions = HashMap::new();
        for (index, task) in tasks.iter().enumerate() {
            let Ok(p) = profile(&self.profiles, &task["instanceId"]) else {
                continue;
            };
            let Some(thread) = task["threadId"].as_str() else {
                continue;
            };
            if task["environmentId"] != environment(p)
                || briefing::source_key(p).is_some_and(|key| task["briefingSource"] != key)
                || !task["attachedParentId"].is_null()
            {
                continue;
            }
            sessions.insert((text(&task["instanceId"]), thread), index);
        }
        let mut creators = HashMap::new();
        for (&(instance, _), &parent) in &sessions {
            let Some(ids) = tasks[parent]["createdThreadIds"].as_array() else {
                continue;
            };
            for thread in ids.iter().filter_map(Value::as_str) {
                if let Some(&child) = sessions.get(&(instance, thread)) {
                    if parent != child {
                        creators
                            .entry(child)
                            .and_modify(|id| {
                                if *id != Some(parent) {
                                    *id = None
                                }
                            })
                            .or_insert(Some(parent));
                    }
                }
            }
        }
        for (child, parent) in creators {
            if let Some(parent) = parent {
                tasks[child]["createdByTaskId"] = tasks[parent]["id"].clone();
            }
        }
    }
    pub fn snapshot(&self) -> Result<Value> {
        let mut tasks = self.visible()?;
        self.creation_links(&mut tasks);
        let tags = self.tags()?;
        for t in &mut tasks {
            if !t["tagIds"].is_array() {
                t["tagIds"] = json!([]);
            }
            if t["note"].is_null() {
                t["note"] = json!("");
            }
            if crate::harnesses::kind(t) == "codex" {
                if let Ok(p) = profile(&self.profiles, &t["instanceId"]) {
                    links(t, p);
                    t["harness"] = json!("codex");
                    t["sourceStatus"] = json!(crate::registry::monitor::codex_status(t));
                }
            } else {
                if !t["transcriptRevision"].is_u64() {
                    t["transcriptRevision"] = json!(0);
                }
                if let Some(p) = enabled_profile(&self.profiles, &t["instanceId"])
                    .ok()
                    .filter(|p| {
                        crate::harnesses::kind(p) == crate::harnesses::kind(t)
                            && environment(p) == t["environmentId"]
                    })
                {
                    t["openUrl"] = platform::agent_chat::link(self, p, t);
                    if t["openUrl"].is_string() {
                        if let Some((_, url)) = platform::agent_chat::desktop_link(t) {
                            t["chatLink"] = json!(url);
                        }
                    }
                } else {
                    t["openUrl"] = Value::Null;
                    t["sourceStatus"] = json!("stale");
                    t["attentionReason"] = Value::Null;
                }
            }
            if self.unavailable_profiles.contains(text(&t["instanceId"]))
                && t["sourceStatus"].is_string()
            {
                t["sourceStatus"] = json!("stale");
            }
            if !t["customTitle"].is_null() {
                t["title"] = t["customTitle"].clone();
                t["titlePending"] = json!(false)
            }
            // A warning can change statusChangedAt after resolution. Initial
            // placement in Resolved has no resolution event of its own.
            if self.task_column(t) == "resolved" {
                if let Some(at) = t["resolutionEvents"]
                    .as_array()
                    .and_then(|events| events.last())
                    .filter(|event| event["event"] != "reopened")
                    .and_then(|event| event["at"].as_i64())
                {
                    t["resolvedAt"] = json!(at as f64 / 1000.);
                }
            }
            t["resolvePulls"] = json!(self.settings.resolve_pulls && t["codexGenerated"] != true);
            t["autoResolveEnabled"] = json!(self.settings.enabled_for(t));
            if let Some(name) = repository_name(t) {
                let url = format!("https://{}/{}", text(&t["repo"]["host"]), name);
                t["repository"] = json!(name);
                t["repositoryUrl"] = json!(url);
            }
            t["pull"] = public_pull(&t["pull"]);
            t["pullSuggestions"] = Value::Array(
                t["pullSuggestions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(public_pull)
                    .collect(),
            );
            for k in [
                "repo",
                "threadId",
                "createdThreadIds",
                "revision",
                "lifecycleRevision",
                "reply",
                "prompt",
                "skills",
                "resolutionEvents",
                "briefingSource",
                "generatedOrigin",
            ] {
                t.as_object_mut().unwrap().remove(k);
            }
        }
        Ok(serde_json::to_value(Snapshot {
            revision: self.revision,
            server_now: now(),
            history_since: self.since(),
            loaded_days: self.days,
            has_more: self.days < MAX_HISTORY_DAYS,
            history_status: match self.history {
                History::Queued | History::Reading => Some("loading".into()),
                History::Failed => Some("failed".into()),
                History::Ready => None,
            },
            last_sync: self.last_sync.clone(),
            refreshing: self.syncing,
            github_refreshing: self.github,
            sources: self.sources.clone(),
            poll_seconds: 60,
            columns: self.columns()?,
            moved_task_ids: None,
            column_layout: self.store.setting("column-layout")?,
            instances: self.monitors.instances(&self.profiles),
            auto_resolve: self.settings.clone(),
            briefing: crate::briefing::settings(self)?,
            mcp: crate::mcp::snapshot(self)?,
            tags,
            drafts: self.draft_snapshot()?,
            tasks,
        })?)
    }
    pub fn find(&self, id: &str) -> Result<Value> {
        if let Some(row) = self.store.row(id)? {
            return Ok(row);
        }
        for (i, p) in self.profiles.iter().enumerate() {
            let prefix = format!("{}-", text(&p["id"]));
            if let Some(thread) = id.strip_prefix(&prefix).or_else(|| (i == 0).then_some(id)) {
                if let Some(local) = self
                    .store
                    .task_id(&environment(p), text(&p["id"]), thread)?
                {
                    if let Some(row) = self.store.row(&local)? {
                        return Ok(row);
                    }
                }
            }
        }
        anyhow::bail!("Task was not found.")
    }
    pub fn schedule_pull(&mut self, id: String, at: Instant) {
        self.pull_checks.insert(id, at + Duration::from_secs(2));
    }
    pub fn take_pull_checks(&mut self, at: Instant, full: bool) -> HashSet<String> {
        if full {
            self.pull_checks.clear();
            return HashSet::new();
        }
        self.pull_checks
            .extract_if(|_, deadline| *deadline <= at)
            .map(|(id, _)| id)
            .collect()
    }
    pub fn write(&self, old: &Value, mut t: Value) -> Result<bool> {
        if old == &t {
            return Ok(false);
        }
        let activity_changed = !old.is_null() && activity_status(old) != activity_status(&t);
        // Discovery can clear a GitHub warning on every scan. That changes the
        // displayed status, but should not trigger another check by itself.
        let warning_changed = old["match"] != t["match"]
            || (old["githubError"] == true) != (t["githubError"] == true);
        if !old.is_null() && (activity_changed || warning_changed) {
            let at = now();
            t["statusChangedAt"] = json!(at as f64 / 1000.);
            self.record_resolution(old, &mut t, at);
        }
        self.store.put(&t)?;
        Ok(t["pullState"] != "merged"
            && (activity_changed || old["pull"] != t["pull"])
            && (!t["pull"].is_null() || (!t["repo"].is_null() && !t["branch"].is_null())))
    }
    pub fn merge(
        &self,
        p: &Value,
        incoming: Vec<Value>,
        before: &HashMap<String, Value>,
    ) -> Result<MergeResult> {
        let mut result = MergeResult::default();
        let pending = self.drafts()?;
        // A fresh creation can be discovered before the helper returns its ID.
        // A slow launch must not delay changes to known cards. Defer only
        // sessions we cannot yet distinguish from a newly created thread.
        let awaiting_id = pending.iter().any(|d| {
            d.instance_id == p["id"]
                && d.thread_id.is_none()
                && self.active_handoffs.contains_key(&d.id)
        });
        let target = std::cell::LazyCell::new(|| drafts::destination(p));
        // A temporary profile change can leave the same home readable. Don't
        // give a pending chat a different owner before its target is restored.
        let reserved: HashSet<_> = pending
            .iter()
            .filter(|d| {
                d.thread_id.is_some()
                    && d.status != drafts::Status::Review
                    && d.instance_id == p["id"]
                    && d.target != *target
            })
            .filter_map(|d| d.thread_id.as_deref())
            .collect();
        let linked: HashMap<_, _> = pending
            .iter()
            .filter(|d| {
                d.thread_id.is_some()
                    && d.status != drafts::Status::Review
                    && d.instance_id == p["id"]
                    && d.target == *target
            })
            .filter_map(|d| Some((d.thread_id.as_deref()?, d)))
            .collect();
        let tx = self.store.db.unchecked_transaction()?;
        let today = Self::day_start(Local::now().date_naive()) / 1000;
        let since = self.since() as f64;
        let mut ids = HashMap::new();
        for row in &incoming {
            let thread = text(&row["threadId"]);
            let known = self
                .store
                .task_id(&environment(p), text(&p["id"]), thread)?;
            if known.is_none()
                && (reserved.contains(thread) || (awaiting_id && !linked.contains_key(thread)))
            {
                continue;
            }
            let local = known
                .or_else(|| {
                    linked
                        .get(thread)
                        .filter(|d| d.status != drafts::Status::Created)
                        .map(|d| d.id.clone())
                })
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            ids.insert(format!("{}-{thread}", text(&p["id"])), local);
        }
        for mut patch in incoming {
            let started = discovery::started(&patch);
            // These fields belong to JAB, never to discovery records.
            let fields = patch.as_object_mut().context("Invalid task")?;
            let unnamed = fields.remove("unnamedThread") == Some(Value::Bool(true))
                || fields.get("titlePending") == Some(&Value::Bool(true));
            for key in [
                "revision",
                "lifecycleRevision",
                "createdByTaskId",
                "todoAutoTitle",
                "hasFirstUserMessage",
                "hasLocalActivity",
                "unverifiedEmpty",
                "todoLinkedAt",
                "tagIds",
                "columnId",
                "later",
                "resolutionEvents",
                "briefingSource",
            ] {
                fields.remove(key);
            }
            patch["instanceId"] = p["id"].clone();
            patch["environmentId"] = json!(environment(p));
            let Some(id) = ids.get(&format!("{}-{}", text(&p["id"]), text(&patch["threadId"])))
            else {
                continue;
            };
            // Several sessions may refer to one local task. Only the latest session
            // supplies the display fields for this batch. Never drop manual fields.
            let old = self.store.row(id)?.unwrap_or_default();
            // A partial history read must not undo a detected takeover.
            if old["threadId"] == patch["threadId"]
                && old["generatedOrigin"] == true
                && old["codexGenerated"] == false
                && patch["generatedOrigin"] == true
            {
                patch["codexGenerated"] = json!(false);
            }
            if !self.settings.visible(&patch) {
                continue;
            }
            if (old["instanceId"] != patch["instanceId"] || old["threadId"] != patch["threadId"])
                && old["updatedAt"].as_f64() > patch["updatedAt"].as_f64()
            {
                continue;
            }
            // An unnamed thread's discovery title may be a long copy of
            // the prompt. Keep our bounded preview (or a name already seen)
            // until Codex supplies an explicit name for this session.
            if unnamed
                && old["todoAutoTitle"] == true
                && old["threadId"] == patch["threadId"]
                && old["instanceId"] == patch["instanceId"]
            {
                patch["title"] = old["title"].clone();
                patch["titlePending"] = json!(false);
            }
            if let Some(draft) = linked.get(text(&patch["threadId"])) {
                if self.active_handoffs.contains_key(&draft.id) || !started {
                    continue;
                }
                if draft.status == drafts::Status::Created {
                    // This turn started outside JAB. Keep the unsent prompt
                    // and give the independently started chat its own card.
                    let mut unsent = drafts::Draft::find(self, &draft.id)?;
                    unsent.thread_id = None;
                    unsent.status = drafts::Status::Draft;
                    unsent.error = Some(
                        "The chat was used before JAB sent your prompt. Your Todo is still saved."
                            .into(),
                    );
                    unsent.persist(self)?;
                } else if draft.status == drafts::Status::Uncertain || &draft.id != id {
                    // Activity proves the chat exists, not that our prompt
                    // arrived. Never attach a private note on that basis.
                    if old.is_null() {
                        patch["todoLinkedAt"] = json!(now() / 1000);
                    }
                    let mut copy = drafts::Draft::find(self, &draft.id)?;
                    copy.status = drafts::Status::Review;
                    copy.error = None;
                    copy.persist(self)?;
                } else {
                    patch["todoLinkedAt"] = json!(now() / 1000);
                    if draft.title.is_empty() {
                        patch["todoAutoTitle"] = json!(true);
                        if unnamed {
                            patch["title"] = json!(draft.preview);
                            patch["titlePending"] = json!(false);
                        }
                    } else if old["customTitle"].is_null() {
                        patch["customTitle"] = json!(draft.title);
                    }
                    if old["note"].is_null() {
                        patch["note"] = json!(draft.note);
                    }
                    // Removal and first task/session write share the transaction.
                    draft.remove(self)?;
                }
            }
            let previous = before.get(id).unwrap_or(&Value::Null);
            let unchanged = old["revision"] == previous["revision"];
            let mut t = if old.is_null() {
                json!({"id":id})
            } else {
                old.clone()
            };
            if let Some(parent) = patch["attachedParentId"].as_str() {
                let resolved = if let Some(id) = ids.get(parent) {
                    Some(id.clone())
                } else {
                    let profile = text(&p["id"]);
                    let native = parent
                        .strip_prefix(&format!("{profile}-"))
                        .context("Invalid parent session")?;
                    self.store.task_id(&environment(p), profile, native)?
                };
                if let Some(parent) = resolved {
                    patch["attachedParentId"] = json!(parent)
                }
            }
            // Only a sole explicit attachment can supersede an automatic link.
            // Missing or ambiguous evidence can come from a partial scan.
            // Replacement and reconciliation must agree after a note or rename:
            // otherwise the old PR can resolve the chat before its link changes.
            let lifecycle_unchanged = unchanged
                || (!previous.is_null()
                    && lifecycle_revision(&old) == lifecycle_revision(previous));
            let same_link = previous["pull"] == old["pull"];
            if lifecycle_unchanged
                && same_link
                && patch["linkSource"] == "attachment"
                && patch["pull"].is_object()
                && matches!(
                    text(&old["linkSource"]),
                    "attachment" | "creation" | "branch"
                )
                && !discovery::same_pull(&old["pull"], &patch["pull"])
            {
                // Discard the old PR timer before reconcile can advance it.
                if t["autoResolve"]["reason"].is_string() {
                    t["autoResolve"] = Value::Null;
                }
                clear_pull(&mut t);
            } else if !unchanged || !same_link || !t["pull"].is_null() {
                for key in ["pull", "linkSource", "match"] {
                    patch.as_object_mut().unwrap().remove(key);
                }
            }
            let mut suggestions = patch["pullSuggestions"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            for pull in t["pullSuggestions"].as_array().into_iter().flatten() {
                if (patch["repo"].is_null()
                    || discovery::repo_key(pull) == discovery::repo_key(&patch["repo"]))
                    && !suggestions.contains(pull)
                {
                    suggestions.push(pull.clone())
                }
            }
            patch["pullSuggestions"] = json!(suggestions);
            // Completed creations survive partial socket pages and history
            // retention, but belong exclusively to the originating session.
            if let Some(previous) = t["createdThreadIds"].as_array() {
                if ["instanceId", "threadId", "environmentId"]
                    .iter()
                    .all(|key| t[*key] == patch[*key])
                    && briefing::source_key(p).is_none_or(|key| t["briefingSource"] == key)
                {
                    if let Some(new) = patch["createdThreadIds"].as_array() {
                        let ids: std::collections::BTreeSet<_> = new
                            .iter()
                            .chain(previous)
                            .filter_map(Value::as_str)
                            .collect();
                        patch["createdThreadIds"] = json!(ids);
                    }
                } else {
                    t.as_object_mut().unwrap().remove("createdThreadIds");
                }
            }
            // Only a fresh discovery, never an instance edit, proves the source.
            if let Some(source) = briefing::source_key(p) {
                t["briefingSource"] = source;
            }
            extend(&mut t, patch);
            // The pre-sync snapshot omits older resolved cards, even when they have a
            // saved edit revision. Compare their incoming turn with the stored
            // one on the first scan back, before that evidence is overwritten.
            let back_in_history = previous.is_null()
                && crate::storage::visible_at(&old).is_some_and(|at| at < since)
                && crate::storage::visible_at(&t).is_some_and(|at| at >= since);
            // A note or rename must not consume the first evidence of a resumed turn.
            if lifecycle_unchanged
                || back_in_history
                || old["codexGenerated"] != t["codexGenerated"] && !old.is_null()
            {
                reconcile(&mut t, &old, &self.settings, now())
            }
            if old.is_null()
                && self.days > 0
                && crate::storage::visible_at(&t).is_some_and(|at| at < today as f64)
            {
                crate::columns::place(&mut t, "resolved");
            }
            result.notify |= active(&old) && !active(&t);

            if self.write(&old, t)? {
                result.checks.push(id.clone());
            }
        }
        // A successful scan can omit archived chats as well as older ones.
        // Advance expired timers only if discovery and concurrent edits left
        // the saved task unchanged.
        let at = now();
        for (id, old) in before {
            if old["instanceId"] == p["id"]
                && old["autoResolve"]["state"] == "pending"
                && old["autoResolve"]["deadline"]
                    .as_i64()
                    .is_some_and(|d| d <= at)
                && self.store.row(id)?.as_ref() == Some(old)
            {
                let mut task = old.clone();
                reconcile(&mut task, old, &self.settings, at);
                if self.write(old, task)? {
                    result.checks.push(id.clone());
                }
            }
        }
        tx.commit()?;
        Ok(result)
    }
    pub fn layout(&self, input: &Value) -> Result<Value> {
        let catalog = self.columns()?;
        let mut columns = vec![];
        for id in input["collapsedColumns"]
            .as_array()
            .context("Choose columns")?
        {
            ensure!(
                id == "todo" || catalog.iter().any(|c| id == &c.id),
                "Invalid column"
            );
            if !columns.contains(id) {
                columns.push(id.clone())
            }
        }
        let old = self.store.setting("column-layout")?;
        let mut layout = json!({"collapsedColumns":columns,"revision":old["revision"].as_u64().unwrap_or_default().saturating_add(1)});
        if let Some(width) = input.get("widthMode").or_else(|| old.get("widthMode")) {
            ensure!(width == "full" || width == "limited", "Invalid width");
            layout["widthMode"] = width.clone();
        }
        self.store.save_setting("column-layout", &layout)?;
        Ok(json!({"columnLayout":layout}))
    }
    pub fn configure(&mut self, input: &Value) -> Result<()> {
        ensure!(
            input["enabled"].is_boolean() && input["delaySeconds"].is_i64(),
            "Provide enabled and delaySeconds"
        );
        let mut merged = json!(self.settings);
        extend(&mut merged, input.clone());
        let settings = Settings::parse(&merged)?;
        let tx = self.store.db.unchecked_transaction()?;
        self.store
            .save_setting("settings", &json!({"autoResolve":settings}))?;
        for mut task in self.store.tasks()? {
            if settings.protects_running(&task)
                && matches!(
                    task["autoResolve"]["state"].as_str(),
                    Some("pending" | "resolved")
                )
            {
                // A manual cancellation would also suppress the timer on completion.
                let mut open = task.clone();
                open["autoResolve"] = Value::Null;
                self.write(&task, open)?;
            } else if task["autoResolve"]["state"] == "pending" && !settings.keep_countdown(&task) {
                cancel(&mut task);
                self.store.put(&task)?;
            }
        }
        tx.commit()?;
        self.settings = settings;
        Ok(())
    }
}
pub fn index(rows: Vec<Value>) -> HashMap<String, Value> {
    rows.into_iter()
        .map(|r| (text(&r["id"]).to_owned(), r))
        .collect()
}
pub fn clear_pull(t: &mut Value) {
    if t["autoResolve"]["reason"].is_string() {
        cancel(t)
    }
    extend(
        t,
        json!({"pull":null,"linkSource":null,"pullState":null,"mergedAt":null,"pullTitle":null,"match":null,"githubError":false}),
    );
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub id: Option<String>,
    pub instance_id: Option<String>,
    pub before: Option<String>,
    pub body: Value,
}
