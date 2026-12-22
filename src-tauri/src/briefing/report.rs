use crate::board::{field, text};
use anyhow::{ensure, Context, Result};
use chrono::{Local, TimeZone};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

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
        "state":t["state"],"at":t["at"],"evidence":evidence(t)})
}
pub(super) fn assemble(snapshot: &Value, answer: Value) -> Result<Value> {
    let mut details = HashMap::new();
    for row in answer["items"]
        .as_array()
        .context("Missing briefing items")?
    {
        ensure!(
            details
                .insert(text(&row["id"]), field(&row["detail"], 600)?)
                .is_none(),
            "Duplicate briefing item."
        );
    }
    let tasks = snapshot["tasks"].as_array().context("Missing tasks")?;
    let mut done = vec![];
    let mut open = vec![];
    for t in tasks {
        let detail = details
            .remove(text(&t["id"]))
            .context("Codex omitted tasks. Try a smaller project.")?;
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
    ensure!(details.is_empty(), "Unknown task in briefing.");
    let mut next = vec![];
    let mut seen = HashSet::new();
    for step in answer["next"].as_array().context("Missing next steps")? {
        let id = text(&step["id"]);
        ensure!(
            next.len() < 3
                && seen.insert(id)
                && matches!(text(&step["level"]), "Confirmed" | "Likely" | "Suggested"),
            "Invalid next step."
        );
        let t = tasks
            .iter()
            .find(|t| t["done"] == false && t["id"] == id)
            .context("Next step must reference an open task.")?;
        let mut row = item(t, field(&step["detail"], 600)?);
        row["title"] = json!(field(&step["title"], 200)?);
        row["level"] = step["level"].clone();
        next.push(row);
    }
    Ok(
        json!({"heading":field(&answer["heading"],200)?,"lead":field(&answer["lead"],600)?,
      "done":done,"open":open,"next":next}),
    )
}

#[cfg(test)]
#[test]
fn dated_merge_is_visible_even_when_task_remains_open() -> Result<()> {
    let input = json!({"tasks":[{"id":"one","title":"Export","state":"Open","codexStatus":"Last turn interrupted","events":[{"event":"reopened","at":1201}],"done":false,"at":1200,"mergedAt":1200,"pr":7}]});
    let answer = json!({"heading":"Export merged","lead":"Review the follow-up.","items":[{"id":"one","detail":"Follow-up required"}],"next":[{"id":"one","title":"Review remaining work","detail":"Check why it reopened.","level":"Suggested"}]});
    let report = assemble(&input, answer)?;
    assert_eq!(report["done"][0]["state"], "Merged");
    assert_eq!(report["done"][0]["at"], 1200);
    assert_eq!(report["open"][0]["state"], "Open");
    for source in ["Export", "Last turn interrupted", "reopened"] {
        assert!(text(&report["next"][0]["evidence"]).contains(source));
    }
    Ok(())
}
