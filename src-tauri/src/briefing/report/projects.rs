//! Produce a bounded, shared evidence sample for the writers and reviewer.
//! Only the native lookup contains task IDs or internal project references.
use super::{Group, MAX_INPUT};
use crate::board::text;
use anyhow::{ensure, Context, Result};
use chrono::{Local, TimeZone};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

const MAX_PROJECTS: usize = 32;

#[derive(Serialize)]
pub(super) struct Project<'a> {
    pub id: usize,
    pub name: &'a str,
    pub tasks: Vec<Value>,
    #[serde(skip)]
    pub lookup: HashMap<usize, &'a Value>,
}

impl Project<'_> {
    pub fn running(&self) -> usize {
        self.lookup
            .values()
            .filter(|t| t["running"] == true)
            .count()
    }
}

pub(super) fn timestamp(ms: &Value) -> Result<String> {
    let at = ms
        .as_i64()
        .and_then(|v| Local.timestamp_millis_opt(v).single())
        .context("Invalid briefing date.")?;
    Ok(at.to_rfc3339())
}

pub(super) fn waiting(t: &Value) -> bool {
    t["lane"] == "open"
        && matches!(
            text(&t["state"]),
            "Waiting for input" | "Waiting for approval"
        )
}

pub(super) fn can_suggest(t: &Value, earlier: bool) -> bool {
    t["held"] != true && (earlier || t["requestNew"] != false)
}

fn digest(id: usize, t: &Value, earlier: bool) -> Result<Value> {
    let merged = t["at"].is_number() && t["at"] == t["mergedAt"];
    let state = if t["running"] == true {
        "running"
    } else if merged {
        "merged"
    } else if t["done"] == true && t["state"] == "Marked resolved" {
        "marked"
    } else if t["events"]
        .as_array()
        .and_then(|e| e.last())
        .is_some_and(|e| e["event"] == "auto-resolved")
    {
        "auto"
    } else if t["held"] != true && t["state"] == "Activity recorded" {
        "activity"
    } else {
        "open"
    };
    // Never use a raw custom column key. Keep outstanding requests visible
    // without misclassifying them as active turns.
    let lane = match text(&t["lane"]) {
        "open" if waiting(t) && can_suggest(t, earlier) => text(&t["state"]),
        "open" if t["state"] == "Failed" => "Failed",
        "open" => "Open",
        "resolved" => "Resolved",
        "unknown" => "Unknown",
        _ => "On hold",
    };
    let mut replies = Vec::new();
    if let Some(note) = t["note"].as_str() {
        replies.push(format!("Board note: {note}"));
    }
    let include_chat = can_suggest(t, earlier);
    let mut latest = t["latest"].as_str();
    // Older, narrower grants supply just the most recent messages.
    if include_chat {
        for msg in t["messages"].as_array().into_iter().flatten() {
            match text(&msg["role"]) {
                "You" => latest = msg["text"].as_str(),
                "Codex" => replies.push(text(&msg["text"]).to_owned()),
                _ => {}
            }
        }
        replies.extend(
            t["replies"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|r| text(r).to_owned()),
        );
    }
    let mut row = json!({
        "task": id, "label": t["title"], "state": state, "lane": lane,
        "updated": timestamp(&t["updatedAt"])?, "replies": replies
    });
    if let Some(original) = t["original"].as_str().filter(|_| include_chat) {
        row["original"] = json!(original);
    }
    if let Some(request) = latest.filter(|_| include_chat) {
        row["latest"] = json!(request);
    }
    if t["reopened"] == true {
        row["reopenedThisPeriod"] = json!(true);
    }
    if t["pr"].is_u64() {
        row["pr"] = t["pr"].clone();
        row["pullState"] = t["pullState"].clone();
        row["mergedThisPeriod"] = json!(merged);
    }
    Ok(row)
}

pub(super) fn prepare<'a>(
    tasks: &'a [Value],
    groups: &'a [Group],
    earlier: bool,
) -> Result<(Vec<Project<'a>>, String)> {
    let by_source: HashMap<_, _> = groups
        .iter()
        .enumerate()
        .flat_map(|(i, g)| g.sources.iter().map(move |s| (s.id.as_str(), i)))
        .collect();
    let mut projects = Vec::new();
    let mut indexes = HashMap::new();
    let mut rows = vec![];
    for (i, t) in tasks.iter().enumerate() {
        if t["changed"] != true
            && t["running"] != true
            && !(earlier && waiting(t) && t["held"] != true)
        {
            continue;
        }
        let group = *by_source
            .get(text(&t["sourceId"]))
            .context("Unknown task project.")?;
        let (index, rank, has_change) = indexes.entry(group).or_insert_with(|| {
            projects.push(Project {
                id: group + 1,
                name: &groups[group].name,
                tasks: vec![],
                lookup: HashMap::new(),
            });
            (projects.len() - 1, 0usize, false)
        });
        // An older request may sort ahead of all recent activity. Reserve
        // the first actual change as well as every running task.
        let first_change = !*has_change && t["changed"] == true;
        *has_change |= first_change;
        let tier = if *rank == 0 || first_change || t["running"] == true {
            0
        } else if waiting(t) {
            1
        } else {
            2
        };
        rows.push((tier, *rank, *index, i + 1, t));
        *rank += 1;
    }
    ensure!(
        projects.len() <= MAX_PROJECTS,
        "More than {MAX_PROJECTS} active projects. Choose a project or a smaller period."
    );
    rows.sort_by_key(|&(tier, rank, ..)| (tier, rank));
    let total = rows.len();
    let mut size = serde_json::to_vec(&projects)?.len();
    let mut included = 0;
    for (tier, _, index, id, t) in rows {
        let row = digest(id, t, earlier)?;
        size += serde_json::to_vec(&row)?.len() + 1;
        if size > MAX_INPUT {
            ensure!(
                tier != 0,
                "Too much active work for one briefing. Choose a project or a smaller period."
            );
            break;
        }
        let project = &mut projects[index];
        project.tasks.push(row);
        project.lookup.insert(id, t);
        included += 1;
    }
    for p in &mut projects {
        // Local clock labels can repeat during a daylight-saving rollback.
        // Each task number was assigned above alongside its native lookup.
        p.tasks.sort_by_key(|row| {
            let id = row["task"].as_u64().unwrap() as usize;
            std::cmp::Reverse(p.lookup[&id]["updatedAt"].as_i64())
        });
    }
    let warning = if included < total {
        format!("Codex reviewed details for {included} of {total} eligible tasks. All tasks remain listed.")
    } else {
        String::new()
    };
    Ok((projects, warning))
}
