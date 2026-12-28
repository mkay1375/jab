//! Model IDs are numeric references local to one generation. Check both
//! passes against the same sample, then bind only reviewed cards to task IDs.
use super::projects::{can_suggest, Project};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const NO_RESULT: &str = "برای این بازه نتیجهٔ مشخصی در گزارش ثبت نشده است.";
const IDLE: &str = "هنگام تهیهٔ گزارش، تسکی در حال اجرا نبود.";
const HISTORICAL: &str = "از داده‌های این بازه نمی‌توان تشخیص داد کدام تسک‌ها در حال اجرا بودند.";
const NO_ACTION: &str = "فعلاً پیگیری مشخصی پیشنهاد نمی‌شود.";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Piece {
    text: String,
    refs: Vec<usize>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Card {
    pub id: usize,
    done: Piece,
    doing: Piece,
    next: Piece,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Draft {
    threads: Vec<Piece>,
    card: Card,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    cards: Vec<Card>,
}

impl Piece {
    fn validate(&self, project: &Project, limit: usize) -> Result<()> {
        ensure!(
            !self.text.trim().is_empty()
                && self.text.encode_utf16().count() <= limit
                && !self.text.chars().any(char::is_control),
            "Invalid or oversized project paragraph."
        );
        let mut seen = HashSet::new();
        ensure!(
            self.refs
                .iter()
                .all(|id| seen.insert(id) && project.lookup.contains_key(id)),
            "Invalid or duplicate task reference in briefing."
        );
        Ok(())
    }

    fn bind(&self, project: &Project) -> Value {
        let ids: Vec<_> = self
            .refs
            .iter()
            .map(|id| &project.lookup[id]["id"])
            .collect();
        json!({"text": self.text, "refs": ids})
    }
}

impl Card {
    fn validate(&mut self, project: &Project, earlier: bool) -> Result<()> {
        ensure!(self.id == project.id, "Invalid project card reference.");
        self.done.validate(project, 1800)?;
        self.doing.validate(project, 800)?;
        self.next.validate(project, 800)?;
        // An open project may have no outcome yet. Do not retain uncited
        // claims, even when the model describes an apparent completion.
        if self.done.refs.is_empty() {
            self.done.text = NO_RESULT.into();
        }
        ensure!(
            self.doing.refs.is_empty() == (project.running() == 0)
                && self
                    .doing
                    .refs
                    .iter()
                    .all(|id| project.lookup[id]["running"] == true),
            "Invalid running task reference in briefing."
        );
        if self.doing.refs.is_empty() {
            self.doing.text = if project
                .lookup
                .values()
                .any(|t| t["historical"] == true || t["unverified"] == true)
            {
                HISTORICAL
            } else {
                IDLE
            }
            .into();
        }
        // Keep the entire claim or none of it. Removing just one citation
        // could leave a request in the text that the user opted out of.
        if self.next.refs.is_empty()
            || self
                .next
                .refs
                .iter()
                .any(|id| !can_suggest(project.lookup[id], earlier))
        {
            self.next.text = NO_ACTION.into();
            self.next.refs.clear();
        }
        Ok(())
    }

    pub fn bind(&self, project: &Project) -> Value {
        json!({"done": self.done.bind(project), "doing": self.doing.bind(project),
            "next": self.next.bind(project)})
    }

    pub fn for_ranking(&self, project: &Project) -> Value {
        json!({"id":self.id, "name":project.name, "done":self.done.text,
            "doing":self.doing.text,"next":self.next.text,"running":project.running(),
            "latest":project.tasks[0]["updated"]})
    }
}

pub(super) fn draft(body: Value, project: &Project, earlier: bool) -> Result<Draft> {
    let mut draft: Draft = serde_json::from_value(body).context("Invalid briefing draft.")?;
    ensure!(draft.threads.len() <= 4, "Too many project topics.");
    for thread in &draft.threads {
        thread.validate(project, 800)?;
        ensure!(!thread.refs.is_empty(), "Missing topic evidence.");
    }
    draft.card.validate(project, earlier)?;
    Ok(draft)
}

pub(super) fn reviewed(
    body: Value,
    projects: &[Project],
    earlier: bool,
) -> Result<HashMap<usize, Card>> {
    let review: Review = serde_json::from_value(body).context("Invalid briefing review.")?;
    let mut cards = HashMap::new();
    for mut card in review.cards {
        let project = projects
            .iter()
            .find(|p| p.id == card.id)
            .context("Unknown project in review.")?;
        card.validate(project, earlier)?;
        ensure!(
            cards.insert(card.id, card).is_none(),
            "Duplicate project in review."
        );
    }
    ensure!(cards.len() == projects.len(), "Missing project in review.");
    Ok(cards)
}
