use super::{codex, Settings};
use crate::board::{field, text};
use anyhow::{ensure, Context, Result};
use chrono::{Local, TimeZone};
use codex::{Answer, Stage};
use projects::Project;
use serde_json::{json, Value};
use std::collections::HashMap;

mod cards;
mod groups;
mod projects;
pub(super) use groups::regroup;
use groups::Group;

// Budget separately for the catalog and project evidence. The reviewer
// receives the same sample plus checked drafts.
const MAX_INPUT: usize = 192 * 1024;
const MAX_REVIEW: usize = MAX_INPUT + 128 * 1024;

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
        "running":t["running"] == true,"pending":projects::waiting(t),
        "state":t["state"],"at":t["at"],"evidence":evidence(t)})
}

fn assemble(tasks: &[Value], groups: &[Group], warning: &str) -> Value {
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
    json!({"narrative":true, "heading":"", "lead":"", "groups":groups,
      "done":done, "open":open, "next":[], "warning":warning})
}

pub(super) fn generate(
    home: &str,
    cfg: &Settings,
    snapshot: &Value,
    check: impl Fn() -> Result<()> + Sync,
) -> Result<Value> {
    generate_with(cfg, snapshot, |stage, input| {
        // Consent may have changed since the preceding call.
        check()?;
        codex::run(home, cfg, stage, input)
    })
}

type Agent<'a> = dyn Fn(Stage, &Value) -> Result<Answer> + Sync + 'a;

fn generate_with(
    cfg: &Settings,
    snapshot: &Value,
    run: impl Fn(Stage, &Value) -> Result<Answer> + Sync,
) -> Result<Value> {
    let tasks = snapshot["tasks"].as_array().context("Missing tasks.")?;
    let mut inferred = groups::infer(cfg.group, snapshot, tasks, |input| {
        Ok(run(Stage::Grouping, input)?.body)
    })?;
    let mut groups = if cfg.group {
        groups::combine(&inferred, &snapshot["overrides"])
    } else {
        inferred.clone()
    };
    let earlier = snapshot["earlier"] == true;
    let (projects, warning) = projects::prepare(tasks, &groups, earlier)?;
    let mut model = None;
    if !projects.is_empty() {
        let from = projects::timestamp(&snapshot["from"])?;
        let to = projects::timestamp(&snapshot["to"])?;
        let drafts = write_drafts(&projects, earlier, &from, &to, &run)?;
        let review = json!({"from":from,"to":to,"projects":projects,"drafts":drafts});
        ensure!(
            serde_json::to_vec(&review)?.len() <= MAX_REVIEW,
            "Project drafts too large. Choose a project or a smaller period."
        );
        let answer = run(Stage::Reviewer, &review)?;
        model = answer.model;
        let cards = cards::reviewed(answer.body, &projects, earlier)?;
        let order = rank(&projects, &cards, &from, &to, &run)?;
        // Bind before sorting since IDs reference the original group indexes.
        let bound: Vec<_> = projects
            .iter()
            .map(|p| (p.id, cards[&p.id].bind(p)))
            .collect();
        for (id, card) in bound {
            groups[id - 1].card = Some(card);
        }
        let mut indices: Vec<_> = groups.into_iter().enumerate().collect();
        indices.sort_by_key(|(i, _)| order.get(&(i + 1)).copied().unwrap_or(usize::MAX));
        groups = indices.into_iter().map(|(_, g)| g).collect();
    }
    let mut report = assemble(tasks, &groups, &warning);
    if let Some(model) = model {
        report["model"] = json!(model);
    }
    if cfg.group {
        // Preserve the AI order on reset, even after a manual rename.
        let positions: HashMap<_, _> = groups
            .iter()
            .enumerate()
            .flat_map(|(i, g)| g.sources.iter().map(move |s| (&s.id, i)))
            .collect();
        inferred.sort_by_key(|g| g.sources.iter().map(|s| positions[&s.id]).min());
        report["suggestedGroups"] = groups::summarized(&report, &groups, inferred);
    }
    Ok(report)
}

fn write_drafts(
    projects: &[Project],
    earlier: bool,
    from: &str,
    to: &str,
    run: &Agent,
) -> Result<Vec<cards::Draft>> {
    let write = |p: &Project| {
        let input = json!({"from":from,"to":to,"project":p});
        cards::draft(run(Stage::Writer, &input)?.body, p, earlier)
    };
    // Two independent projects at a time. Join all in-flight calls before
    // returning an error so a retry never leaves orphaned CLI processes.
    let mut drafts = vec![];
    for pair in projects.chunks(2) {
        if let [a, b] = pair {
            std::thread::scope(|scope| -> Result<()> {
                let worker = std::thread::Builder::new().spawn_scoped(scope, || write(b))?;
                let first = write(a);
                let second = worker
                    .join()
                    .map_err(|_| anyhow::anyhow!("Briefing writer stopped."))?;
                drafts.push(first?);
                drafts.push(second?);
                Ok(())
            })?;
        } else {
            drafts.push(write(&pair[0])?);
        }
    }
    Ok(drafts)
}

fn rank(
    projects: &[Project],
    cards: &HashMap<usize, cards::Card>,
    from: &str,
    to: &str,
    run: &Agent,
) -> Result<HashMap<usize, usize>> {
    if projects.len() == 1 {
        return Ok(HashMap::from([(projects[0].id, 0)]));
    }
    let summaries: Vec<_> = projects
        .iter()
        .map(|p| cards[&p.id].for_ranking(p))
        .collect();
    let answer = run(
        Stage::Ranker,
        &json!({"from":from,"to":to,"projects":summaries}),
    )?;
    let mut order = HashMap::new();
    let rows = answer.body["ranking"]
        .as_array()
        .context("Missing briefing ranking.")?;
    for (index, row) in rows.iter().enumerate() {
        let id = row["id"]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .context("Invalid project rank.")?;
        field(&row["reason"], 600)?;
        ensure!(
            cards.contains_key(&id) && order.insert(id, index).is_none(),
            "Invalid or duplicate project rank."
        );
    }
    ensure!(
        order.len() == projects.len(),
        "Codex omitted a project from the ranking."
    );
    Ok(order)
}

#[cfg(test)]
mod tests;
