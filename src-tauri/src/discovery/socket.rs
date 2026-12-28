//! Only explicitly configured sockets reach this module. Never start a CLI on discovery.
use super::*;
use std::collections::{BTreeSet, HashSet};

fn turn(entry: &Value) -> &Value {
    entry.get("turn").unwrap_or(entry)
}
pub(super) fn conversation(profile: &Value, thread: &str, cursor: Option<&str>) -> Result<Value> {
    let mut rpc = crate::platform::rpc(profile)?;
    let page=rpc.call("thread/turns/list",json!({"threadId":thread,"cursor":cursor,"limit":6,"sortDirection":"desc","itemsView":"full"}))?;
    let messages = arr(&page["data"])
        .iter()
        .rev()
        .flat_map(|entry| arr(&turn(entry)["items"]))
        .filter_map(chat)
        .collect::<Vec<_>>();
    Ok(json!({"messages":messages,"nextCursor":page["nextCursor"]}))
}
type Request<'a> = dyn FnMut(&str, Value) -> Result<Value> + 'a;
fn pages(
    request: &mut Request,
    method: &str,
    mut args: Value,
    mut visit: impl FnMut(&Value) -> bool,
) -> Result<()> {
    let mut seen = HashSet::new();
    loop {
        let page = request(method, args.clone())?;
        for row in page["data"]
            .as_array()
            .context("Invalid Codex list response.")?
        {
            if !visit(row) {
                return Ok(());
            }
        }
        let Some(next) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        anyhow::ensure!(seen.insert(next.to_owned()), "Repeated Codex cursor.");
        args["cursor"] = json!(next);
    }
}
fn activity(request: &mut Request, thread: &Value, task: &mut Value) -> Vec<String> {
    let id = &thread["id"];
    let page = request(
        "thread/turns/list",
        json!({"threadId":id,"limit":3,"itemsView":"full"}),
    )
    .unwrap_or_default();
    let latest = turn(&page["data"][0]);
    let answers = |t: &Value| {
        arr(&turn(t)["items"])
            .iter()
            .filter(|i| i["type"] == "agentMessage" && i["phase"] == "final_answer")
            .map(|i| s(&i["text"]))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let flags = arr(&thread["status"]["activeFlags"]);
    let status = match s(&thread["status"]["type"]) {
        "active" if flags.iter().any(|v| v == "waitingOnApproval") => "Waiting for approval",
        "active" if flags.iter().any(|v| v == "waitingOnUserInput") => "Waiting for input",
        "active" => "Codex running",
        "systemError" => "Codex reported an error",
        _ => label(s(&latest["status"])),
    };
    task["codexStatus"] = json!(status);
    if let (Some(start), Some(turn_id)) = (latest["startedAt"].as_i64(), latest["id"].as_str()) {
        let mut info = json!({"id":turn_id,"startedAt":start.saturating_mul(1000)});
        if (latest["status"] == "inProgress" && status == "Codex running")
            || matches!(
                status,
                "Waiting for input"
                    | "Waiting for approval"
                    | "Last turn failed"
                    | "Codex reported an error"
            )
        {
            task["turn"] = info
        } else if status == "Last turn completed" && !answers(latest).trim().is_empty() {
            if let Some(end) = latest["completedAt"].as_i64() {
                info["completedAt"] = json!(end.saturating_mul(1000));
                info["durationMs"] = latest["durationMs"].clone();
                task["turn"] = info;
            }
        }
    }
    // Reuse the turn pages already fetched for status and takeover detection.
    let mut created = BTreeSet::new();
    let mut record = |entry: &Value| {
        let items = arr(&turn(entry)["items"]);
        created.extend(
            items
                .iter()
                .filter(|item| item["type"] == "mcpToolCall")
                .filter_map(creations::child)
                .filter(|child| child != id),
        );
    };
    for entry in arr(&page["data"]) {
        record(entry);
    }
    let generated = task["generatedOrigin"] == true;
    if generated || task["turn"]["completedAt"].is_number() {
        let mut count = 0;
        if pages(
            request,
            "thread/turns/list",
            json!({"threadId":id,"limit":100,"itemsView":"full"}),
            |entry| {
                record(entry);
                count += arr(&turn(entry)["items"])
                    .iter()
                    .filter(|i| i["type"] == "userMessage")
                    .count();
                true
            },
        )
        .is_ok()
        {
            task["userMessageCount"] = json!(count)
        }
    }
    if !created.is_empty() {
        task["createdThreadIds"] = json!(created);
    }
    apply_origin(task, generated);
    if task["codexGenerated"] == true && task["turn"].is_null() && latest["id"].is_string() {
        task["turn"] = json!({"id":latest["id"]});
    }
    arr(&page["data"]).iter().map(answers).collect()
}
pub(super) fn discover(profile: &Value, since: i64) -> Result<Vec<Value>> {
    let mut rpc = crate::platform::rpc(profile)?;
    let mut call = |method: &str, args| rpc.call(method, args);
    let mut threads = vec![];
    pages(
        &mut call,
        "thread/list",
        json!({"limit":50,"sortKey":"updated_at","useStateDbOnly":true,"modelProviders":[],"sourceKinds":["appServer","cli","vscode","unknown"]}),
        |t| {
            if t["updatedAt"].as_i64().is_some_and(|t| t < since) {
                return false;
            }
            if t["ephemeral"] != true && t["id"].is_string() {
                threads.push(t.clone())
            }
            true
        },
    )?;
    let mut tasks = vec![];
    for t in threads {
        let Some(generated) = generated_source(t["threadSource"].as_str()) else {
            continue;
        };
        let cwd = s(&t["cwd"]);
        let (main, origin) = checkout(cwd);
        let project = Path::new(main.as_deref().unwrap_or(cwd))
            .file_name()
            .and_then(|p| p.to_str())
            .unwrap_or("Codex");
        let title = [s(&t["name"]), s(&t["preview"])]
            .into_iter()
            .map(str::trim)
            .find(|s| !s.is_empty());
        let mut task = json!({"threadId":t["id"],"generatedOrigin":generated,"instanceId":profile["id"],"turn":null,"userMessageCount":null,
 "unnamedThread":s(&t["name"]).trim().is_empty(),"titlePending":title.is_none(),"title":title.unwrap_or("Untitled Codex chat").chars().take(240).collect::<String>(),
 "attachedParentId":t["attachedThreadParentId"].as_str().map(|id|format!("{}-{id}",s(&profile["id"]))),
 "project":project,"projectFolder":t["cwd"],"mainProjectFolder":main,
 "repo":github::remote_repo(&t["gitInfo"]["originUrl"],&origin),"branch":t["gitInfo"]["branch"],
 "createdAt":t["createdAt"],"updatedAt":t["updatedAt"]});
        let mut attached = vec![];
        if pages(
            &mut call,
            "thread/attachment/list",
            json!({"threadId":t["id"],"limit":50}),
            |a| {
                collect_pulls(&a["identityKey"], &mut attached);
                collect_pulls(&a["payload"], &mut attached);
                true
            },
        )
        .is_err()
        {
            attached.clear()
        }
        let messages = activity(&mut call, &t, &mut task);
        link(&mut task, &attached, &[], &messages);
        tasks.push(task);
    }
    Ok(tasks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_creation_reuses_recent_and_older_pages() {
        let mut task = json!({"generatedOrigin":true});
        let mut requests = 0;
        activity(
            &mut |_, args| {
                requests += 1;
                let id = if args["limit"] == 3 {
                    "recent"
                } else {
                    "older"
                };
                Ok(json!({"data":[{"turn":{"items":[{
                    "type":"mcpToolCall","server":"codex_app","tool":"create_thread","status":"completed",
                    "result":{"content":[{"type":"text","text":json!({"threadId":id}).to_string()}]}
                }]}}]}))
            },
            &json!({"id":"creator"}),
            &mut task,
        );
        assert_eq!(requests, 2);
        assert_eq!(task["createdThreadIds"], json!(["older", "recent"]));
    }
    #[test]
    fn generated_waiting_turn_keeps_its_id_and_counts_follow_ups() {
        let thread =
            json!({"id":"run","status":{"type":"active","activeFlags":["waitingOnApproval"]}});
        for count in [1, 2] {
            let mut task = json!({"generatedOrigin":true});
            let items = vec![json!({"type":"userMessage"}); count];
            activity(
                &mut |_, _| Ok(json!({"data":[{"id":"turn","startedAt":2,"items":items}]})),
                &thread,
                &mut task,
            );
            assert_eq!(task["codexGenerated"], count == 1);
            assert_eq!(task["turn"]["id"], "turn");
            assert_eq!(task["codexStatus"], "Waiting for approval");
        }
    }
}
