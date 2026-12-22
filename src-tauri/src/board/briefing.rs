//! Evidence for on-demand briefings. Keep board decisions separate from
//! timestamps describing activity in the linked Codex thread or GitHub.
use super::*;
use crate::briefing::Settings as BriefingSettings;
use std::cmp::Reverse;

const MAX_TASKS: usize = 60;
const MAX_CHATS: usize = 12;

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

impl Board {
    pub(crate) fn briefing(
        &self,
        settings: &BriefingSettings,
        project: &str,
    ) -> Result<BriefingInput> {
        let current = Local::now();
        let today = Self::day_start(current.date_naive());
        let yesterday = Self::day_start(current.date_naive() - Days::new(1));
        let window = yesterday..today;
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
        // Match the visible board's folder fallback for chats that haven't
        // received Git metadata yet. Scope checks still precede inclusion.
        let mut repositories = HashMap::new();
        if !project.is_empty() {
            for row in self.visible()? {
                if let (Some(repo), Some(folder)) = (
                    repository_name(&row),
                    row["projectFolder"].as_str().filter(|s| !s.is_empty()),
                ) {
                    repositories
                        .insert(environment_key(&row, folder), environment_key(&row, &repo));
                }
            }
        }
        let mut unverified = false;
        for task in self.store.tasks()? {
            // Mirror the default board: child chats belong to the parent,
            // and orphans stay hidden. Neither should consume a task slot.
            if !self.settings.visible(&task) || !text(&task["attachedParentId"]).is_empty() {
                continue;
            }
            let Ok(source) = profile(&self.profiles, &task["instanceId"]) else {
                continue;
            };
            if (!settings.other && task["instanceId"] != settings.instance_id)
                || (!project.is_empty() && project_key(&task, &repositories) != project)
            {
                continue;
            }
            if source_key(source).is_some_and(|key| task["briefingSource"] != key) {
                unverified = true;
                continue;
            }
            let lane = self.task_column(&task);
            let resolved = lane == "resolved";
            let merged = chrono::DateTime::parse_from_rfc3339(text(&task["mergedAt"]))
                .ok()
                .filter(|_| task["pullState"] == "merged")
                .map(|d| d.timestamp_millis());
            let events = task["resolutionEvents"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            let manual = events
                .last()
                .filter(|e| task["manualDone"] == true && e["event"] == "marked resolved")
                .and_then(|e| e["at"].as_i64());
            let merge_at = merged.filter(|at| window.contains(at));
            let at = merge_at.or_else(|| manual.filter(|at| window.contains(at)));
            // A turn finishing, an automatic resolution, or a status refresh
            // isn't evidence that work was delivered yesterday.
            if resolved && at.is_none() {
                continue;
            }
            let status = if resolved {
                if merge_at.is_some() {
                    "Merged".into()
                } else {
                    "Marked resolved".into()
                }
            } else {
                state(&task, lane, &columns)
            };
            let priority = at.is_some()
                || matches!(
                    status.as_str(),
                    "Waiting for input" | "Waiting for approval" | "Failed"
                );
            let updated = (task["updatedAt"].as_f64().unwrap_or_default() * 1000.) as i64;
            let title = task
                .get("customTitle")
                .filter(|v| v.is_string())
                .unwrap_or(&task["title"]);
            let recent_events: Vec<_> = events
                .iter()
                .filter(|e| e["at"].as_i64().is_some_and(|at| at >= yesterday))
                .collect();
            let mut item = json!({
                "id":task["id"], "instance":source["name"], "title":clipped(title,240),
                "project":clipped(&task["project"],120), "state":status, "done":resolved,
                "at":at, "updatedAt":updated, "mergedAt":merged,
                "pullState":task["pullState"], "pr":task["pull"]["number"],
                "pullTitle":clipped(&task["pullTitle"],240), "codexStatus":task["codexStatus"],
                "reopened":task["reopened"]==true, "events":recent_events,
            });
            if settings.notes && task["note"].is_string() {
                item["note"] = json!(clipped(&task["note"], 600));
            }
            let thread = task["threadId"]
                .as_str()
                .filter(|_| settings.chats && !resolved)
                .map(str::to_owned);
            rows.push((
                Reverse((priority, at.unwrap_or(updated))),
                item,
                source,
                thread,
            ));
        }
        if unverified {
            warnings.push("Skipped tasks whose source could not be verified.".into());
        }
        if self.days == 0 {
            warnings.push("Yesterday’s history may be incomplete. Load more history on the board and regenerate.".into());
        }
        rows.sort_by_key(|r| r.0);
        if rows.len() > MAX_TASKS {
            warnings.push(format!(
                "Showing {MAX_TASKS} of {} tasks. Narrow the project for more detail.",
                rows.len()
            ));
            rows.truncate(MAX_TASKS);
        }
        let mut tasks = vec![];
        let mut chats = vec![];
        let mut chat_count = 0;
        for (_, item, source, thread) in rows {
            if let Some(thread) = thread {
                chat_count += 1;
                if chats.len() < MAX_CHATS {
                    chats.push((tasks.len(), source.clone(), thread));
                }
            }
            tasks.push(item);
        }
        if chat_count > MAX_CHATS {
            warnings.push(format!("Chat context limited to {MAX_CHATS} open tasks."));
        }
        Ok(BriefingInput {
            snapshot: json!({"yesterdayStart":yesterday,"todayStart":today,"asOf":current.timestamp_millis(),"tasks":tasks}),
            warnings,
            chats,
        })
    }
}

impl BriefingInput {
    /// Called only after dropping the engine lock. Even local conversation
    /// history may need a socket round-trip or a WSL process.
    pub(crate) fn finish(mut self) -> Value {
        let mut missing = false;
        for (index, source, thread) in self.chats {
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
            notes: false,
            chats: false,
            other: false,
        };
        Ok((dir, b, settings))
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
        let snapshot = b.briefing(&settings, "")?.finish();
        assert!(text(&snapshot["warning"]).contains("Load more history"));
        let rows = &snapshot["tasks"];
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["state"], "Marked resolved");
        assert_eq!(rows[0]["at"], today - 1);
        assert_eq!(rows[1]["state"], "Merged");
        assert_eq!(rows[1]["at"], yesterday);

        let mut b = b;
        b.settings.resolve_pulls = false;
        let mixed = b.briefing(&settings, "")?.finish();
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
        let reopened = b.briefing(&settings, "")?.finish();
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
    fn filters_before_chat_access_and_respects_context_settings() -> Result<()> {
        let (dir, b, mut settings) = fixture()?;
        for instance in ["work", "personal", "disabled"] {
            b.store.put(
                &json!({"id":instance,"instanceId":instance,"threadId":"thread",
              "projectFolder":"/workspace/demo","project":"Demo","codexStatus":"Waiting for input",
              "note":"sample note","prompt":"raw prompt","title":"Sample task"}),
            )?;
        }
        let input = b.briefing(&settings, "/workspace/demo")?;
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
        assert!(b.briefing(&settings, "other")?.finish()["tasks"]
            .as_array()
            .unwrap()
            .is_empty());

        let history = rusqlite::Connection::open(dir.path().join("thread_history_1.sqlite"))?;
        history.execute_batch(r#"CREATE TABLE thread_items(thread_id,rollout_ordinal,item_type,item_json);
            INSERT INTO thread_items VALUES('thread',1,'agentMessage','{"type":"agentMessage","text":"Which limit?"}');"#)?;
        settings.notes = true;
        settings.chats = true;
        let item = &b.briefing(&settings, "")?.finish()["tasks"][0];
        assert_eq!(item["note"], "sample note");
        assert_eq!(item["messages"][0]["text"], "Which limit?");
        settings.other = true;
        assert_eq!(b.briefing(&settings, "")?.chats.len(), 2);
        Ok(())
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
        let input = b.briefing(&settings, "")?;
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
            b.briefing(&settings, key)?.finish()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let remote = b
            .briefing(&settings, r#"["wsl:demo","sample/demo"]"#)?
            .finish();
        assert_eq!(remote["tasks"][0]["id"], "remote");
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
        assert_eq!(b.briefing(&settings, "")?.chats.len(), 1);
        assert!(b.snapshot()?["tasks"][0].get("briefingSource").is_none());
        b.profiles[0]["home"] = json!("/workspace/other");
        let input = b.briefing(&settings, "")?;
        assert!(input.chats.is_empty());
        assert_eq!(input.finish()["tasks"], json!([]));
        b.merge(
            &b.profiles[0],
            vec![json!({"threadId":"demo","title":"Rediscovered","updatedAt":now()/1000})],
            &HashMap::new(),
        )?;
        assert_eq!(b.briefing(&settings, "")?.chats.len(), 1);
        Ok(())
    }
}
