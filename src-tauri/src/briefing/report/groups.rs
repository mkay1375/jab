//! Grouping sees project metadata and work titles only. Assignments operate
//! on project references, never individual tasks or filesystem paths.
use super::{codex, Settings, MAX_INPUT};
use crate::board::{field, text};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub(super) struct Source {
    pub id: String,
    label: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Group {
    pub name: String,
    pub summary: String,
    pub sources: Vec<Source>,
}

fn catalog(tasks: &[Value], hints: &Value) -> Result<(Vec<Group>, Vec<Value>)> {
    let mut groups = vec![];
    let mut projects = vec![];
    let mut sources = HashMap::new();
    let mut titles = vec![];
    for t in tasks {
        let id = text(&t["sourceId"]);
        let (index, rank) = sources.entry(id).or_insert_with(|| {
            let index = projects.len();
            let label = text(&t["project"]).to_owned();
            let hinted = hints[id].as_str().unwrap_or(&label);
            projects.push(json!({"source":index, "project":label,
                "repository":t["repository"], "hint":hints[id], "work":[]}));
            groups.push(Group {
                name: hinted.to_owned(),
                summary: String::new(),
                sources: vec![Source {
                    id: id.into(),
                    label,
                }],
            });
            (index, 0)
        });
        titles.push((*rank, *index, t));
        *rank += 1;
    }
    // Reserve room for every project before sampling any titles. Even
    // thousands of tasks in the first project cannot crowd out the last.
    let mut size = serde_json::to_vec(&projects)?.len();
    ensure!(
        size <= MAX_INPUT,
        "Too many projects for one briefing. Choose a project."
    );
    titles.sort_by_key(|&(rank, _, _)| rank);
    for (_, index, t) in titles {
        let work = json!([t["title"], t["pullTitle"]]);
        size += serde_json::to_vec(&work)?.len() + 1;
        if size > MAX_INPUT {
            break;
        }
        projects[index]["work"].as_array_mut().unwrap().push(work);
    }
    Ok((groups, projects))
}

fn assign(groups: &mut [Group], answer: &Value) -> Result<()> {
    let mut seen = HashSet::new();
    for entry in answer["assignments"]
        .as_array()
        .context("Missing project assignments.")?
    {
        let index = entry["source"]
            .as_u64()
            .context("Invalid source reference.")? as usize;
        ensure!(seen.insert(index), "Duplicate Codex project assignment.");
        let group = groups.get_mut(index).context("Unknown Codex project.")?;
        let name = field(&entry["name"], 120)?.trim();
        ensure!(
            !name.chars().any(char::is_control),
            "Invalid Codex project name."
        );
        group.name = name.to_owned();
    }
    ensure!(
        seen.len() == groups.len(),
        "Codex omitted a project. Try generating again."
    );
    Ok(())
}

pub(super) fn infer(
    home: &str,
    cfg: &Settings,
    snapshot: &Value,
    tasks: &[Value],
) -> Result<Vec<Group>> {
    let (mut groups, projects) = catalog(tasks, &snapshot["hints"])?;
    if !cfg.group {
        for g in &mut groups {
            g.name.clone_from(&g.sources[0].label);
        }
        return Ok(groups);
    }
    if groups.len() > 1 {
        let answer = codex::run(home, cfg, codex::Stage::Grouping, &Value::Array(projects))?;
        assign(&mut groups, &answer.body)?;
    }
    Ok(combine(&groups, &Value::Null))
}

// Equal names express a merge. Manual names always win over the model,
// even if they conflict with the answer or a hint from a past briefing.
pub(super) fn combine(original: &[Group], names: &Value) -> Vec<Group> {
    combine_sources(original, names, false)
}

fn combine_sources(original: &[Group], names: &Value, editing: bool) -> Vec<Group> {
    let mut indexes = HashMap::new();
    let mut groups = Vec::new();
    for (original_index, group) in original.iter().enumerate() {
        for source in &group.sources {
            let assigned = names[&source.id].as_str();
            let name = assigned.unwrap_or(&group.name);
            // During an edit, only explicitly assigned sources can merge.
            // Two unedited workspaces may share a display label.
            let keep = (editing && assigned.is_none()).then_some(original_index);
            let index = *indexes.entry((name, keep)).or_insert_with(|| {
                groups.push(Group {
                    name: name.into(),
                    summary: String::new(),
                    sources: vec![],
                });
                groups.len() - 1
            });
            groups[index].sources.push(source.clone());
        }
    }
    groups
}

// Never attach claims to the wrong project after manual splits or merges.
// Keep the original text for renames. Otherwise show a compact factual
// fallback until the next generation can synthesize the new group.
pub(in crate::briefing) fn regroup(report: &mut Value, names: &Value) -> Result<()> {
    let original: Vec<Group> = serde_json::from_value(report["groups"].clone())?;
    let groups = combine_sources(&original, names, true);
    report["groups"] = summarized(report, &original, groups);
    Ok(())
}

pub(super) fn summarized(report: &Value, original: &[Group], mut groups: Vec<Group>) -> Value {
    let mut counts = HashMap::new();
    let mut seen = HashSet::new();
    for section in ["done", "open"] {
        for row in report[section].as_array().into_iter().flatten() {
            if row["changed"] == true && seen.insert(text(&row["id"])) {
                *counts.entry(text(&row["sourceId"])).or_insert(0usize) += 1;
            }
        }
    }
    for g in &mut groups {
        if let Some(old) = original.iter().find(|old| old.sources == g.sources) {
            g.summary.clone_from(&old.summary);
        } else {
            let total: usize = g
                .sources
                .iter()
                .filter_map(|s| counts.get(s.id.as_str()))
                .sum();
            g.summary = match total {
                0 => String::new(),
                1 => "1 task changed.".into(),
                _ => format!("{total} tasks changed."),
            };
        }
    }
    json!(groups)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grouping_covers_small_projects_and_validates_references() -> Result<()> {
        let big = json!({"sourceId":"web","project":"Shop web","title":"a".repeat(240),"note":"private","messages":["hidden"]});
        let mut tasks = vec![big; 1000];
        tasks.push(json!({"sourceId":"api","project":"API","title":"Shop orders"}));
        let (mut groups, catalog) = catalog(&tasks, &json!({"web":"Shop"}))?;
        assert_eq!(catalog[0]["hint"], "Shop");
        assert_eq!(catalog[1]["work"][0][0], "Shop orders");
        let input = serde_json::to_string(&catalog)?;
        assert!(input.len() <= MAX_INPUT);
        assert!(!input.contains("private") && !input.contains("hidden"));
        for bad in [vec![0], vec![0, 0], vec![0, 3]] {
            let entries: Vec<_> = bad
                .iter()
                .map(|n| json!({"source":n,"name":"Shop"}))
                .collect();
            assert!(assign(&mut groups, &json!({"assignments":entries})).is_err());
        }
        assign(
            &mut groups,
            &json!({"assignments":[{"source":1,"name":"Shop"},{"source":0,"name":"Shop"}]}),
        )?;
        let merged = combine(&groups, &Value::Null);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].sources.len(), 2);
        let mut report =
            json!({"groups":merged,"open":[{"sourceId":"web","changed":true,"id":"w"}]});
        report["groups"][0]["summary"] = json!("Old combined claim");
        regroup(&mut report, &json!({"api":"Warehouse"}))?;
        assert_eq!(report["groups"][0]["summary"], "1 task changed.");
        assert_eq!(report["groups"][1]["summary"], "");
        assert_eq!(report["groups"][1]["name"], "Warehouse");
        Ok(())
    }
}
