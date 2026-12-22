use super::{context, PublicError, Settings};
use crate::{
    board::{
        briefing::{project_key, source_key},
        profile, public_pull, repository_name, text, Board,
    },
    briefing,
    engine::Engine,
};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::DefaultHasher, BTreeMap, HashMap, HashSet},
    hash::{Hash, Hasher},
    sync::Arc,
};

const DENIED: PublicError = PublicError("Access disabled. Check Board settings → MCP.");
const MISSING: PublicError = PublicError("Task unavailable in this scope.");

// A project key may be a private absolute path. Use this alias for discovery
// only. Access decisions always compare the full original key.
fn alias(key: &str) -> String {
    let mut hash = DefaultHasher::new();
    key.hash(&mut hash);
    format!("p-{:016x}", hash.finish())
}

fn attention(t: &Value, lane: &str) -> bool {
    if lane == "resolved" {
        return false;
    }
    match text(&t["codexStatus"]) {
        "Last recorded turn is in progress" | "Codex running" => false,
        "Waiting for input"
        | "Waiting for approval"
        | "Last turn interrupted"
        | "Last turn failed"
        | "Codex reported an error" => true,
        _ => {
            t["githubError"] == true || t["pullState"] == "closed" || !text(&t["match"]).is_empty()
        }
    }
}

struct Row {
    task: Value,
    item: Value,
    key: String,
}

fn scoped(b: &Board, cfg: &Settings) -> Result<Vec<Row>> {
    let columns = b.columns()?;
    let tags: HashMap<_, _> = b
        .tags()?
        .into_iter()
        .map(|t| {
            let v = json!(t);
            (text(&v["id"]).to_owned(), v["name"].clone())
        })
        .collect();
    let mut rows = vec![];
    let repositories = HashMap::new();
    for task in b.store.tasks()? {
        let Ok(p) = profile(&b.profiles, &task["instanceId"]) else {
            continue;
        };
        if !cfg.allows(p)
            || !b.settings.visible(&task)
            || source_key(p).is_some_and(|k| task["briefingSource"] != k)
        {
            continue;
        }
        let key = project_key(&task, &repositories);
        if !cfg.projects.is_empty() && !cfg.projects.contains(&key) {
            continue;
        }
        let lane = b.task_column(&task);
        let tag_names: Vec<_> = task["tagIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|id| tags.get(text(id)))
            .collect();
        let title = task["customTitle"]
            .as_str()
            .unwrap_or_else(|| text(&task["title"]));
        let item = json!({"id":task["id"],"title":title,"projectId":alias(&key),"project":task["project"],
            "repository":repository_name(&task),"instanceId":p["id"],"instance":p["name"],
            "column":columns.iter().find(|c|c.id==lane).map(|c|&c.name),"columnId":lane,
            "codexStatus":task["codexStatus"],"attention":attention(&task,lane),
            "tags":tag_names,"generated":task["codexGenerated"]==true,
            "updatedAt":task["updatedAt"],"pullState":task["pullState"].as_str().unwrap_or("none"),
            "pull":public_pull(&task["pull"]),"child":task["attachedParentId"].is_string()});
        rows.push(Row { task, item, key });
    }
    let ids: HashSet<_> = rows.iter().map(|r| r.task["id"].clone()).collect();
    for row in &mut rows {
        if ids.contains(&row.task["attachedParentId"]) {
            row.item["parentId"] = row.task["attachedParentId"].clone();
        }
    }
    Ok(rows)
}

fn matches(row: &Row, a: &Value, name: &str, cfg: &Settings) -> bool {
    let i = &row.item;
    let threads =
        a["threads"]
            .as_str()
            .unwrap_or(if a["taskId"].is_string() || name == "search_messages" {
                "all"
            } else if a["parentId"].is_string() {
                "children"
            } else {
                "parents"
            });
    if (threads == "parents" && i["child"] == true) || (threads == "children" && i["child"] != true)
    {
        return false;
    }
    for (filter, key) in [
        ("taskId", "id"),
        ("parentId", "parentId"),
        ("project", "projectId"),
        ("repository", "repository"),
        ("instanceId", "instanceId"),
        ("status", "codexStatus"),
        ("attention", "attention"),
        ("generated", "generated"),
        ("pullState", "pullState"),
    ] {
        if !a[filter].is_null() && a[filter] != i[key] {
            return false;
        }
    }
    if !a["column"].is_null() && a["column"] != i["column"] && a["column"] != i["columnId"] {
        return false;
    }
    let tags = i["tags"].as_array().unwrap();
    if a["tag"].is_string() && !tags.contains(&a["tag"]) {
        return false;
    }
    let at = i["updatedAt"].as_f64().unwrap_or_default();
    if a["since"].as_f64().is_some_and(|v| at < v) || a["until"].as_f64().is_some_and(|v| at > v) {
        return false;
    }
    if name == "search_tasks" {
        let q = text(&a["query"]).to_lowercase();
        return text(&i["title"]).to_lowercase().contains(&q)
            || tags.iter().any(|tag| text(tag).to_lowercase().contains(&q))
            || (cfg.notes && text(&row.task["note"]).to_lowercase().contains(&q));
    }
    true
}

fn counts(rows: &[Row], key: &str) -> Value {
    let mut counts = BTreeMap::new();
    for r in rows {
        *counts.entry(text(&r.item[key])).or_insert(0) += 1;
    }
    json!(counts)
}
fn page(a: &Value, items: Vec<Value>) -> Value {
    let start = a["offset"].as_u64().unwrap_or_default() as usize;
    let limit = a["limit"].as_u64().unwrap_or(20) as usize;
    let total = items.len();
    let end = start + limit;
    json!({"items":items.into_iter().skip(start).take(limit).collect::<Vec<_>>(),"total":total,"nextOffset":(end<total).then_some(end)})
}
fn projects(rows: &[Row]) -> Vec<Value> {
    let mut projects = BTreeMap::new();
    for r in rows {
        let i = &r.item;
        let v=projects.entry(text(&i["projectId"])).or_insert_with(||json!({"id":i["projectId"],"name":i["project"],"repository":i["repository"],"count":0}));
        v["count"] = json!(v["count"].as_u64().unwrap() + 1);
    }
    projects.into_values().collect()
}

fn report(b: &Board, cfg: &Settings, rows: &[Row], a: &Value) -> Result<Value> {
    let source = briefing::settings(b)?;
    ensure!(
        cfg.briefings
            && cfg.projects.is_empty()
            && (cfg.other || (!source.other && source.instance_id == cfg.instance_id))
            && (!source.notes || cfg.notes)
            && (!source.chats || cfg.excerpts || cfg.chats),
        DENIED
    );
    let key = if a["project"].is_string() {
        &rows
            .iter()
            .find(|r| r.item["projectId"] == a["project"])
            .ok_or(MISSING)?
            .key[..]
    } else {
        ""
    };
    let mut history = briefing::history(b, key)?;
    let value = history["reports"]
        .as_array_mut()
        .and_then(|reports| {
            reports
                .iter_mut()
                .find(|r| a["date"].is_null() || r["date"] == a["date"])
        })
        .ok_or(PublicError("No matching saved briefing."))?;
    // A report can mention other tasks in its narrative. Never partially redact it.
    let ids: HashSet<_> = rows.iter().map(|r| &r.item["id"]).collect();
    for section in ["done", "open", "next"] {
        ensure!(
            value[section]
                .as_array()
                .into_iter()
                .flatten()
                .all(|i| ids.contains(&i["id"])),
            DENIED
        );
    }
    Ok(value.take())
}

pub(super) fn call(engine: &Arc<Engine>, name: &str, a: &Value) -> Result<Value> {
    let b = engine.lock();
    let cfg = Settings::load(&b)?;
    ensure!(cfg.enabled, DENIED);
    if name == "list_columns" {
        return Ok(json!({"columns":b.columns()?}));
    }
    let mut rows = scoped(&b, &cfg)?;
    if name == "get_daily_briefing" {
        return report(&b, &cfg, &rows, a);
    }
    let incomplete = b.syncing
        || b.github
        || b.last_sync.is_null()
        || b.sources
            .as_object()
            .is_some_and(|s| s.values().any(|v| !v.is_null()));
    let coverage = json!({"lastSync":b.last_sync,"syncIncomplete":incomplete,"syncSince":b.since(),"source":"cached tasks, including retained older history"});
    rows.retain(|r| matches(r, a, name, &cfg));
    rows.sort_by(|x, y| {
        let time = |r: &Row| r.item["updatedAt"].as_f64().unwrap_or_default();
        match text(&a["sort"]) {
            "title" => text(&x.item["title"]).cmp(text(&y.item["title"])),
            "oldest" => time(x).total_cmp(&time(y)),
            _ => time(y).total_cmp(&time(x)),
        }
        .then_with(|| text(&x.item["id"]).cmp(text(&y.item["id"])))
    });
    let mut result = match name {
        "get_board_summary" => {
            json!({"total":rows.len(),"projects":projects(&rows),"columns":counts(&rows,"column"),
            "statuses":counts(&rows,"codexStatus"),"attention":rows.iter().filter(|r|r.item["attention"]==true).count()})
        }
        "list_projects" => page(a, projects(&rows)),
        "list_tags" => {
            let mut tags = BTreeMap::new();
            for r in &rows {
                for t in r.item["tags"].as_array().unwrap() {
                    *tags.entry(text(t)).or_insert(0) += 1
                }
            }
            page(
                a,
                tags.into_iter()
                    .map(|(name, count)| json!({"name":name,"count":count}))
                    .collect(),
            )
        }
        "list_tasks" | "search_tasks" => page(a, rows.into_iter().map(|r| r.item).collect()),
        "get_task_activity" => {
            let row = rows.first().ok_or(MISSING)?;
            json!({"taskId":row.item["id"],"events":row.task["resolutionEvents"],"pull":row.item["pull"],"pullState":row.item["pullState"],"mergedAt":row.task["mergedAt"]})
        }
        "get_task" | "get_task_context" | "get_task_messages" | "search_messages" => {
            let mut detail = json!({});
            if name != "search_messages" {
                let row = rows.first().ok_or(MISSING)?;
                detail = row.item.clone();
                detail["pullTitle"] = row.task["pullTitle"].clone();
                if cfg.notes {
                    detail["note"] = row.task["note"].clone()
                }
            }
            if name == "get_task" {
                return Ok(detail);
            }
            ensure!(name == "get_task_context" || cfg.chats, DENIED);
            let input = rows
                .into_iter()
                .map(|r| Ok((r.task, profile(&b.profiles, &r.item["instanceId"])?.clone())))
                .collect::<Result<_>>()?;
            let binding = cfg.binding(&b);
            drop(b);
            let mut v = context::query(name, a, input, cfg.excerpts, cfg.chats)?;
            let current = engine.lock();
            ensure!(
                Settings::load(&current)?.binding(&current) == binding,
                DENIED
            );
            if name == "get_task_context" {
                v["task"] = detail
            }
            v
        }
        _ => anyhow::bail!("Unsupported tool"),
    };
    result["coverage"] = coverage;
    Ok(result)
}
