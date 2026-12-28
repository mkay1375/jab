//! Evidence for on-demand briefings. Keep board decisions separate from
//! timestamps describing activity in the linked Codex thread or GitHub.
use super::*;
use crate::briefing::{Comparison, Settings as BriefingSettings, Window};
use std::{
    cmp::Reverse,
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    sync::LazyLock,
};

const MAX_NOTES: usize = 60;
const MAX_CHATS: usize = 12;
const MAX_PROJECT_CHATS: usize = 160;
const MAX_PAGES: usize = 6;

impl Board {
    pub(super) fn record_resolution(&self, old: &Value, task: &mut Value, at: i64) {
        let resolved = self.task_column(task) == "resolved";
        if resolved == (self.task_column(old) == "resolved") {
            return;
        }
        let event = if !resolved {
            "reopened"
        } else if task["manualDone"] == true {
            "marked resolved"
        } else {
            // The PR may have merged days before JAB noticed it.
            "auto-resolved"
        };
        if !task["resolutionEvents"].is_array() {
            task["resolutionEvents"] = json!([]);
        }
        let events = task["resolutionEvents"].as_array_mut().unwrap();
        events.push(json!({"at": at, "event": event}));
        events.drain(..events.len().saturating_sub(32));
    }
}

// Local overrides and custom instances can point to a different home without
// changing ID. A cached task from the old home must stay out of the new scope.
pub(crate) fn source_key(profile: &Value) -> Option<Value> {
    (profile["custom"] == true || profile["id"] == "local")
        .then(|| json!([profile["home"], profile["distro"], profile["socket"]]))
}

/// Keep conversation lookups separate from the model input.
pub(crate) struct BriefingInput {
    snapshot: Value,
    chats: Vec<(usize, Value, String)>,
    context: bool,
    warnings: Vec<String>,
}

// Mirrors projectKey() in public/board-model.js. The key can contain a local
// path and is only used for filtering, never as the project name in a prompt.
pub(crate) fn environment_key(task: &Value, key: &str) -> String {
    match text(&task["environmentId"]) {
        "" | "local" => key.to_owned(),
        env => json!([env, key]).to_string(),
    }
}
pub(crate) fn project_key(task: &Value, repositories: &HashMap<String, String>) -> String {
    if let Some(repo) = repository_name(task) {
        return environment_key(task, &repo);
    }
    let folder = ["projectFolder", "cwd"]
        .iter()
        .map(|k| text(&task[*k]))
        .find(|s| !s.is_empty());
    if let Some(folder) = folder {
        let key = environment_key(task, folder);
        return repositories.get(&key).cloned().unwrap_or(key);
    }
    let name = text(&task["project"]);
    environment_key(task, if name.is_empty() { "Codex" } else { name })
}

fn clipped(value: &Value, size: usize) -> String {
    text(value).chars().take(size).collect()
}

fn state(task: &Value, lane: &str, columns: &[crate::columns::Column]) -> String {
    if lane != "open" {
        return columns
            .iter()
            .find(|c| c.id == lane)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| "On Hold".into());
    }
    let status = text(&task["codexStatus"]);
    match status {
        "Last turn failed" | "Codex reported an error" => "Failed",
        "Last recorded turn is in progress" | "Codex running" => "Running",
        "Waiting for input" | "Waiting for approval" | "Last turn interrupted" => status,
        _ if task["pullState"] == "open" => "PR open",
        _ => "Open",
    }
    .into()
}

// Like the MCP project alias, this is a label, never an access decision.
// Keep absolute paths and raw turn identifiers out of the model input.
fn fingerprint<T: Hash>(value: T) -> String {
    let mut hash = DefaultHasher::new();
    value.hash(&mut hash);
    format!("{:016x}", hash.finish())
}

fn millis(seconds: &Value) -> Option<i64> {
    seconds.as_f64().map(|n| (n * 1000.).round() as i64)
}

// A transient GitHub error also bumps statusChangedAt. Once a baseline exists,
// compare the meaningful fields instead, including changes within one second.
fn checkpoint(task: &Value, lane: &str, notes: bool) -> Value {
    let signature = fingerprint((
        lane,
        &task["codexStatus"],
        &task["pullState"],
        &task["turn"],
        &task["userMessageCount"],
        &task["updatedAt"],
        &task["pull"],
        &task["pullTitle"],
        &task["mergedAt"],
        &task["title"],
        &task["customTitle"],
        notes.then_some(&task["note"]),
    ));
    // A rename, note edit or PR refresh is not a new request from the
    // same waiting turn. A new turn or a change of request status is.
    let request = if !text(&task["turn"]["id"]).is_empty() {
        fingerprint((&task["codexStatus"], &task["turn"]["id"]))
    } else {
        fingerprint((
            &task["codexStatus"],
            &task["turn"]["id"],
            &task["turn"]["startedAt"],
            &task["userMessageCount"],
        ))
    };
    json!({"signature":signature,"request":request,"lane":lane,"codexStatus":task["codexStatus"],"pullState":task["pullState"]})
}

fn period_item(
    task: &Value,
    lane: &str,
    columns: &[crate::columns::Column],
    in_coverage: bool,
    window: &Window,
    previous: &Value,
    current: &Value,
) -> Option<Value> {
    let original = previous;
    let request_checkpoint = if previous["replaced"]["signature"] == current["signature"] {
        &previous["replaced"]
    } else {
        previous
    };
    // A recap can use the age of a matching request, but task activity
    // must come only from the dates in the recap.
    let previous = if window.compare != Comparison::Dates && previous["signature"].is_string() {
        previous
    } else {
        &Value::Null
    };
    let range = window.from..=window.to;
    let created = millis(&task["createdAt"]);
    if created.is_some_and(|at| at > window.to) {
        return None;
    }
    let merged = chrono::DateTime::parse_from_rfc3339(text(&task["mergedAt"]))
        .ok()
        .filter(|_| task["pullState"] == "merged")
        .map(|d| d.timestamp_millis());
    let events = task["resolutionEvents"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let last = events
        .iter()
        .rev()
        .find(|e| e["at"].as_i64().is_some_and(|at| at <= window.to));
    let recent_events: Vec<_> = events
        .iter()
        .filter(|e| e["at"].as_i64().is_some_and(|at| range.contains(&at)))
        .collect();
    // A GitHub warning can bump statusChangedAt without changing the task.
    // On a matching checkpoint retain the last meaningful timestamp.
    // Even an older matching checkpoint can rule out a warning-only refresh.
    // It cannot date an edit that happened before this window started.
    let unchanged =
        request_checkpoint.is_object() && request_checkpoint["signature"] == current["signature"];
    let same_refresh = request_checkpoint["observedStatusAt"].is_number()
        && request_checkpoint["observedStatusAt"] == task["statusChangedAt"];
    let status_at = if (unchanged || same_refresh) && !window.historical {
        request_checkpoint["activityAt"].as_i64()
    } else {
        millis(&task["statusChangedAt"])
    };
    let dates = [
        created,
        millis(&task["updatedAt"]),
        status_at,
        task["turn"]["startedAt"].as_i64(),
        task["turn"]["completedAt"].as_i64(),
        merged,
        events.last().and_then(|e| e["at"].as_i64()),
    ];
    let newer = dates.iter().flatten().any(|at| *at > window.to);
    let updated = dates
        .into_iter()
        .flatten()
        .chain(last.and_then(|e| e["at"].as_i64()))
        .filter(|at| *at <= window.to)
        .max()
        .unwrap_or_default();
    let merged = merged.filter(|at| *at <= window.to);
    let merge_at = merged.filter(|at| range.contains(at));
    let manual = last
        .filter(|e| e["event"] == "marked resolved")
        .and_then(|e| e["at"].as_i64())
        .filter(|at| range.contains(at));
    let at = merge_at.or(manual);
    let incremental = window.compare == Comparison::Incremental;
    let signature_changed = previous.is_object() && previous["signature"] != current["signature"];
    let changed = at.is_some()
        || !recent_events.is_empty()
        || signature_changed
        || ((!incremental || !previous.is_object()) && range.contains(&updated))
        || (!incremental
            && previous["editObservedAt"]
                .as_i64()
                .is_some_and(|t| range.contains(&t)));
    // A task edited after a past window has no reliable lane or request status
    // for that period. Keep dated activity, including a later reopened merge,
    // without borrowing the current task's evidence.
    if newer && !changed {
        return None;
    }
    let resolved = if newer {
        manual.is_some()
            || merge_at.is_some_and(|m| {
                !recent_events
                    .iter()
                    .any(|e| e["event"] == "reopened" && e["at"].as_i64().is_some_and(|at| at >= m))
            })
    } else {
        lane == "resolved"
    };
    // A completed turn or auto-resolution alone is never a completed outcome.
    let reopened = recent_events.iter().any(|e| e["event"] == "reopened");
    let activity_only = resolved && at.is_none();
    let newly_resolved = previous.is_object() && previous["lane"] != "resolved";
    // Loading history places older chats in Resolved without a resolution event.
    // Preserve dated chat activity without inferring a completed outcome.
    let dated_chat = [
        millis(&task["createdAt"]),
        millis(&task["updatedAt"]),
        task["turn"]["startedAt"].as_i64(),
        task["turn"]["completedAt"].as_i64(),
    ]
    .into_iter()
    .flatten()
    .any(|at| range.contains(&at));
    let dated_activity = changed && (dated_chat || (!incremental && !recent_events.is_empty()));
    // Board placement and the underlying turn can differ. Auto-resolution
    // must not hide a still-running turn on subsequent snapshots.
    let in_progress = matches!(
        text(&task["codexStatus"]),
        "Codex running" | "Last recorded turn is in progress"
    );
    let running = !newer && !window.historical && in_progress && in_coverage;
    let unverified = in_progress && !in_coverage && !window.historical;
    if activity_only && !running && !reopened && !newly_resolved && !dated_activity {
        return None;
    }
    let status = if activity_only {
        "Activity recorded".into()
    } else if resolved {
        if merge_at.is_some() {
            "Merged".into()
        } else {
            "Marked resolved".into()
        }
    } else if newer || (window.historical && in_progress && lane == "open") {
        "Activity recorded".into()
    } else if unverified && lane == "open" {
        "Execution unverified".into()
    } else {
        state(task, lane, columns)
    };
    // Keep an outstanding request's original age through sync warnings.
    let updated = if !changed {
        previous["activityAt"].as_i64().unwrap_or(updated)
    } else {
        updated
    };
    let waiting = matches!(
        text(&task["codexStatus"]),
        "Waiting for input" | "Waiting for approval"
    );
    let same_request = |snapshot: &Value| {
        snapshot["request"] == current["request"]
            && (waiting || snapshot["pullState"] == current["pullState"])
    };
    let request_at = request_checkpoint["requestAt"]
        .as_i64()
        .filter(|&at| same_request(request_checkpoint) && at <= window.to)
        .unwrap_or(updated);
    let request_new = if incremental && previous.is_object() {
        changed && !same_request(original)
    } else {
        range.contains(&request_at)
    };
    let title = if task["customTitle"].is_string() {
        &task["customTitle"]
    } else {
        &task["title"]
    };
    let mut item = json!({
        "id":task["id"], "title":clipped(title,240), "state":status,
        "historical":window.historical, "unverified":unverified,
        "lane":if newer { "unknown" } else { lane }, "running":running,
        "done":resolved && !activity_only,"changed":changed,"held":!newer && lane!="open" && !resolved,
        "at":at, "updatedAt":updated, "mergedAt":merged,"events":recent_events,
        "reopened":reopened, "requestNew":request_new, "requestAt":request_at,
    });
    if created.is_some_and(|t| range.contains(&t)) {
        item["createdAt"] = json!(created);
    }
    if !newer {
        if !(window.historical && in_progress || unverified) {
            item["codexStatus"] = task["codexStatus"].clone();
        }
        item["pullState"] = task["pullState"].clone();
        item["pr"] = task["pull"]["number"].clone();
        item["pullTitle"] = json!(clipped(&task["pullTitle"], 240));
    } else if merged.is_some() {
        item["pullState"] = json!("merged");
        item["pr"] = task["pull"]["number"].clone();
    }
    if changed && previous.is_object() {
        item["previousLane"] = previous["lane"].clone();
        item["previousCodexStatus"] = previous["codexStatus"].clone();
        item["previousPullState"] = previous["pullState"].clone();
    }
    Some(item)
}

impl Board {
    pub(crate) fn briefing(
        &self,
        settings: &BriefingSettings,
        project: &str,
        window: &Window,
        previous: &Value,
    ) -> Result<BriefingInput> {
        let columns = self.columns()?;
        profile(&self.profiles, &json!(settings.instance_id))?;
        let mut rows = vec![];
        let mut warnings = vec![];
        if self.last_sync.is_null()
            || self.syncing
            || self.github
            || self
                .sources
                .as_object()
                .is_some_and(|s| s.values().any(|v| !v.is_null()))
        {
            warnings.push("Sync is incomplete. Some tasks may be out of date.".into());
        }
        let mut states = json!({});
        let mut repositories = HashMap::new();
        let mut unverified = false;
        let mut candidates = vec![];
        let since = self.since() as f64;
        // Build folder fallbacks only from verified sources within this grant.
        for task in self.store.tasks()? {
            if !self.settings.visible(&task)
                || (!settings.other && task["instanceId"] != settings.instance_id)
            {
                continue;
            }
            let Ok(source) = profile(&self.profiles, &task["instanceId"]) else {
                continue;
            };
            if source_key(source).is_some_and(|key| task["briefingSource"] != key) {
                unverified = true;
                continue;
            }
            if let (Some(repo), Some(folder)) = (
                // Match Store::recent and the sidebar. An unloaded repository
                // must not change the folder key of a visible chat.
                repository_name(&task).filter(|_| {
                    task["later"] == true
                        || crate::storage::visible_at(&task).unwrap_or_default() >= since
                }),
                task["projectFolder"].as_str().filter(|s| !s.is_empty()),
            ) {
                repositories.insert(
                    environment_key(&task, folder),
                    environment_key(&task, &repo),
                );
            }
            // The sidebar resolves folder aliases before folding attached chats.
            if text(&task["attachedParentId"]).is_empty() {
                candidates.push((task, source));
            }
        }
        for (task, source) in candidates {
            let key = project_key(&task, &repositories);
            if !project.is_empty() && key != project {
                continue;
            }
            let lane = self.task_column(&task);
            let id = text(&task["id"]);
            let mut current = checkpoint(&task, lane, settings.notes);
            // Discovery filters on the thread timestamp, not board activity.
            // An older cached turn can have completed while JAB was closed.
            let in_coverage = task["updatedAt"].as_f64().is_some_and(|at| at >= since)
                && self
                    .scanned_running
                    .get(text(&task["instanceId"]))
                    .is_some_and(|threads| threads.contains(text(&task["threadId"])));
            let Some(mut item) = period_item(
                &task,
                lane,
                &columns,
                in_coverage,
                window,
                &previous[id],
                &current,
            ) else {
                continue;
            };
            if !window.historical {
                // Remember an observed edit separately from the chat's real
                // update time so repeated full windows keep the same activity.
                if window.compare != Comparison::Dates && previous[id]["signature"].is_string() {
                    if previous[id]["signature"] != current["signature"]
                        && previous[id]["activityAt"] == item["updatedAt"]
                    {
                        current["editObservedAt"] = json!(window.to);
                    } else if previous[id]["editObservedAt"].is_number() {
                        current["editObservedAt"] = previous[id]["editObservedAt"].clone();
                    }
                }
                current["observedStatusAt"] = task["statusChangedAt"].clone();
                current["activityAt"] = item["updatedAt"].clone();
                current["requestAt"] = item["requestAt"].clone();
                states[id] = current;
            }
            let repository = repository_name(&task).filter(|repo| {
                repo.len() <= 240
                    && repo.matches('/').count() == 1
                    && repo
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"/_.-".contains(&b))
            });
            let label = text(&task["project"])
                .trim()
                .rsplit(['/', '\\'])
                .next()
                .filter(|n| !n.is_empty())
                .or(repository.as_deref())
                .unwrap_or("Codex");
            item["project"] = json!(label.chars().take(120).collect::<String>());
            item["sourceId"] = json!(fingerprint(key));
            item["repository"] = json!(repository);
            item["instance"] = source["name"].clone();
            let changed = item["changed"] == true;
            let attention = match text(&item["state"]) {
                "Waiting for input" | "Waiting for approval" => 2,
                "Failed" => 1,
                _ => 0,
            };
            let priority = Reverse((
                if changed || window.earlier {
                    attention
                } else {
                    0
                },
                changed,
                item["updatedAt"].as_i64(),
            ));
            let live = !window.historical && item["lane"] != "unknown";
            let context = live && (changed || window.earlier && item["held"] == false);
            let note = (context && settings.notes && task["note"].is_string())
                .then(|| clipped(&task["note"], 600));
            let read_chat = if settings.context {
                live && matches!(lane, "open" | "resolved")
                    && (changed || window.earlier && attention == 2 || item["running"] == true)
            } else {
                context && settings.chats && lane == "open" && item["state"] != "Activity recorded"
            };
            let thread = task["threadId"]
                .as_str()
                .filter(|_| read_chat)
                .map(str::to_owned);
            if settings.context && thread.is_some() {
                item["expectedRequests"] = task["userMessageCount"].clone();
                if task["turn"]["completedAt"].is_number() {
                    item["expectedTurn"] = task["turn"]["id"].clone();
                }
            }
            rows.push((priority, item, source, thread, note));
        }
        if unverified {
            warnings.push("Skipped tasks whose source could not be verified.".into());
        }
        if window.from < self.since() * 1000 {
            warnings.push(
                "Some activity may be missing. Choose “Load previous 7 days” on the board and regenerate.".into(),
            );
        }
        if window.historical {
            warnings.push(
                "Past periods use recorded activity only. Notes and chat excerpts are omitted."
                    .into(),
            );
        }
        rows.sort_by_key(|r| r.0);
        // Keep every project eligible. Limit only the richer, optional context.
        let mut tasks = vec![];
        let mut chats = vec![];
        let chat_limit = if settings.context {
            MAX_PROJECT_CHATS
        } else {
            MAX_CHATS
        };
        let mut chat_count = 0;
        let mut note_count = 0;
        for (_, mut item, source, thread, note) in rows {
            if let Some(thread) = thread {
                chat_count += 1;
                if chats.len() < chat_limit {
                    chats.push((tasks.len(), source.clone(), thread));
                }
            }
            if let Some(note) = note.filter(|s| !s.trim().is_empty()) {
                note_count += 1;
                if note_count <= MAX_NOTES {
                    item["note"] = json!(note);
                }
            }
            tasks.push(item);
        }
        if chat_count > chat_limit {
            let scope = if settings.context {
                "tasks"
            } else {
                "open tasks"
            };
            warnings.push(format!("Chat context limited to {chat_limit} {scope}."));
        }
        if note_count > MAX_NOTES {
            warnings.push(format!("Notes limited to {MAX_NOTES} tasks."));
        }
        Ok(BriefingInput {
            snapshot: json!({"from":window.from,"asOf":window.to,"tasks":tasks,"states":states}),
            warnings,
            chats,
            context: settings.context,
        })
    }
}

// Trim attachment boilerplate before clipping. Remove common local paths,
// links and credential forms from project excerpts before sending to Codex.
fn excerpt(message: &str) -> Option<String> {
    // Drop the whole message before splitting or clipping. A key may be
    // embedded in a code block or have no closing delimiter.
    if message.contains("-----BEGIN ") || message.contains("-----END ") {
        return None;
    }
    static PRIVATE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r#"(?ix)
            (?:https?|file|codex|plugin)://[^\s)]+
          | (?:~?/|[a-z]:\\|\\\\)[^\s/\\]+[/\\][^\s)]*
          | [\w.+-]+@[\w.-]+\.\w+
          | \b(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]+
          | \b[a-z0-9_-]{36,}\b
          | \b(?:bearer\s+|[\w-]*(?:api[_-]?key|token|password|secret)["']?\s*[:=]\s*).*
        "#,
        )
        .unwrap()
    });
    let message = message.rsplit("## My request:").next()?.trim();
    if message.is_empty()
        || message == "Attachment"
        || [
            "# Files mentioned by the user:",
            "::browser-complete",
            "<environment_context>",
            "<send_user_message",
        ]
        .iter()
        .any(|prefix| message.starts_with(prefix))
    {
        return None;
    }
    let prefix = &message[..message.floor_char_boundary(message.len().min(8192))];
    Some(PRIVATE.replace_all(prefix, "…").chars().take(600).collect())
}

// Read newest pages first. A truncated conversation can supply recent
// evidence, but its oldest visible request is not necessarily the original.
fn project_context(
    item: &mut Value,
    deadline: Instant,
    mut read: impl FnMut(Option<&str>) -> Result<Value>,
) -> bool {
    let mut cursor = None;
    let mut latest = None;
    let mut requests = 0u64;
    let mut original = None;
    let mut replies = Vec::new();
    let mut reply_count = 0;
    let mut complete = false;
    for _ in 0..MAX_PAGES {
        if Instant::now() >= deadline {
            break;
        }
        let Ok(page) = read(cursor.as_deref()) else {
            break;
        };
        let Some(messages) = page["messages"].as_array().filter(|rows| !rows.is_empty()) else {
            break;
        };
        for m in messages.iter().rev() {
            let body = text(&m["text"]).trim();
            match text(&m["role"]) {
                "You" => {
                    // Choose positions before redaction. An excluded request
                    // never grants permission to substitute a middle message.
                    original = excerpt(body);
                    requests += 1;
                    if requests == 1 {
                        latest.clone_from(&original);
                    }
                }
                "Codex" => {
                    reply_count += 1;
                    if reply_count <= 2 {
                        replies.push(excerpt(body));
                    }
                }
                _ => {}
            }
        }
        let next = match page.get("nextCursor") {
            Some(Value::Null) => {
                complete = true;
                break;
            }
            Some(Value::String(next)) if !next.trim().is_empty() => next.as_str(),
            _ => break,
        };
        if cursor.as_deref() == Some(next) {
            break;
        }
        cursor = Some(next.to_owned());
    }
    // A rollout can be ahead of the history index. In that case neither
    // endpoint can be trusted, even if the index returned a terminal page.
    if item["expectedRequests"]
        .as_u64()
        .is_some_and(|expected| expected != requests)
    {
        return false;
    }
    // The final item ID can independently establish the most recent reply.
    // Require a matching rollout count before trusting the preceding one.
    // Keep redacted slots until after applying the limit.
    let matched = item["expectedReplies"]
        .as_u64()
        .is_none_or(|n| complete && n == reply_count);
    if !matched {
        replies.truncate(1);
    }
    let mut replies: Vec<_> = replies.into_iter().flatten().collect();
    replies.dedup();
    let available = latest.is_some() || (complete && original.is_some()) || !replies.is_empty();
    if complete && original.is_some() {
        item["original"] = json!(original);
    }
    if latest.is_some() && (!complete || latest != original) {
        item["latest"] = json!(latest);
    }
    replies.reverse();
    item["replies"] = json!(replies);
    complete && available && matched
}

impl BriefingInput {
    /// Called only after dropping the engine lock. Even local conversation
    /// history may need a socket round-trip or a WSL process.
    pub(crate) fn finish(mut self) -> Value {
        let mut missing = false;
        // Bound follow-up reads even on a large board with an offline socket
        // or WSL instance. Each in-flight request has its own transport timeout.
        let deadline = Instant::now() + Duration::from_secs(15);
        for (index, source, thread) in self.chats {
            if self.context {
                // The WSL helper only returns individual pages. It cannot
                // verify positions against one unfiltered history snapshot.
                if source["distro"].is_string() {
                    missing = true;
                    continue;
                }
                if Instant::now() >= deadline {
                    missing = true;
                    break;
                }
                let task = &mut self.snapshot["tasks"][index];
                if !source["socket"].is_string() && task["expectedRequests"].as_u64().is_none() {
                    missing = true;
                    continue;
                }
                let (complete, verified) = if source["socket"].is_string() {
                    let complete = project_context(task, deadline, |cursor| {
                        discovery::project_conversation(&source, &thread, cursor)
                    });
                    (complete, true)
                } else {
                    let turn = text(&task["expectedTurn"]).to_owned();
                    discovery::project_history(&source, &thread, &turn, |pages, replies| {
                        task["expectedReplies"] = json!(replies);
                        project_context(task, deadline, pages)
                    })
                    .unwrap_or((false, false))
                };
                missing |= !complete;
                // Request counts cannot establish the position of assistant
                // replies when the local index trails the last completed turn.
                if !verified
                    && task["replies"]
                        .as_array()
                        .is_some_and(|rows| !rows.is_empty())
                {
                    task["replies"] = json!([]);
                    missing = true;
                }
                continue;
            }
            let read = if source["distro"].is_string() {
                crate::wsl::conversation
            } else {
                discovery::conversation
            };
            let page = read(&source, &thread, None).unwrap_or_default();
            let mut messages = page["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .rev()
                .take(2)
                .map(|m| json!({"role":m["role"],"text":clipped(&m["text"],600)}))
                .collect::<Vec<_>>();
            messages.reverse();
            missing |= messages.is_empty();
            self.snapshot["tasks"][index]["messages"] = json!(messages);
        }
        if missing {
            self.warnings
                .push("Some chat excerpts were unavailable.".into());
        }
        self.snapshot["warning"] = json!(self.warnings.join(" "));
        self.snapshot
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::columns::place;

    fn fixture() -> Result<(tempfile::TempDir, Board, BriefingSettings)> {
        let dir = tempfile::tempdir()?;
        let mut b = Board::new(Store::open(dir.path(), None)?)?;
        b.profiles = vec![
            json!({"id":"work","enabled":true,"home":dir.path(),"name":"Work"}),
            json!({"id":"personal","enabled":true,"name":"Personal"}),
            json!({"id":"disabled","enabled":false,"name":"Disabled"}),
        ];
        let settings = BriefingSettings {
            instance_id: "work".into(),
            ..Default::default()
        };
        Ok((dir, b, settings))
    }

    fn live() -> Window {
        Window {
            from: now() - 172_800_000,
            to: now(),
            earlier: true,
            historical: false,
            compare: Comparison::Incremental,
        }
    }

    #[test]
    fn completion_requires_a_dated_merge_or_manual_resolution() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        let today = Board::day_start(Local::now().date_naive());
        let yesterday = Board::day_start(Local::now().date_naive() - Days::new(1));
        for (id, at) in [
            ("before", yesterday - 1),
            ("during", yesterday),
            ("today", today),
        ] {
            let when = chrono::DateTime::from_timestamp_millis(at)
                .unwrap()
                .to_rfc3339();
            b.store
                .put(&json!({"id":id,"instanceId":"work","pullState":"merged","mergedAt":when}))?;
        }
        let old = json!({"id":"manual","instanceId":"work"});
        let mut manual = old.clone();
        place(&mut manual, "resolved");
        b.record_resolution(&old, &mut manual, today - 1);
        let mut changed = manual.clone();
        changed["githubError"] = json!(true);
        b.write(&manual, changed)?;
        b.store.put(&json!({"id":"legacy","instanceId":"work","manualDone":true,"statusChangedAt":(today-1)/1000}))?;
        b.store.put(&json!({"id":"auto","instanceId":"work","autoResolve":{"state":"resolved","deadline":today-1}}))?;
        let period = Window {
            from: yesterday,
            to: today - 1,
            historical: true,
            compare: Comparison::Dates,
            earlier: true,
        };
        let snapshot = b.briefing(&settings, "", &period, &Value::Null)?.finish();
        assert!(text(&snapshot["warning"]).contains("Load previous 7 days"));
        let rows = &snapshot["tasks"];
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["state"], "Marked resolved");
        assert_eq!(rows[0]["at"], today - 1);
        assert_eq!(rows[1]["state"], "Merged");
        assert_eq!(rows[1]["at"], yesterday);

        let mut b = b;
        b.settings.resolve_pulls = false;
        let mixed = b.briefing(&settings, "", &period, &Value::Null)?.finish();
        let merge = mixed["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "during")
            .unwrap();
        assert_eq!(merge["done"], false);
        assert_eq!(merge["at"], yesterday);

        let mut reopened = manual.clone();
        place(&mut reopened, "later");
        b.write(&manual, reopened)?;
        let reopened = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        let item = reopened["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "manual")
            .unwrap();
        assert_eq!(item["state"], "On Hold");
        assert_eq!(item["done"], false);
        assert_eq!(item["events"][1]["event"], "reopened");
        Ok(())
    }

    #[test]
    fn compares_real_activity_not_status_refreshes() -> Result<()> {
        let (_dir, b, mut settings) = fixture()?;
        settings.notes = true;
        let mut task = json!({
            "id":"a","instanceId":"work","note":"one","pullState":"open","updatedAt":1,
            "turn":{"id":"first","completedAt":1000}
        });
        b.store.put(&task)?;
        let baseline = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        let previous = &baseline["states"];
        let mut window = live();
        window.from = window.to - 10_000;
        task["statusChangedAt"] = json!(window.to as f64 / 1000.);
        task["githubError"] = json!(true);
        b.store.put(&task)?;
        let snapshot = || -> Result<Value> {
            Ok(b.briefing(&settings, "", &window, previous)?.finish()["tasks"][0].take())
        };
        assert_eq!(snapshot()?["changed"], false);
        assert_eq!(snapshot()?["updatedAt"], 1000);
        let daily = Window {
            compare: Comparison::Overlapping,
            ..window
        };
        let repeated = b.briefing(&settings, "", &daily, previous)?.finish();
        assert_eq!(repeated["tasks"][0]["changed"], false);
        assert_eq!(repeated["tasks"][0]["updatedAt"], 1000);
        let after_gap = Window {
            compare: Comparison::Dates,
            ..daily
        };
        let later = b.briefing(&settings, "", &after_gap, previous)?.finish();
        assert_eq!(later["tasks"][0]["changed"], false);
        let mut renamed = task.clone();
        renamed["customTitle"] = json!("Renamed");
        b.store.put(&renamed)?;
        let edited = b
            .briefing(&settings, "", &daily, &later["states"])?
            .finish();
        assert_eq!(edited["states"]["a"]["editObservedAt"], daily.to);
        for (field, value) in [
            ("later", json!(true)),
            ("pullState", json!("closed")),
            ("turn", json!({"id":"second","completedAt":1000})),
            ("codexStatus", json!("Waiting for approval")),
            ("note", json!("two")),
        ] {
            let mut changed = task.clone();
            changed[field] = value;
            b.store.put(&changed)?;
            let item = snapshot()?;
            assert_eq!(item["changed"], true, "{field}");
            assert_eq!(item["held"], field == "later");
            assert_eq!(item["previousPullState"], "open");
            assert_eq!(item["previousLane"], "open");
        }
        Ok(())
    }

    #[test]
    fn daily_snapshots_retain_both_dated_activity_and_undated_edits() -> Result<()> {
        let (_dir, b, mut settings) = fixture()?;
        settings.notes = true;
        let mut window = Window {
            compare: Comparison::Dates,
            ..live()
        };
        let mut task = json!({"id":"a","instanceId":"work","note":"one","updatedAt":1});
        b.store.put(&task)?;
        b.store
            .put(&json!({"id":"b","instanceId":"work","updatedAt":window.to/1000}))?;
        let first = b.briefing(&settings, "", &window, &Value::Null)?.finish();
        assert_eq!(first["tasks"][1]["changed"], false);
        task["note"] = json!("two");
        b.store.put(&task)?;
        window.compare = Comparison::Overlapping;
        let mut states = first["states"].clone();
        for _ in 0..2 {
            window.to += 1_000;
            let next = b.briefing(&settings, "", &window, &states)?.finish();
            let rows = next["tasks"].as_array().unwrap();
            assert_eq!(rows.len(), 2);
            assert!(rows.iter().all(|t| t["changed"] == true));
            assert!(rows.iter().any(|t| t["id"] == "a" && t["note"] == "two"));
            states = next["states"].clone();
        }
        window.compare = Comparison::Incremental;
        window.from = window.to + 1;
        window.to += 1_000;
        let since = b.briefing(&settings, "", &window, &states)?.finish();
        assert!(since["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["changed"] == false));
        Ok(())
    }

    #[test]
    fn observed_time_does_not_extend_a_dated_change_into_the_next_day() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        let mut window = Window {
            from: 1_000,
            to: 2_000,
            compare: Comparison::Dates,
            ..live()
        };
        let mut task = json!({"id":"a","instanceId":"work","updatedAt":1});
        b.store.put(&task)?;
        let first = b.briefing(&settings, "", &window, &Value::Null)?.finish();
        window.compare = Comparison::Overlapping;
        window.to = 5_000;
        task["updatedAt"] = json!(3);
        b.store.put(&task)?;
        let second = b
            .briefing(&settings, "", &window, &first["states"])?
            .finish();
        assert_eq!(second["tasks"][0]["changed"], true);
        window.from = 4_000;
        window.to = 6_000;
        let third = b
            .briefing(&settings, "", &window, &second["states"])?
            .finish();
        assert_eq!(third["tasks"][0]["changed"], false);
        Ok(())
    }

    #[test]
    fn out_of_coverage_cached_turns_are_not_live() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        b.store.put(
            &json!({"id":"old","instanceId":"work","updatedAt":1,"codexStatus":"Codex running"}),
        )?;
        let data = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        let item = &data["tasks"][0];
        assert_eq!(item["running"], false);
        assert_eq!(item["changed"], false);
        assert_eq!(item["unverified"], true);
        assert_ne!(item["state"], "Running");
        assert!(item["codexStatus"].is_null());
        Ok(())
    }

    #[test]
    fn a_past_window_does_not_save_a_live_running_status() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        b.store.put(
            &json!({"id":"a","instanceId":"work","updatedAt":2,"codexStatus":"Codex running"}),
        )?;
        let window = Window {
            from: 1000,
            to: 3000,
            historical: true,
            compare: Comparison::Dates,
            earlier: true,
        };
        let data = b.briefing(&settings, "", &window, &Value::Null)?.finish();
        let task = &data["tasks"][0];
        assert_eq!(task["running"], false);
        assert_eq!(task["state"], "Activity recorded");
        assert!(task["codexStatus"].is_null());
        Ok(())
    }

    #[test]
    fn historical_period_excludes_later_state_and_undated_context() -> Result<()> {
        let (_dir, b, mut settings) = fixture()?;
        settings.notes = true;
        settings.chats = true;
        settings.context = true;
        let window = Window {
            from: 2000,
            to: 3000,
            historical: true,
            compare: Comparison::Dates,
            earlier: true,
        };
        for (id, created, updated) in [
            ("before", 1, 1),
            ("first", 2, 4),
            ("last", 3, 3),
            ("after", 4, 4),
        ] {
            b.store.put(&json!({
                "id":id,"instanceId":"work","createdAt":created,"updatedAt":updated,
                "threadId":id,"note":"undated note","title":"private prompt","customTitle":"Test","project":"Demo"
            }))?;
        }
        b.store.put(&json!({
            "id":"reopened","instanceId":"work","updatedAt":4,"codexStatus":"Waiting for input",
            "pullTitle":"Future PR","resolutionEvents":[
                {"event":"marked resolved","at":2500},{"event":"reopened","at":4000}]
        }))?;
        let input = b.briefing(&settings, "", &window, &Value::Null)?;
        assert!(input.chats.is_empty());
        let data = input.finish();
        let items = data["tasks"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        for id in ["first", "last", "reopened"] {
            assert!(items.iter().any(|t| t["id"] == id && t["changed"] == true));
        }
        assert!(items
            .iter()
            .any(|t| t["id"] == "before" && t["changed"] == false));
        let item = items.iter().find(|t| t["id"] == "reopened").unwrap();
        assert_eq!(item["done"], true);
        assert_eq!(item["lane"], "unknown");
        assert_eq!(item["running"], false);
        assert_eq!(item["historical"], true);
        assert_eq!(item["updatedAt"], 2500);
        assert_eq!(item["events"].as_array().unwrap().len(), 1);
        assert!(items.iter().any(|t| t["title"] == "Test"));
        for text in [
            "private prompt",
            "undated note",
            "Waiting for input",
            "Future PR",
        ] {
            assert!(!data.to_string().contains(text));
        }
        Ok(())
    }

    #[test]
    fn all_projects_survive_context_limits_and_quiet_requests_are_optional() -> Result<()> {
        let (_dir, b, mut settings) = fixture()?;
        settings.chats = true;
        settings.notes = true;
        for i in 0..75 {
            let project = if i == 0 { "Smaller" } else { "Busy" };
            b.store.put(&json!({
                "id":i.to_string(),"instanceId":"work","threadId":format!("sample-{i}"),"note":"example",
                "project":project,"projectFolder":format!("/workspace/{project}"),
                "codexStatus":if i==0 {"Waiting for approval"} else {"Last turn completed"},
                "updatedAt":if i==0 {1} else {now()/1000}
            }))?;
        }
        let mut window = live();
        let input = b.briefing(&settings, "", &window, &Value::Null)?;
        assert_eq!(input.chats.len(), MAX_CHATS);
        let items = input.snapshot["tasks"].as_array().unwrap();
        assert_eq!(items.len(), 75);
        assert_eq!(
            items.iter().filter(|t| t["note"].is_string()).count(),
            MAX_NOTES
        );
        assert_eq!(items[0]["project"], "Smaller");
        assert_eq!(items[0]["changed"], false);
        assert_ne!(items[0]["sourceId"], items[1]["sourceId"]);
        assert_eq!(items[1]["sourceId"], items[2]["sourceId"]);
        assert!(!input.snapshot.to_string().contains("/workspace"));
        window.earlier = false;
        let next = b.briefing(&settings, "", &window, &input.snapshot["states"])?;
        assert!(next.chats.is_empty());
        assert!(next.snapshot["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["changed"] == false && t["note"].is_null()));
        Ok(())
    }

    #[test]
    fn filters_before_chat_access_and_respects_context_settings() -> Result<()> {
        let (dir, b, mut settings) = fixture()?;
        for instance in ["work", "personal", "disabled"] {
            b.store.put(
                &json!({"id":instance,"instanceId":instance,"threadId":"thread",
              "projectFolder":"/workspace/demo","project":"/workspace/demo","codexStatus":"Waiting for input",
              "note":"sample note","prompt":"raw prompt","title":"Sample task"}),
            )?;
        }
        let input = b.briefing(&settings, "/workspace/demo", &live(), &Value::Null)?;
        assert!(input.chats.is_empty());
        let data = input.finish();
        assert_eq!(data["tasks"].as_array().unwrap().len(), 1);
        for private in [
            "sample note",
            "personal",
            "thread",
            "raw prompt",
            "/workspace/demo",
        ] {
            assert!(!data.to_string().contains(private));
        }
        assert_eq!(data["tasks"][0]["state"], "Waiting for input");
        assert_eq!(data["tasks"][0]["project"], "demo");
        assert!(b
            .briefing(&settings, "other", &live(), &Value::Null)?
            .finish()["tasks"]
            .as_array()
            .unwrap()
            .is_empty());

        let history = rusqlite::Connection::open(dir.path().join("thread_history_1.sqlite"))?;
        history.execute_batch(r#"CREATE TABLE thread_items(thread_id,rollout_ordinal,item_type,item_json);
            INSERT INTO thread_items VALUES('thread',1,'agentMessage','{"type":"agentMessage","text":"Which limit?"}');"#)?;
        settings.notes = true;
        settings.chats = true;
        let item = &b.briefing(&settings, "", &live(), &Value::Null)?.finish()["tasks"][0];
        assert_eq!(item["note"], "sample note");
        assert_eq!(item["messages"][0]["text"], "Which limit?");
        settings.other = true;
        assert_eq!(
            b.briefing(&settings, "", &live(), &Value::Null)?
                .chats
                .len(),
            2
        );
        Ok(())
    }

    #[test]
    fn project_context_skips_unverified_wsl_pages() {
        let input = BriefingInput {
            snapshot: json!({"tasks":[{"expectedRequests":2}]}),
            chats: vec![(
                0,
                json!({"distro":"sample","socket":"test"}),
                "sample".into(),
            )],
            context: true,
            warnings: vec![],
        };
        let result = input.finish();
        assert_eq!(result["tasks"][0], json!({"expectedRequests":2}));
        assert!(text(&result["warning"]).contains("unavailable"));
    }

    #[test]
    fn project_context_requires_opt_in_and_respects_scope_and_turn_status() -> Result<()> {
        let (dir, mut b, mut settings) = fixture()?;
        let history = rusqlite::Connection::open(dir.path().join("thread_history_1.sqlite"))?;
        history.execute_batch(
            "CREATE TABLE thread_items(thread_id,rollout_ordinal,item_type,item_json);",
        )?;
        let row = |index, item: Value| {
            history.execute(
                "INSERT INTO thread_items VALUES('thread',?1,?2,?3)",
                (index, text(&item["type"]), item.to_string()),
            )
        };
        row(
            1,
            json!({"type":"userMessage","content":[{"type":"text","text":"# Files mentioned by the user:\n## /workspace/test/data\n## My request:\nTry both approaches"}]}),
        )?;
        for i in 2..53 {
            row(
                i,
                json!({"type":"agentMessage","text":format!("Attempt {i}")}),
            )?;
        }
        row(
            53,
            json!({"type":"userMessage","content":[{"type":"text","text":"Recheck the second"}]}),
        )?;
        row(54, json!({"type":"agentMessage","text":"گ".repeat(700)}))?;
        let sample = json!({
            "id":"a","instanceId":"work","threadId":"thread","updatedAt":now()/1000,
            "project":"Example","codexStatus":"Codex running","note":"not granted","userMessageCount":2,
            "codexGenerated":true,"autoResolve":{"state":"resolved"}
        });
        b.store.put(&sample)?;
        settings.chats = true;
        b.settings.show_generated = true;
        assert!(b
            .briefing(&settings, "", &live(), &Value::Null)?
            .chats
            .is_empty());
        settings.chats = false;
        settings.context = true;
        b.settings.show_generated = false;
        assert!(b
            .briefing(&settings, "", &live(), &Value::Null)?
            .chats
            .is_empty());
        b.settings.show_generated = true;
        assert!(b
            .briefing(&settings, "Other", &live(), &Value::Null)?
            .chats
            .is_empty());
        let stale = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        assert_eq!(stale["tasks"][0]["running"], false);
        let partial = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        assert!(partial["tasks"][0]["original"].is_null());
        assert!(partial["tasks"][0]["latest"].is_null());
        assert!(partial["tasks"][0]["replies"].is_null());
        let state = rusqlite::Connection::open(dir.path().join("state_1.sqlite"))?;
        state.execute_batch("CREATE TABLE threads(id,archived,rollout_path)")?;
        let path = dir.path().join("thread.jsonl");
        state.execute(
            "INSERT INTO threads VALUES ('thread',0,?1)",
            [path.to_str().unwrap()],
        )?;
        let request = "{\"type\":\"event_msg\",\"payload\":{\"type\":\"user_message\"}}\n";
        let reply = "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"assistant\"}}\n";
        let rollout = [
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"thread\"}}\n",
            request, &reply.repeat(51), request, reply,
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"turn_id\":\"final\"}}\n",
        ].concat();
        std::fs::write(&path, &rollout)?;
        b.scanned_running
            .entry("work".into())
            .or_default()
            .insert("thread".into());
        let data = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        let item = &data["tasks"][0];
        assert_eq!(item["lane"], "resolved");
        assert_eq!(item["running"], true);
        assert_eq!(item["original"], "Try both approaches");
        assert_eq!(item["latest"], "Recheck the second");
        assert_eq!(item["replies"], json!([]));
        assert!(text(&data["warning"]).contains("Some chat excerpts were unavailable"));
        assert!(item["messages"].is_null() && item["note"].is_null());
        assert!(!data["states"].to_string().contains("approaches"));
        let next = Window {
            from: data["asOf"].as_i64().unwrap() + 1,
            to: now() + 1_000,
            earlier: false,
            ..live()
        };
        let second = b.briefing(&settings, "", &next, &data["states"])?.finish();
        let ongoing = &second["tasks"][0];
        assert_eq!(ongoing["lane"], "resolved");
        assert_eq!(ongoing["running"], true);
        assert_eq!(ongoing["changed"], false);
        assert_eq!(ongoing["done"], false);
        assert_eq!(ongoing["original"], "Try both approaches");
        history.execute_batch(
            "ALTER TABLE thread_items ADD COLUMN item_id INTEGER;
            UPDATE thread_items SET item_id=rollout_ordinal;
            CREATE TABLE thread_turns(thread_id,turn_id,status,final_agent_item_id,rollout_ordinal);
            INSERT INTO thread_turns VALUES('thread','final','completed',54,1);",
        )?;
        let mut completed = sample.clone();
        completed["codexStatus"] = json!("Last turn completed");
        completed["turn"] = json!({"id":"final","completedAt":now()-1000});
        b.store.put(&completed)?;
        let verified = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        assert_eq!(
            verified["tasks"][0]["replies"],
            json!(["Attempt 52", "گ".repeat(600)])
        );
        history.execute("DELETE FROM thread_items WHERE item_id=52", [])?;
        let partial = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        assert_eq!(partial["tasks"][0]["replies"], json!(["گ".repeat(600)]));
        assert!(text(&partial["warning"]).contains("Some chat excerpts were unavailable"));
        // The next request can arrive before either board discovery or
        // SQLite catches up. Do not send what is now a middle request.
        let queued = b.briefing(&settings, "", &live(), &Value::Null)?;
        std::fs::write(&path, rollout + request)?;
        let lagged = queued.finish();
        assert!(lagged["tasks"][0]["original"].is_null());
        assert!(lagged["tasks"][0]["latest"].is_null());
        assert!(lagged["tasks"][0]["replies"].is_null());
        let mut held = sample.clone();
        place(&mut held, "later");
        b.store.put(&held)?;
        assert!(b
            .briefing(&settings, "", &live(), &Value::Null)?
            .chats
            .is_empty());
        let mut future = sample;
        future["createdAt"] = future["updatedAt"].clone();
        future["updatedAt"] = json!(now() / 1000 + 60);
        b.store.put(&future)?;
        let input = b.briefing(&settings, "", &live(), &Value::Null)?;
        assert!(input.chats.is_empty());
        assert_eq!(input.snapshot["tasks"][0]["running"], false);
        Ok(())
    }

    #[test]
    fn filtered_endpoints_do_not_expose_intermediate_messages() {
        let mut item = json!({});
        let deadline = Instant::now() + Duration::from_secs(10);
        assert!(project_context(&mut item, deadline, |_| Ok(
            json!({"nextCursor":null,"messages":[
                {"role":"You","text":"First request"},
                {"role":"Codex","text":"Intermediate reply"},
                {"role":"You","text":"Intermediate request"},
                {"role":"Codex","text":"Latest safe answer"},
                {"role":"You","text":"Excluded\n-----BEGIN PRIVATE KEY-----"},
                {"role":"Codex","text":"Excluded\n-----BEGIN PRIVATE KEY-----"}
            ]})
        )));
        assert_eq!(item["original"], "First request");
        assert!(item["latest"].is_null());
        assert_eq!(item["replies"], json!(["Latest safe answer"]));
        assert!(!item.to_string().contains("Intermediate"));
    }

    #[test]
    fn incomplete_pages_keep_only_recent_sanitized_evidence() {
        assert!(excerpt("Please check this\n-----BEGIN PRIVATE KEY-----\nfixture").is_none());
        assert!(excerpt("Example\n-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n-----END OPENSSH PRIVATE KEY-----").is_none());
        let mut task = json!({});
        let mut pages = 0;
        let deadline = Instant::now() + Duration::from_secs(10);
        let complete = project_context(&mut task, deadline, |_| {
            pages += 1;
            Ok(json!({"nextCursor":pages.to_string(),"messages":[
                {"role":"You","text":"Compare /workspace/demo/a and C:\\demo\\b"},
                {"role":"Codex","text":"See https://example.invalid/path\nAPI_KEY=private"},
                {"role":"You","text":"<send_user_message_question_reply>"},
                {"role":"Codex","text":"::browser-complete"}
            ]}))
        });
        assert_eq!(pages, MAX_PAGES);
        assert!(!complete && task["original"].is_null());
        // Even a message resembling a tool marker consumes its position.
        assert!(task["latest"].is_null());
        assert_eq!(task["replies"], json!(["See …\n…"]));
        assert!(!project_context(&mut task, Instant::now(), |_| panic!(
            "past deadline"
        )));
    }

    #[test]
    fn incomplete_history_cannot_establish_request_positions() {
        for page in [
            json!({"messages":[{"role":"You","text":"Middle"},{"role":"You","text":"Last"}]}),
            json!({"nextCursor":null,"messages":[{"role":"You","text":"First"},{"role":"You","text":"Middle"}]}),
            json!({"nextCursor":null,"messages":[{"role":"You","text":"Middle"},{"role":"You","text":"Last"}]}),
        ] {
            let mut item = json!({"expectedRequests":3});
            let deadline = Instant::now() + Duration::from_secs(10);
            assert!(!project_context(&mut item, deadline, |_| Ok(page.clone())));
            assert!(item["original"].is_null() && item["latest"].is_null());
        }
        let mut item = json!({});
        let deadline = Instant::now() + Duration::from_secs(10);
        assert!(!project_context(&mut item, deadline, |_| Ok(json!({
            "messages":[{"role":"You","text":"Middle"},{"role":"You","text":"Last"}]
        }))));
        assert!(item["original"].is_null());
    }

    #[test]
    fn interrupted_pagination_never_promotes_a_middle_request() {
        let mut malformed = json!({});
        let deadline = Instant::now() + Duration::from_secs(10);
        assert!(!project_context(&mut malformed, deadline, |_| Ok(json!({
            "nextCursor":42,"messages":[
                {"role":"You","text":"Intermediate"},
                {"role":"You","text":"Latest"}
            ]
        }))));
        assert!(malformed["original"].is_null());
        assert_eq!(malformed["latest"], "Latest");
        for empty in [true, false] {
            let mut item = json!({});
            let deadline = Instant::now() + Duration::from_secs(10);
            assert!(!project_context(&mut item, deadline, |cursor| {
                if cursor.is_none() {
                    return Ok(json!({"nextCursor":"opaque","messages":[
                        {"role":"You","text":"Intermediate"},
                        {"role":"You","text":"Latest"}
                    ]}));
                }
                if empty {
                    Ok(json!({"messages":[],"nextCursor":null}))
                } else {
                    anyhow::bail!("Disconnected")
                }
            }));
            assert!(item["original"].is_null());
            assert_eq!(item["latest"], "Latest");
        }
    }

    #[test]
    fn child_threads_and_orphans_do_not_consume_briefing_slots() -> Result<()> {
        let (_dir, b, mut settings) = fixture()?;
        settings.chats = true;
        for (id, parent) in [
            ("root", None),
            ("child", Some("root")),
            ("grandchild", Some("child")),
            ("orphan", Some("missing")),
        ] {
            b.store.put(
                &json!({"id":id,"instanceId":"work","threadId":id,"attachedParentId":parent}),
            )?;
        }
        let input = b.briefing(&settings, "", &live(), &Value::Null)?;
        assert_eq!(input.chats.len(), 1);
        assert_eq!(input.snapshot["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(input.snapshot["tasks"][0]["id"], "root");
        Ok(())
    }

    #[test]
    fn repository_scope_matches_board_and_pending_git_metadata() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        for (id, env) in [
            ("repo", "local"),
            ("pending", "local"),
            ("remote", "wsl:demo"),
        ] {
            let mut task = json!({"id":id,"instanceId":"work","projectFolder":"/workspace/demo","environmentId":env,"updatedAt":now()/1000});
            if id != "pending" {
                task["repo"] = json!({"host":"github.com","owner":"sample","name":"demo"});
            }
            b.store.put(&task)?;
        }
        let snapshot = b.snapshot()?;
        let key = text(&snapshot["tasks"][0]["repository"]);
        assert_eq!(key, "sample/demo");
        assert_eq!(
            b.briefing(&settings, key, &live(), &Value::Null)?.finish()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let remote = b
            .briefing(
                &settings,
                r#"["wsl:demo","sample/demo"]"#,
                &live(),
                &Value::Null,
            )?
            .finish();
        assert_eq!(remote["tasks"][0]["id"], "remote");
        Ok(())
    }

    #[test]
    fn attached_chat_can_supply_repository_but_not_report_content() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        b.store.put(&json!({"id":"root","instanceId":"work","projectFolder":"/workspace/demo","updatedAt":now()/1000}))?;
        b.store.put(&json!({"id":"child","attachedParentId":"root","instanceId":"work","projectFolder":"/workspace/demo",
            "repo":{"host":"github.com","owner":"sample","name":"mobile"},"updatedAt":now()/1000}))?;
        let data = b
            .briefing(&settings, "sample/mobile", &live(), &Value::Null)?
            .finish();
        assert_eq!(data["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(data["tasks"][0]["id"], "root");
        Ok(())
    }

    #[test]
    fn full_windows_keep_dated_auto_resolutions_without_claiming_delivery() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        let mut window = Window {
            compare: Comparison::Dates,
            ..live()
        };
        let task = json!({"id":"old","instanceId":"work","updatedAt":1,
            "autoResolve":{"state":"resolved"},"resolutionEvents":[{"event":"auto-resolved","at":window.to-10}]});
        b.store.put(&task)?;
        let first = b.briefing(&settings, "", &window, &Value::Null)?.finish();
        assert_eq!(first["tasks"][0]["done"], false);
        window.compare = Comparison::Overlapping;
        let second = b
            .briefing(&settings, "", &window, &first["states"])?
            .finish();
        assert_eq!(second["tasks"][0]["changed"], true);
        assert_eq!(second["tasks"][0]["done"], false);
        window.compare = Comparison::Incremental;
        window.from = window.to + 1;
        window.to += 1_000;
        let since = b
            .briefing(&settings, "", &window, &second["states"])?
            .finish();
        assert_eq!(since["tasks"], json!([]));
        Ok(())
    }

    #[test]
    fn auto_resolution_after_checkpoint_is_an_update_only_once() -> Result<()> {
        let (_dir, b, mut settings) = fixture()?;
        settings.chats = true;
        for id in ["closed", "merged"] {
            b.store
                .put(&json!({"id":id,"instanceId":"work","pullState":"open"}))?;
        }
        let first = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        for id in ["closed", "merged"] {
            b.store.put(
                &json!({"id":id,"instanceId":"work","threadId":id,"pullState":id,
                "mergedAt":"2020-01-01T10:00:00Z","autoResolve":{"state":"resolved"}}),
            )?;
        }
        let input = b.briefing(&settings, "", &live(), &first["states"])?;
        assert!(input.chats.is_empty());
        let second = input.finish();
        let rows = second["tasks"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        for row in rows {
            assert_eq!(row["state"], "Activity recorded");
            assert_eq!(row["done"], false);
            assert_eq!(row["changed"], true);
            assert!(row["at"].is_null());
        }
        let third = b
            .briefing(&settings, "", &live(), &second["states"])?
            .finish();
        assert_eq!(third["tasks"], json!([]));
        Ok(())
    }

    #[test]
    fn old_approval_survives_metadata_changes_but_a_new_turn_is_fresh() -> Result<()> {
        let (_dir, b, mut settings) = fixture()?;
        settings.notes = true;
        let mut task = json!({"id":"task","instanceId":"work","updatedAt":1,
            "turn":{"id":"a"},"codexStatus":"Waiting for approval"});
        b.store.put(&task)?;
        let first = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        task["userMessageCount"] = json!(2);
        task["customTitle"] = json!("Renamed");
        task["note"] = json!("Updated");
        task["pullState"] = json!("open");
        task["updatedAt"] = json!(now() / 1000);
        b.store.put(&task)?;
        let second = b
            .briefing(&settings, "", &live(), &first["states"])?
            .finish();
        let item = &second["tasks"][0];
        assert_eq!(item["changed"], true);
        assert_eq!(item["requestNew"], false);
        assert_eq!(item["requestAt"], 1000);
        let mut recap = live();
        recap.compare = Comparison::Dates;
        recap.earlier = false;
        let within_day = b
            .briefing(&settings, "", &recap, &second["states"])?
            .finish();
        assert_eq!(within_day["tasks"][0]["changed"], true);
        assert_eq!(within_day["tasks"][0]["requestNew"], false);
        recap.from = 500;
        let wider = b
            .briefing(&settings, "", &recap, &second["states"])?
            .finish();
        assert_eq!(wider["tasks"][0]["requestNew"], true);
        task["turn"]["id"] = json!("b");
        b.store.put(&task)?;
        let third = b
            .briefing(&settings, "", &live(), &second["states"])?
            .finish();
        assert_eq!(third["tasks"][0]["requestNew"], true);
        Ok(())
    }

    #[test]
    fn loaded_history_retains_dated_activity_without_completion() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        let yesterday = Board::day_start(Local::now().date_naive() - Days::new(1));
        let mut task = json!({"id":"cached","instanceId":"work","updatedAt":yesterday/1000});
        place(&mut task, "resolved");
        b.store.put(&task)?;
        let window = Window {
            from: yesterday,
            to: yesterday + 60000,
            historical: true,
            compare: Comparison::Dates,
            earlier: false,
        };
        let data = b.briefing(&settings, "", &window, &Value::Null)?.finish();
        assert_eq!(data["tasks"][0]["state"], "Activity recorded");
        assert_eq!(data["tasks"][0]["done"], false);
        Ok(())
    }

    #[test]
    fn recently_linked_todo_provides_a_visible_repository_alias() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        b.store.put(&json!({"id":"linked","instanceId":"work","projectFolder":"/workspace/demo","updatedAt":1,"todoLinkedAt":now()/1000,"repo":{"owner":"demo","name":"project"}}))?;
        b.store.put(&json!({"id":"new","instanceId":"work","projectFolder":"/workspace/demo","updatedAt":now()/1000}))?;
        let data = b
            .briefing(&settings, "demo/project", &live(), &Value::Null)?
            .finish();
        assert!(data["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["id"] == "new"));
        Ok(())
    }

    #[test]
    fn unloaded_repository_does_not_hide_a_visible_folder_chat() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        b.store.put(&json!({"id":"old","instanceId":"work","projectFolder":"/workspace/demo","updatedAt":1,"repo":{"owner":"demo","name":"old"}}))?;
        b.store.put(&json!({"id":"new","instanceId":"work","projectFolder":"/workspace/demo","updatedAt":now()/1000}))?;
        let data = b
            .briefing(&settings, "/workspace/demo", &live(), &Value::Null)?
            .finish();
        assert_eq!(data["tasks"][0]["id"], "new");
        Ok(())
    }

    #[test]
    fn reopened_then_auto_resolved_is_activity_not_delivery() -> Result<()> {
        let (_dir, b, settings) = fixture()?;
        b.store.put(&json!({"id":"again","instanceId":"work","autoResolve":{"state":"resolved"},
            "resolutionEvents":[{"event":"reopened","at":now()-3000},{"event":"auto-resolved","at":now()-1000}]}))?;
        let data = b.briefing(&settings, "", &live(), &Value::Null)?.finish();
        let item = &data["tasks"][0];
        assert_eq!(item["state"], "Activity recorded");
        assert_eq!(item["reopened"], true);
        assert_eq!(item["changed"], true);
        assert_eq!(item["done"], false);
        assert!(item["at"].is_null());
        Ok(())
    }

    #[test]
    fn changing_custom_home_does_not_share_the_previous_cache() -> Result<()> {
        let (_dir, mut b, mut settings) = fixture()?;
        settings.chats = true;
        b.profiles[0]["custom"] = json!(true);
        b.merge(
            &b.profiles[0],
            vec![json!({"threadId":"demo","title":"Sample task","updatedAt":now()/1000})],
            &HashMap::new(),
        )?;
        assert_eq!(
            b.briefing(&settings, "", &live(), &Value::Null)?
                .chats
                .len(),
            1
        );
        assert!(b.snapshot()?["tasks"][0].get("briefingSource").is_none());
        b.profiles[0]["home"] = json!("/workspace/other");
        let input = b.briefing(&settings, "", &live(), &Value::Null)?;
        assert!(input.chats.is_empty());
        assert_eq!(input.finish()["tasks"], json!([]));
        b.merge(
            &b.profiles[0],
            vec![json!({"threadId":"demo","title":"Rediscovered","updatedAt":now()/1000})],
            &HashMap::new(),
        )?;
        assert_eq!(
            b.briefing(&settings, "", &live(), &Value::Null)?
                .chats
                .len(),
            1
        );
        Ok(())
    }
}
