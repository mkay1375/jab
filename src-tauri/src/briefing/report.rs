use crate::board::{field, text};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

// Keep status, references, evidence and timestamps under board control.
fn evidence(t: &Value) -> String {
    let mut parts = vec![format!("{} · {}", text(&t["instance"]), text(&t["state"]))];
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
        let section = if t["done"] == true {
            &mut done
        } else {
            &mut open
        };
        section.push(item(t, detail));
    }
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
