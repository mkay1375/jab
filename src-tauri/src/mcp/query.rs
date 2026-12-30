use super::{context, PublicError, Settings};
use crate::{
    board::{
        briefing::{environment_key, project_key, source_key},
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
        _ => t["githubError"] == true || t["pullState"] == "closed",
    }
}

struct Row {
    task: Value,
    item: Value,
    key: String,
}

// Permissions use the full repository URL, including its GitHub host.
// Existing briefing history uses the board's shorter repository key.
fn authorized_key(b: &Board, cfg: &Settings, task: &Value) -> Option<String> {
    let p = profile(&b.profiles, &task["instanceId"]).ok()?;
    if !cfg.allows(p)
        || !b.settings.visible(task)
        || source_key(p).is_some_and(|k| task["briefingSource"] != k)
    {
        return None;
    }
    let key = if let Some(repo) = repository_name(task) {
        environment_key(
            task,
            &format!("https://{}/{repo}", text(&task["repo"]["host"])),
        )
    } else {
        project_key(task, &HashMap::new())
    };
    (cfg.projects.is_empty() || cfg.projects.contains(&key)).then_some(key)
}

// Verify the exact sessions that could have contributed to a slow read.
// A concurrent sync can hide a task or change its project or linked thread.
fn recheck(b: &Board, cfg: &Settings, reads: &[Value]) -> Result<()> {
    for read in reads {
        let task = b.store.row(text(&read["id"]))?.ok_or(MISSING)?;
        ensure!(
            task["threadId"] == read["threadId"]
                && task["instanceId"] == read["instanceId"]
                && authorized_key(b, cfg, &task).as_deref() == read["key"].as_str(),
            DENIED
        );
    }
    Ok(())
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
    for task in b.store.tasks()? {
        let Some(key) = authorized_key(b, cfg, &task) else {
            continue;
        };
        let p = profile(&b.profiles, &task["instanceId"])?;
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
        let mut item = json!({"id":task["id"],"title":title,"projectId":alias(&key),"project":task["project"],
            "repository":repository_name(&task),"repositoryHost":task["repo"]["host"],"instanceId":p["id"],"instance":p["name"],
            "column":columns.iter().find(|c|c.id==lane).map(|c|&c.name),"columnId":lane,
            "codexStatus":task["codexStatus"],"attention":attention(&task,lane),
            "tags":tag_names,"generated":task["codexGenerated"]==true,
            "updatedAt":task["updatedAt"],"pullState":task["pullState"].as_str().unwrap_or("none"),
            "pull":public_pull(&task["pull"]),"child":task["attachedParentId"].is_string()});
        let thread = text(&task["threadId"]);
        if uuid::Uuid::parse_str(thread).is_ok_and(|id| id.to_string().eq_ignore_ascii_case(thread))
        {
            item["codexUrl"] = json!(format!("codex://threads/{thread}"));
        }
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
        let v=projects.entry(text(&i["projectId"])).or_insert_with(||json!({"id":i["projectId"],"name":i["project"],"repository":i["repository"],"repositoryHost":i["repositoryHost"],"count":0}));
        v["count"] = json!(v["count"].as_u64().unwrap() + 1);
    }
    projects.into_values().collect()
}

fn report(b: &Board, cfg: &Settings, rows: &[Row], a: &Value) -> Result<Value> {
    let source = briefing::settings(b)?;
    ensure!(
        cfg.briefings
            && cfg.projects.is_empty()
            && cfg.instance_ids.contains(&source.instance_id)
            && (!source.other
                || b.profiles
                    .iter()
                    .filter(|p| crate::harnesses::kind(p) == "codex" && p["enabled"] == true)
                    .all(|p| cfg.allows(p)))
            && (!source.notes || cfg.notes)
            && (!source.chats || cfg.excerpts || cfg.chats)
            // Project context can include more than the single latest reply
            // granted by get_task_context.
            && (!source.context || cfg.chats),
        DENIED
    );
    let key = if a["project"].is_string() {
        let row = rows
            .iter()
            .find(|r| r.item["projectId"] == a["project"])
            .ok_or(MISSING)?;
        project_key(&row.task, &HashMap::new())
    } else {
        String::new()
    };
    let mut history = briefing::history(b, &key)?;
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
    bounded_report(value.take())
}

// MCP embeds the serialized report inside a JSON string. Allow up to
// double its size for escaping, plus room for the request ID and envelope.
// Check access to *every* source before reducing the returned detail.
fn bounded_report(mut report: Value) -> Result<Value> {
    const MAX: usize = 3 * 1024 * 1024;
    if serde_json::to_vec(&report)?.len() <= MAX {
        return Ok(report);
    }
    for key in ["open", "done"] {
        report[format!("{key}Count")] = json!(report[key].as_array().map_or(0, Vec::len));
        report[key] = json!([]);
    }
    report["truncated"] = json!(true);
    report["warning"] = json!(format!(
        "Large briefing. Open JAB for the full task list. {}",
        text(&report["warning"])
    ));
    if serde_json::to_vec(&report)?.len() > MAX {
        report["groupCount"] = json!(report["groups"].as_array().map_or(0, Vec::len));
        report["groups"] = json!([]);
    }
    ensure!(
        serde_json::to_vec(&report)?.len() <= MAX,
        PublicError("Open this large briefing in JAB.")
    );
    Ok(report)
}

#[test]
fn large_briefing_keeps_project_summaries_and_requests_within_transport_limit() -> Result<()> {
    let report = json!({"heading":"Update", "groups":[{"summary":"Recent work"}],
        "open":[{"evidence":"a".repeat(4 * 1024 * 1024)}], "done":[], "next":[{"title":"Review"}]});
    let result = bounded_report(report)?;
    assert_eq!(result["openCount"], 1);
    assert_eq!(result["open"], json!([]));
    assert_eq!(result["truncated"], true);
    assert_eq!(result["groups"][0]["summary"], "Recent work");
    assert_eq!(result["next"][0]["title"], "Review");
    assert!(serde_json::to_vec(&result.to_string())?.len() < 8 * 1024 * 1024);
    Ok(())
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
            let start = a["offset"].as_u64().unwrap_or_default() as usize;
            let reads=rows.iter().skip(start).take(context::PAGE_LIMIT)
                .map(|r|json!({"id":r.task["id"],"instanceId":r.task["instanceId"],"threadId":r.task["threadId"],"key":r.key})).collect::<Vec<_>>();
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
            recheck(&current, &cfg, &reads)?;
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

#[test]
fn repository_grants_and_in_flight_reads_are_host_specific() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = Board::new(crate::storage::Store::open(dir.path(), None)?)?;
    b.profiles = vec![json!({"id":"work","enabled":true})];
    let cfg = Settings {
        enabled: true,
        instance_ids: vec!["work".into()],
        projects: vec!["https://github.com/acme/demo".into()],
        ..Default::default()
    };
    let mut task = json!({"id":"one","threadId":"t","instanceId":"work","repo":{"owner":"acme","name":"demo","host":"github.com"}});
    b.store.put(&task)?;
    let reads = [json!({"id":"one","threadId":"t","instanceId":"work","key":cfg.projects[0]})];
    recheck(&b, &cfg, &reads)?;
    task["repo"]["host"] = json!("git.example.org");
    b.store.put(&task)?;
    assert!(scoped(&b, &cfg)?.is_empty());
    assert!(recheck(&b, &cfg, &reads).is_err());
    Ok(())
}

#[test]
fn multiple_prs_do_not_require_attention() {
    let mut task = json!({
        "match": "Multiple PRs match this branch",
        "codexStatus": "Last turn completed"
    });
    assert!(!attention(&task, "open"));
    task["codexStatus"] = json!("Last turn failed");
    assert!(attention(&task, "open"));
}
