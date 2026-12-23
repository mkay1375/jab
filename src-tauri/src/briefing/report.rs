use super::{codex, Settings};
use crate::board::{field, text};
use anyhow::{ensure, Context, Result};
use chrono::{Local, TimeZone};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

mod groups;
pub(super) use groups::regroup;
use groups::Group;

// Bound the two inputs separately. The catalog allocates each source a
// place before its work samples. The synthesis pass balances project detail.
const MAX_INPUT: usize = 192 * 1024;

// Keep status, references, evidence and timestamps under board control.
fn evidence(t: &Value) -> String {
    let mut parts = vec![format!(
        "{} · {} · {}",
        text(&t["instance"]),
        text(&t["title"]),
        text(&t["state"])
    )];
    let status = text(&t["codexStatus"]);
    if !status.is_empty() && status != text(&t["state"]) {
        parts.push(format!("Codex — {status}"));
    }
    for event in t["events"].as_array().into_iter().flatten() {
        if let Some(at) = event["at"]
            .as_i64()
            .and_then(|v| Local.timestamp_millis_opt(v).single())
        {
            parts.push(format!(
                "{} · {}",
                at.format("%Y-%m-%d %H:%M %:z"),
                text(&event["event"])
            ));
        }
    }
    if let Some(number) = t["pr"].as_u64() {
        parts.push(format!(
            "PR #{number} {} {}",
            text(&t["pullState"]),
            text(&t["pullTitle"])
        ));
    }
    if let Some(note) = t["note"].as_str().filter(|s| !s.is_empty()) {
        parts.push(format!("Note — {note}"));
    }
    for message in t["messages"].as_array().into_iter().flatten() {
        parts.push(format!(
            "{} — {}",
            text(&message["role"]),
            text(&message["text"])
        ));
    }
    parts.join("\n")
}
fn item(t: &Value, detail: &str) -> Value {
    json!({"id":t["id"],"title":t["title"],"project":t["project"],"detail":detail,
        "sourceId":t["sourceId"], "changed":t["changed"], "updatedAt":t["updatedAt"],
        "state":t["state"],"at":t["at"],"evidence":evidence(t)})
}
// Use numeric references scoped to this request. A model cannot substitute
// a task outside the evidence sample or change its identity, state or group.
struct Brief<'a> {
    input: Value,
    included: Vec<&'a Value>,
    active: HashSet<usize>,
    warning: String,
}

fn synthesis<'a>(snapshot: &Value, tasks: &'a [Value], groups: &[Group]) -> Result<Brief<'a>> {
    let by_source: HashMap<_, _> = groups
        .iter()
        .enumerate()
        .flat_map(|(i, g)| g.sources.iter().map(move |s| (s.id.as_str(), i)))
        .collect();
    let mut active = HashSet::new();
    let mut ranks = HashMap::new();
    let mut candidates = vec![];
    for t in tasks {
        let group = by_source[text(&t["sourceId"])];
        let changed = t["changed"] == true;
        if changed {
            active.insert(group);
        } else if snapshot["earlier"] != true || t["held"] == true {
            continue;
        }
        let rank = ranks.entry((group, changed)).or_insert(0usize);
        // First include a changed task per active group. The board sorts
        // direct requests first, then recent changes, then quiet work.
        let priority = if changed && *rank == 0 {
            0
        } else if matches!(
            text(&t["state"]),
            "Waiting for input" | "Waiting for approval"
        ) {
            1
        } else if changed {
            2
        } else {
            3
        };
        candidates.push((priority, *rank, group, t));
        *rank += 1;
    }
    candidates.sort_by_key(|&(priority, rank, _, _)| (priority, rank));
    let active_groups: Vec<_> = groups
        .iter()
        .enumerate()
        .filter(|(i, _)| active.contains(i))
        .map(|(i, g)| json!({"group":i,"name":g.name}))
        .collect();
    let mut input = json!({"from":snapshot["from"],"to":snapshot["to"],"earlier":snapshot["earlier"],
        "previous":snapshot["previous"],"activeGroups":active_groups,"tasks":[]});
    let mut size = serde_json::to_vec(&input)?.len();
    ensure!(
        size <= MAX_INPUT,
        "Too many active projects. Choose a smaller range."
    );
    let mut included = vec![];
    let count = candidates.len();
    let rows = input["tasks"].as_array_mut().unwrap();
    for (_, _, group, t) in candidates {
        let mut row = t.clone();
        let data = row.as_object_mut().context("Malformed briefing input.")?;
        data.remove("id");
        data.remove("sourceId");
        row["task"] = json!(rows.len());
        row["group"] = json!(group);
        size += serde_json::to_vec(&row)?.len() + 1;
        if size > MAX_INPUT {
            break;
        }
        included.push(t);
        rows.push(row);
    }
    ensure!(
        included.len() >= active.len(),
        "Too many active projects. Choose a smaller range."
    );
    let warning = if included.len() < count {
        format!(
            "Codex reviewed details for {} of {count} eligible tasks. All tasks remain listed.",
            included.len()
        )
    } else {
        String::new()
    };
    Ok(Brief {
        input,
        included,
        active,
        warning,
    })
}

pub(super) fn generate(
    home: &str,
    cfg: &Settings,
    snapshot: &Value,
    check: impl Fn() -> Result<()>,
) -> Result<Value> {
    let tasks = snapshot["tasks"].as_array().context("Missing tasks.")?;
    let inferred = groups::infer(home, cfg, snapshot, tasks)?;
    let mut groups = if cfg.group {
        groups::combine(&inferred, &snapshot["overrides"])
    } else {
        inferred.clone()
    };
    let brief = synthesis(snapshot, tasks, &groups)?;
    check()?;
    let answer = codex::run(home, cfg, codex::Stage::Briefing, &brief.input)?;
    let mut report = assemble(tasks, &mut groups, brief, &answer.body)?;
    if let Some(model) = answer.model {
        report["model"] = json!(model);
    }
    if cfg.group {
        report["suggestedGroups"] = groups::summarized(&report, &groups, inferred);
    }
    Ok(report)
}

fn assemble(
    tasks: &[Value],
    groups: &mut [Group],
    mut brief: Brief<'_>,
    answer: &Value,
) -> Result<Value> {
    for row in answer["summaries"]
        .as_array()
        .context("Missing project summaries.")?
    {
        let index = row["group"].as_u64().context("Invalid group reference.")? as usize;
        ensure!(
            brief.active.remove(&index),
            "Invalid or duplicate project summary."
        );
        groups[index].summary = field(&row["summary"], 400)?.into();
    }
    ensure!(
        brief.active.is_empty(),
        "Codex omitted a project summary. Try generating again."
    );
    let mut done = vec![];
    let mut open = vec![];
    for t in tasks {
        let detail = text(&t["state"]);
        if t["done"] == true {
            done.push(item(t, detail));
        } else {
            // A merge is a dated outcome even when the owner keeps the
            // task open. Keep the current lane and next steps independent.
            if t["at"].is_number() && t["at"] == t["mergedAt"] {
                let reference = t["pr"]
                    .as_u64()
                    .map(|n| format!("PR #{n}"))
                    .unwrap_or_else(|| "Pull request".into());
                let mut merged = item(t, "Task remains open.");
                merged["state"] = json!("Merged");
                merged["title"] = json!(format!("{reference} · {}", text(&t["title"])));
                done.push(merged);
            }
            open.push(item(t, detail));
        }
    }
    done.sort_by_key(|row| std::cmp::Reverse(row["at"].as_i64()));
    let mut next = vec![];
    let mut seen = HashSet::new();
    for step in answer["next"].as_array().context("Missing next steps.")? {
        let index = step["task"].as_u64().context("Invalid task reference.")? as usize;
        let t = brief
            .included
            .get(index)
            .context("Unknown task reference.")?;
        ensure!(
            next.len() < 3
                && seen.insert(index)
                && matches!(text(&step["level"]), "Confirmed" | "Likely"),
            "Invalid next step."
        );
        ensure!(
            t["done"] == false && t["held"] != true && t["state"] != "Activity recorded",
            "Next step must reference an open task."
        );
        // A task can have a new update but an old request. Keep the
        // update in its project even when the reader excludes carryover.
        if brief.input["earlier"] != true && t["requestNew"] == false {
            continue;
        }
        let mut row = item(t, field(&step["detail"], 240)?);
        row["requestNew"] = t["requestNew"].clone();
        row["requestAt"] = t["requestAt"].clone();
        row["title"] = json!(field(&step["title"], 140)?);
        row["level"] = step["level"].clone();
        next.push(row);
    }
    Ok(
        json!({"heading":field(&answer["heading"],160)?,"lead":field(&answer["lead"],320)?,
      "groups":groups,"done":done,"open":open,"next":next,"warning":brief.warning}),
    )
}

#[cfg(test)]
mod tests;
