use super::{binding, generator, period::Plan, report, settings, Settings, GENERATING};
use crate::board::{text, Board};
use anyhow::{ensure, Context, Result};
use chrono::Local;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const HISTORY: &str = "briefing-history";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupEdit {
    project: String,
    generated_at: i64,
    names: BTreeMap<String, String>,
}

// Keep the comparison snapshots and group preferences on the newest entry
// for this permission scope. One SQLite write commits both history and the
// checkpoint. Recaps move the metadata without advancing the checkpoint.
pub(super) struct Archive {
    pub scope: Value,
    pub show_generated: bool,
    project: String,
    entries: Vec<Value>,
    memory: Value,
}

impl Archive {
    pub fn load(board: &Board, cfg: &Settings, project: &str) -> Result<Self> {
        ensure!(project.len() <= 32768, "Invalid project.");
        let scope = binding(board, cfg);
        let mut entries = match board.store.setting(HISTORY)? {
            Value::Array(entries) => entries,
            _ => vec![],
        };
        let mut memory = Value::Null;
        if let Some(first) = entries
            .iter_mut()
            .find(|e| e["scope"] == scope && e["project"] == project)
        {
            memory = first["memory"].take();
            // The original daily reports have a timestamp but no checkpoint.
            if memory.is_null()
                && first["report"]["range"].is_null()
                && first["report"]["generatedAt"].is_number()
            {
                memory = json!({"last":{"at":first["report"]["generatedAt"]}});
            }
        }
        let show_generated = board.settings.show_generated;
        if memory["hintsGenerated"] != show_generated && memory.is_object() {
            memory["hints"] = Value::Null;
        }
        Ok(Self {
            scope,
            show_generated,
            project: project.into(),
            entries,
            memory,
        })
    }
    fn matches(&self, e: &Value) -> bool {
        e["scope"] == self.scope && e["project"] == self.project
    }
    fn position(&self, id: i64) -> Result<usize> {
        self.entries
            .iter()
            .position(|e| self.matches(e) && e["report"]["generatedAt"] == id)
            .context("Briefing no longer available. Reload history.")
    }
    pub fn get(&self, id: i64) -> Result<&Value> {
        Ok(&self.entries[self.position(id)?]["report"])
    }
    pub fn baseline(&self) -> Option<i64> {
        self.memory["last"]["at"].as_i64()
    }
    fn prior(&self, plan: &Plan) -> &Value {
        if !plan.advance {
            &Value::Null
        } else if plan.replace.is_some() && plan.range == super::period::Range::Since {
            &self.memory["before"]
        } else {
            // Full daily windows retain their original start and compare
            // undated edits to the most recent snapshot, even on refresh.
            &self.memory["last"]
        }
    }
    pub fn previous_states(&self, plan: &Plan) -> &Value {
        if plan.advance {
            &self.prior(plan)["states"]
        } else {
            // Recaps use these only to date a matching request.
            &self.memory["last"]["states"]
        }
    }
    pub fn evidence_states(&self, plan: &Plan) -> std::borrow::Cow<'_, Value> {
        let original = self.previous_states(plan);
        if !plan.advance || plan.replace.is_none() || plan.range != super::period::Range::Since {
            return std::borrow::Cow::Borrowed(original);
        }
        // Keep the original comparison baseline. Use the replaced snapshot
        // only to preserve dates for activity already seen in this period.
        let mut states = original.clone();
        for (id, observed) in self.memory["last"]["states"]
            .as_object()
            .into_iter()
            .flatten()
        {
            if observed["signature"].is_string() {
                states[id.as_str()]["replaced"] = observed.clone();
            }
        }
        std::borrow::Cow::Owned(states)
    }
    pub fn context(&self, snapshot: &mut Value, plan: &Plan) {
        // Do not pass narrative derived from now-hidden chats to Codex.
        // Timestamps and local state comparisons stay usable.
        let prior = self.prior(plan);
        snapshot["previous"] = if prior["showGenerated"] == self.show_generated {
            prior["summary"].clone()
        } else {
            Value::Null
        };
        snapshot["hints"] = self.memory["hints"].clone();
        snapshot["overrides"] = self.memory["overrides"].clone();
    }
    pub fn insert(&mut self, plan: &Plan, mut report: Value, mut states: Value) -> Result<()> {
        if let Some(id) = plan.replace {
            self.entries.remove(self.position(id)?);
        }
        report["from"] = json!(plan.window.from);
        report["to"] = json!(plan.window.to);
        report["range"] = json!(plan.range);
        report["baseline"] = json!(plan.advance);
        report["earlier"] = json!(plan.window.earlier);
        if plan.advance {
            if plan.replace.is_none() {
                self.memory["before"] = self.memory["last"].take();
            } else if plan.range == super::period::Range::Since {
                // Compare the entire original period, but do not re-date an
                // edit already seen in the report that is being refreshed.
                for (id, current) in states.as_object_mut().into_iter().flatten() {
                    let old = &self.memory["last"]["states"][id.as_str()];
                    if !old["signature"].is_string() {
                        continue;
                    }
                    if old["signature"] == current["signature"] {
                        current["editObservedAt"] = old["editObservedAt"].clone();
                        if old["activityAt"].is_number() {
                            current["activityAt"] = old["activityAt"].clone();
                        }
                    } else if old["activityAt"].is_number()
                        && old["activityAt"] == current["activityAt"]
                    {
                        // The task may not have existed at the original start.
                        // Its changed signature still dates a newly observed edit.
                        current["editObservedAt"] = json!(plan.window.to);
                    }
                }
            }
            self.memory["last"] = json!({"at":plan.window.to,"states":states, "showGenerated":self.show_generated,
            "summary":{"heading":report["heading"],"lead":report["lead"]}});
        }
        let suggested = report
            .as_object_mut()
            .context("Invalid report.")?
            .remove("suggestedGroups")
            .unwrap_or_else(|| report["groups"].clone());
        if report["group"] == true {
            self.memory["hintsGenerated"] = json!(self.show_generated);
            for group in suggested.as_array().into_iter().flatten() {
                for source in group["sources"].as_array().into_iter().flatten() {
                    self.memory["hints"][text(&source["id"])] = group["name"].clone();
                }
            }
        }
        self.entries.insert(0,json!({"scope":self.scope,"project":self.project,"report":report,"suggested":suggested}));
        self.entries.truncate(30);
        Ok(())
    }
    pub(super) fn edit(&mut self, edit: GroupEdit) -> Result<()> {
        let index = self.position(edit.generated_at)?;
        let entry = &mut self.entries[index];
        let groups = entry["report"]["groups"]
            .as_array()
            .context("Generate a new briefing to edit groups.")?;
        let mut overrides = self.memory["overrides"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let mut owners = self.memory["overrideOwners"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let mut assignments = json!({});
        let mut destinations = std::collections::HashSet::new();
        let mut names = edit.names;
        let reset = names.is_empty();
        for group in groups {
            for source in group["sources"].as_array().into_iter().flatten() {
                let id = text(&source["id"]);
                if reset {
                    if !owners
                        .get(id)
                        .and_then(Value::as_i64)
                        .is_some_and(|at| at > edit.generated_at)
                    {
                        overrides.remove(id);
                        owners.remove(id);
                    }
                    continue;
                }
                let name = names.remove(id).context("Missing project name.")?;
                let clean = name.trim();
                ensure!(
                    !clean.is_empty()
                        && clean.encode_utf16().count() <= 120
                        && !clean.chars().any(char::is_control),
                    "Invalid project name."
                );
                // An older report can have stale names for unrelated
                // sources. Only persist deliberate changes to this report.
                if clean != text(&group["name"]) {
                    destinations.insert(clean.to_owned());
                }
                assignments[id] = json!(clean);
            }
            // Pin both sides of a split without replacing an explicit
            // correction made elsewhere for an unchanged member.
            if !reset {
                let sources = group["sources"].as_array().context("Missing sources.")?;
                if sources
                    .iter()
                    .any(|s| assignments[text(&s["id"])] != group["name"])
                {
                    for source in sources {
                        let id = text(&source["id"]);
                        if assignments[id] == group["name"] && !overrides.contains_key(id) {
                            overrides.insert(id.into(), group["name"].clone());
                            owners.insert(id.into(), json!(edit.generated_at));
                        }
                    }
                }
            }
        }
        ensure!(names.is_empty(), "Unknown project.");
        // Merging into an existing name must pin the destination too.
        // Other groups (even those with duplicate labels) keep their identity.
        if let Some(submitted) = assignments.as_object_mut() {
            submitted.retain(|_, name| destinations.contains(text(name)));
            for (id, name) in submitted.iter() {
                overrides.insert(id.clone(), name.clone());
                owners.insert(id.clone(), json!(edit.generated_at));
            }
        }
        self.memory["overrides"] = Value::Object(overrides);
        self.memory["overrideOwners"] = Value::Object(owners);
        if reset {
            entry["report"]["groups"] = entry["suggested"].clone();
        } else {
            report::regroup(&mut entry["report"], &assignments)?;
        }
        Ok(())
    }
    fn response(self) -> Value {
        let baseline = self.baseline();
        let scope = self.scope;
        let reports: Vec<_> = self
            .entries
            .into_iter()
            .filter(|e| e["scope"] == scope && e["project"] == self.project)
            .map(|mut e| e["report"].take())
            .collect();
        json!({"today":Local::now().date_naive().to_string(),"reports":reports,"baseline":baseline})
    }
    pub fn save(mut self, board: &Board) -> Result<Value> {
        let index = self
            .entries
            .iter()
            .position(|e| self.matches(e))
            .context("Missing briefing.")?;
        self.entries[index]["memory"] = self.memory.take();
        let mut list = Value::Array(self.entries);
        board.store.save_setting(HISTORY, &list)?;
        self.entries = std::mem::take(list.as_array_mut().unwrap());
        self.memory = self.entries[index]["memory"].take();
        Ok(self.response())
    }
}

pub fn history(board: &Board, project: &str) -> Result<Value> {
    let cfg = settings(board)?;
    if cfg.instance_id.is_empty() {
        return Ok(json!({"today":Local::now().date_naive().to_string(),"reports":[]}));
    }
    Ok(Archive::load(board, &cfg, project)?.response())
}

pub fn regroup(board: &Board, edit: GroupEdit) -> Result<Value> {
    let _job = GENERATING
        .try_lock()
        .map_err(|_| anyhow::anyhow!("A briefing is already being generated."))?;
    let cfg = settings(board)?;
    generator(board, &cfg)?;
    let mut archive = Archive::load(board, &cfg, &edit.project)?;
    archive.edit(edit)?;
    archive.save(board)
}
