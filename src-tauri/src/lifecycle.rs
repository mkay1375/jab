use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub enabled: bool,
    pub show_generated: bool,
    pub generated_enabled: bool,
    pub generated_delay_seconds: i64,
    pub keep_running_open: bool,
    pub keep_failed_open: bool,
    pub keep_waiting_open: bool,
    pub resolve_pulls: bool,
    pub delay_seconds: i64,
    pub short_task_seconds: i64,
    pub max_user_messages: i64,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            show_generated: false,
            generated_enabled: true,
            generated_delay_seconds: 30,
            keep_running_open: false,
            keep_failed_open: true,
            keep_waiting_open: true,
            resolve_pulls: true,
            delay_seconds: 30,
            short_task_seconds: 120,
            max_user_messages: 3,
        }
    }
}
impl Settings {
    pub fn parse(input: &Value) -> Result<Self> {
        let s: Self = serde_json::from_value(input.clone())?;
        ensure!(
            (1..=3600).contains(&s.delay_seconds)
                && (1..=3600).contains(&s.generated_delay_seconds)
                && (1..=86400).contains(&s.short_task_seconds)
                && (0..=1000000).contains(&s.max_user_messages),
            "Invalid auto-resolve limits"
        );
        Ok(s)
    }
    pub fn enabled_for(&self, t: &Value) -> bool {
        t["autoResolveOverride"]
            .as_bool()
            .unwrap_or(if t["codexGenerated"] == true {
                self.generated_enabled
            } else {
                self.enabled
            })
    }

    pub fn visible(&self, t: &Value) -> bool {
        self.show_generated || t["codexGenerated"] != true
    }

    fn generated_eligible(&self, t: &Value) -> bool {
        self.visible(t)
            && self.enabled_for(t)
            && t["later"] != true
            && !t["columnId"].is_string()
            && t["manualDone"] != true
            && self.generated_status_allowed(t)
    }

    pub fn protects_running(&self, t: &Value) -> bool {
        self.keep_running_open && t["codexGenerated"] == true && running(t)
    }

    fn generated_status_allowed(&self, t: &Value) -> bool {
        match t["codexStatus"].as_str() {
            _ if running(t) => !self.keep_running_open,
            Some("Last turn completed") => true,
            Some("Last turn failed" | "Codex reported an error") => !self.keep_failed_open,
            Some("Waiting for input" | "Waiting for approval") => !self.keep_waiting_open,
            _ => false,
        }
    }

    pub fn keep_countdown(&self, task: &Value) -> bool {
        if task["codexGenerated"] == true {
            return self.generated_eligible(task);
        }
        let pr = task["autoResolve"]["reason"].is_string();
        self.enabled_for(task)
            && (self.resolve_pulls || (!closed(task) && !pr))
            && (pr
                || task["userMessageCount"]
                    .as_i64()
                    .is_some_and(|n| n <= self.max_user_messages))
    }
}

fn running(t: &Value) -> bool {
    matches!(
        t["codexStatus"].as_str(),
        Some("Codex running" | "Last recorded turn is in progress")
    )
}

pub fn active(t: &Value) -> bool {
    let status = t["codexStatus"].as_str().unwrap_or_default();
    [
        "in progress",
        "Codex running",
        "Waiting for input",
        "Waiting for approval",
    ]
    .iter()
    .any(|x| status.contains(x))
}
pub fn closed(t: &Value) -> bool {
    matches!(t["pullState"].as_str(), Some("merged" | "closed"))
}
pub fn cancel(t: &mut Value) {
    if matches!(
        t["autoResolve"]["state"].as_str(),
        Some("pending" | "resolved")
    ) {
        t["autoResolve"]["state"] = json!("cancelled");
        if !t["autoResolve"]["reason"].is_null() {
            t["reopened"] = json!(true);
        }
    }
}
fn pending(id: Value, seconds: i64, now: i64) -> Value {
    let delay = seconds * 1000;
    json!({"turnId":id,"state":"pending","deadline":now+delay,"delayMs":delay})
}
pub fn pull_change(t: &mut Value, old: &Value, s: &Settings, now: i64) {
    if t["codexGenerated"] == true {
        return;
    }
    if t["pullState"] == "open" && t["autoResolve"]["reason"] == "close" {
        cancel(t)
    }
    if !closed(t)
        || t["pullState"] == old["pullState"]
        || t["manualDone"] == true
        || t["later"] == true
    {
        return;
    }
    if !s.enabled_for(t) || !s.resolve_pulls {
        t["reopened"] = json!(true);
        return;
    }
    let reason = if t["pullState"] == "merged" {
        "merge"
    } else {
        "close"
    };
    let mut countdown = pending(
        json!(format!("{reason}:{}", Uuid::new_v4())),
        s.delay_seconds,
        now,
    );
    countdown["reason"] = json!(reason);
    countdown["sourceTurnId"] = t["turn"]["id"].clone();
    t["autoResolve"] = countdown;
}
// A generated run has one countdown across running, completion and any
// unchecked exceptions. A protected pause ends it so resuming starts fresh.
fn reconcile_generated(t: &mut Value, s: &Settings, now: i64) {
    if t["autoResolve"]["state"] == "resolved" && t["codexStatus"] == "Activity unavailable" {
        return;
    }
    // The live socket can report an active thread before its turn is listed.
    // Bind that timer (even a cancelled one) when its ID becomes available.
    let id = t["turn"]["id"].clone();
    let current = &t["autoResolve"];
    let same = current["generatedStatus"].is_string()
        && (id == current["sourceTurnId"] || current["sourceTurnId"].is_null() || id.is_null());
    if same {
        if !id.is_null() {
            t["autoResolve"]["sourceTurnId"] = id;
        }
        let state = &t["autoResolve"]["state"];
        if state == "cancelled" {
            return;
        }
        if !s.generated_status_allowed(t) {
            // Clear the timer instead of recording a user cancellation.
            t["autoResolve"] = Value::Null;
            return;
        }
        if state == "pending" {
            if !s.generated_eligible(t) {
                cancel(t);
            } else if t["autoResolve"]["deadline"]
                .as_i64()
                .is_some_and(|d| now >= d)
            {
                t["autoResolve"]["state"] = json!("resolved");
            }
        }
        return;
    }
    cancel(t);
    if !s.generated_eligible(t)
        || (id.as_str().is_none_or(str::is_empty) && t["codexStatus"] != "Codex running")
    {
        return;
    }
    let mut countdown = pending(
        json!(Uuid::new_v4().to_string()),
        s.generated_delay_seconds,
        now,
    );
    countdown["sourceTurnId"] = id;
    countdown["generatedStatus"] = t["codexStatus"].clone();
    t["autoResolve"] = countdown;
}

pub fn reconcile(t: &mut Value, old: &Value, s: &Settings, now: i64) {
    if old["codexGenerated"] == true && t["codexGenerated"] != true {
        // A user continued this chat. A previous automation timer must never
        // close the new conversation, even if the old deadline has passed.
        t["autoResolve"] = Value::Null;
        t["reopened"] = json!(true);
    }
    let turn = &t["turn"];
    let resumed =
        (active(t) && !active(old) && (t["codexGenerated"] != true || t["manualDone"] == true))
            || (!turn.is_null() && !old["turn"].is_null() && turn["id"] != old["turn"]["id"]);
    if !old.is_null()
        && resumed
        && (t["manualDone"] == true || t["autoResolve"]["state"] == "resolved" || closed(t))
    {
        t["manualDone"] = json!(false);
        t["reopened"] = json!(true);
        cancel(t);
    }
    if t["codexGenerated"] == true {
        reconcile_generated(t, s, now);
        return;
    }
    let pr = t["autoResolve"]["reason"].is_string();
    let same = t["turn"]["id"] == t["autoResolve"]["turnId"];
    let within = t["userMessageCount"]
        .as_i64()
        .is_some_and(|n| (0..=s.max_user_messages).contains(&n));
    let allowed = s.enabled_for(t)
        && t["later"] != true
        && t["manualDone"] != true
        && (!closed(t) || s.resolve_pulls);
    let complete = t["codexStatus"] == "Last turn completed";
    if t["autoResolve"]["state"] == "pending" {
        if !allowed
            || (if pr {
                !s.resolve_pulls || active(t)
            } else {
                !within || !complete
            })
        {
            cancel(t)
        } else if t["autoResolve"]["deadline"]
            .as_i64()
            .is_some_and(|d| now >= d)
        {
            t["autoResolve"]["state"] = json!("resolved");
        }
    }
    let current = &t["autoResolve"];
    if (current["reason"] == "merge" && t["pullState"] == "merged")
        || (current["reason"] == "close"
            && (t["pullState"] == "closed" || current["state"] == "cancelled")
            && !(current["state"] == "cancelled" && t["turn"]["id"] != current["sourceTurnId"]))
    {
        return;
    }
    let turn = &t["turn"];
    if same || turn["id"].as_str().is_none_or(str::is_empty) {
        return;
    }
    if within && (!allowed || !complete) {
        return;
    }
    let eligible = match (turn["startedAt"].as_f64(), turn["completedAt"].as_f64()) {
        (Some(start), Some(end)) => {
            let duration = turn["durationMs"].as_f64().unwrap_or(end - start);
            within
                && end >= start
                && duration >= 0.
                && duration < (s.short_task_seconds * 1000) as f64
                && ((0.0..=30000.).contains(&(now as f64 - end)) || active(old))
                && !(t["pullState"] == "merged" && t["reopened"] != true)
        }
        _ => false,
    };
    t["autoResolve"] = if eligible {
        pending(turn["id"].clone(), s.delay_seconds, now)
    } else {
        json!({"turnId":turn["id"],"state":"skipped"})
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn short_turn_only_once() {
        let s = Settings::default();
        let mut t = json!({"codexStatus":"Last turn completed","userMessageCount":2,"turn":{"id":"a","startedAt":10,"completedAt":1000}});
        reconcile(&mut t, &Value::Null, &s, 1000);
        assert_eq!(t["autoResolve"]["deadline"], 31000);
        let mut copy = t.clone();
        cancel(&mut copy);
        reconcile(&mut copy, &t, &s, 31001);
        assert_eq!(copy["autoResolve"]["state"], "cancelled");
        reconcile(&mut t, &copy, &s, 31000);
        assert_eq!(t["autoResolve"]["state"], "resolved");
        let mut next = t.clone();
        next["codexStatus"] = json!("Codex running");
        reconcile(&mut next, &t, &s, 32000);
        assert_eq!(next["reopened"], true);
    }
    #[test]
    fn closed_pr_reopens() {
        let mut t = json!({"pullState":"closed"});
        pull_change(&mut t, &Value::Null, &Settings::default(), 10);
        assert_eq!(t["autoResolve"]["reason"], "close");
        let old = t.clone();
        t["pullState"] = json!("open");
        pull_change(&mut t, &old, &Settings::default(), 20);
        assert_eq!(t["autoResolve"]["state"], "cancelled");
    }
}

#[cfg(test)]
mod generated_tests {
    use super::*;
    fn status(t: &mut Value, status: &str, s: &Settings, now: i64) {
        let old = t.clone();
        t["codexStatus"] = json!(status);
        reconcile(t, &old, s, now);
    }
    #[test]
    fn generated_rules_follow_the_turn_and_phase() {
        let mut s = Settings {
            show_generated: true,
            enabled: false,
            ..Default::default()
        };
        let mut t = json!({"codexGenerated":true,"turn":{"id":"a"}});
        for state in [
            "Last turn failed",
            "Waiting for input",
            "Waiting for approval",
        ] {
            status(&mut t, state, &s, 1);
            assert!(t["autoResolve"].is_null());
        }
        s.keep_waiting_open = false;
        status(&mut t, "Waiting for input", &s, 2);
        assert_eq!(t["autoResolve"]["deadline"], 30002);
        let waiting_token = t["autoResolve"]["turnId"].clone();
        status(&mut t, "Codex running", &s, 30003);
        assert_eq!(t["autoResolve"]["state"], "resolved");
        status(&mut t, "Last turn completed", &s, 40000);
        assert_eq!(t["autoResolve"]["deadline"], 30002);
        assert_eq!(t["autoResolve"]["turnId"], waiting_token);
        assert_eq!(t["autoResolve"]["state"], "resolved");
        status(&mut t, "Activity unavailable", &s, 70001);
        assert_eq!(t["autoResolve"]["state"], "resolved");
        t["turn"]["id"] = json!("b");
        status(&mut t, "Last turn failed", &s, 71000);
        assert_ne!(t["autoResolve"]["state"], "resolved");
        s.keep_failed_open = false;
        s.generated_enabled = false;
        t["autoResolveOverride"] = json!(true);
        status(&mut t, "Last turn failed", &s, 72000);
        assert_eq!(t["autoResolve"]["state"], "pending");
        cancel(&mut t);
        status(&mut t, "Last turn failed", &s, 120000);
        assert_eq!(t["autoResolve"]["state"], "cancelled");
    }

    #[test]
    fn running_countdown_respects_each_keep_open_setting() {
        for (exception, failed) in [
            ("Last turn failed", true),
            ("Codex reported an error", true),
            ("Waiting for input", false),
            ("Waiting for approval", false),
        ] {
            for keep in [true, false] {
                let s = Settings {
                    show_generated: true,
                    enabled: false,
                    keep_failed_open: failed == keep,
                    keep_waiting_open: failed != keep,
                    ..Default::default()
                };
                let mut t = json!({"codexGenerated":true,"turn":{"id":"a"}});
                status(&mut t, "Codex running", &s, 0);
                let token = t["autoResolve"]["turnId"].clone();
                status(&mut t, "Last recorded turn is in progress", &s, 30000);
                assert_eq!(t["autoResolve"]["state"], "resolved");
                status(&mut t, exception, &s, 31000);
                assert_eq!(t["autoResolve"]["state"] == "resolved", !keep);
                status(&mut t, "Codex running", &s, 32000);
                assert_eq!(t["autoResolve"]["turnId"] != token, keep);
                assert_eq!(t["autoResolve"]["state"] == "pending", keep);
            }
        }
    }

    #[test]
    fn protected_running_waits_for_completion() {
        let mut s = Settings::parse(&json!({"showGenerated":true})).unwrap();
        assert!(!s.keep_running_open);
        s.keep_running_open = true;
        let mut t = json!({"codexGenerated":true});
        status(&mut t, "Codex running", &s, 0);
        assert!(t["autoResolve"].is_null());
        t["turn"] = json!({"id":"a"});
        status(&mut t, "Last recorded turn is in progress", &s, 40000);
        assert!(t["autoResolve"].is_null());
        status(&mut t, "Last turn completed", &s, 50000);
        assert_eq!(t["autoResolve"]["deadline"], 80000);
        status(&mut t, "Last turn completed", &s, 80000);
        assert_eq!(t["autoResolve"]["state"], "resolved");
        status(&mut t, "Codex running", &s, 81000);
        assert!(t["autoResolve"].is_null());
        s.keep_waiting_open = false;
        status(&mut t, "Waiting for approval", &s, 82000);
        assert_eq!(t["autoResolve"]["deadline"], 112000);
        status(&mut t, "Codex running", &s, 83000);
        assert!(t["autoResolve"].is_null());
    }

    #[test]
    fn early_completion_preserves_deadline_and_cancel() {
        let s = Settings {
            show_generated: true,
            ..Default::default()
        };
        let mut t = json!({"codexGenerated":true});
        status(&mut t, "Codex running", &s, 10);
        let mut cancelled = t.clone();
        cancel(&mut cancelled);
        t["turn"] = json!({"id":"a"});
        cancelled["turn"] = t["turn"].clone();
        status(&mut t, "Codex running", &s, 20);
        status(&mut cancelled, "Last turn completed", &s, 100);
        assert_eq!(cancelled["autoResolve"]["state"], "cancelled");
        cancelled["turn"]["id"] = json!("b");
        status(&mut cancelled, "Codex running", &s, 110);
        assert_eq!(cancelled["autoResolve"]["state"], "pending");
        status(&mut t, "Last turn completed", &s, 100);
        assert_eq!(t["autoResolve"]["deadline"], 30010);
        status(&mut t, "Last turn completed", &s, 30010);
        assert_eq!(t["autoResolve"]["state"], "resolved");
        t["turn"]["id"] = json!("b");
        status(&mut t, "Codex running", &s, 40000);
        assert_eq!(t["autoResolve"]["deadline"], 70000);
    }

    #[test]
    fn generated_chats_ignore_pr_changes_and_respect_placement() {
        let s = Settings {
            show_generated: true,
            ..Default::default()
        };
        assert!(Settings::parse(&json!({"generatedDelaySeconds":0})).is_err());
        let mut t = json!({"codexGenerated":true,"pullState":"merged","turn":{"id":"a"}});
        pull_change(&mut t, &Value::Null, &s, 0);
        assert!(t["autoResolve"].is_null());
        for key in ["later", "manualDone", "override"] {
            let mut item = t.clone();
            if key == "override" {
                item["autoResolveOverride"] = json!(false)
            } else {
                item[key] = json!(true)
            }
            status(&mut item, "Last turn completed", &s, 1);
            assert!(item["autoResolve"].is_null());
        }
    }
}
