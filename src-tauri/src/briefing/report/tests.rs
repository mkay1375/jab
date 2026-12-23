use super::*;

fn separate(tasks: &[Value]) -> Result<Vec<Group>> {
    groups::infer(
        "",
        &Settings {
            group: false,
            ..Settings::default()
        },
        &Value::Null,
        tasks,
    )
}

fn report(tasks: &[Value], earlier: bool, answer: &Value) -> Result<Value> {
    let mut groups = separate(tasks)?;
    let brief = synthesis(&json!({"earlier":earlier}), tasks, &groups)?;
    assemble(tasks, &mut groups, brief, answer)
}

#[test]
fn dated_merge_is_visible_even_when_task_remains_open() -> Result<()> {
    let tasks = [
        json!({"id":"one","title":"Export","sourceId":"s","changed":true,
        "state":"Open","codexStatus":"Last turn interrupted","events":[{"event":"reopened","at":1201}],
        "done":false,"at":1200,"mergedAt":1200,"pr":7}),
    ];
    let answer = json!({"heading":"Export merged","lead":"Review the follow-up.",
        "summaries":[{"group":0,"summary":"Follow-up required"}],
        "next":[{"task":0,"title":"Review remaining work","detail":"Check why it reopened.","level":"Likely"}]});
    let report = report(&tasks, false, &answer)?;
    assert_eq!(report["done"][0]["state"], "Merged");
    assert_eq!(report["done"][0]["at"], 1200);
    assert_eq!(report["open"][0]["state"], "Open");
    for source in ["Export", "Last turn interrupted", "reopened"] {
        assert!(text(&report["next"][0]["evidence"]).contains(source));
    }
    Ok(())
}

#[test]
fn model_cannot_invent_refs_evidence_or_move_tasks() -> Result<()> {
    let mut tasks = [
        json!({"id":"a","sourceId":"web","changed":true,"done":true,"state":"Merged","title":"Receipt","pr":80}),
        json!({"id":"b","sourceId":"api","changed":false,"done":false,"state":"Waiting for input","note":"Choose retry count"}),
    ];
    let mut answer = json!({"heading":"Two updates","lead":"Review checkout.",
        "summaries":[{"group":0,"summary":"Receipts are ready."}],
        "next":[{"task":1,"id":"a","level":"Confirmed","title":"Pick a retry limit","detail":"Reply","evidence":"invented"}]});
    let result = report(&tasks, true, &answer)?;
    assert_eq!(result["open"][0]["id"], "b");
    assert_eq!(result["done"][0]["title"], "Receipt");
    assert_eq!(result["groups"][1]["summary"], "");
    assert_eq!(result["next"][0]["sourceId"], "api");
    assert_eq!(result["next"][0]["changed"], false);
    assert!(text(&result["next"][0]["evidence"]).contains("Choose retry count"));
    assert!(report(&tasks, false, &answer).is_err());
    tasks[1]["changed"] = json!(true);
    tasks[1]["held"] = json!(true);
    answer["summaries"]
        .as_array_mut()
        .unwrap()
        .push(json!({"group":1,"summary":"A hold."}));
    assert!(report(&tasks, true, &answer).is_err());
    tasks[1]["held"] = json!(false);
    for invalid in [0, 2] {
        answer["next"][0]["task"] = json!(invalid);
        assert!(report(&tasks, true, &answer).is_err());
    }
    answer["next"] = json!([]);
    for invalid in [
        json!([]),
        json!([{"group":0,"summary":"A"},{"group":0,"summary":"B"}]),
        json!([{"group":3,"summary":"C"}]),
    ] {
        answer["summaries"] = invalid;
        assert!(report(&tasks, true, &answer).is_err());
    }
    Ok(())
}

#[test]
fn evidence_budget_is_shared_across_projects_after_grouping() -> Result<()> {
    let mut tasks = vec![
        json!({"id":"a","sourceId":"web","project":"Shop","changed":true,"done":false,"note":"a".repeat(600)});
        500
    ];
    tasks.push(json!({"id":"b","sourceId":"api","project":"Shop","changed":true,"done":false,"title":"Second source","previousLane":"later"}));
    let mut groups = separate(&tasks)?;
    assert_eq!(groups.len(), 2);
    let brief = synthesis(&Value::Null, &tasks, &groups)?;
    assert!(brief.included.len() < tasks.len());
    assert!(brief.included.len() > 60);
    assert_eq!(brief.input["tasks"][1]["title"], "Second source");
    assert_eq!(brief.input["tasks"][1]["previousLane"], "later");
    assert!(!brief.warning.is_empty());
    assert!(serde_json::to_vec(&brief.input)?.len() <= MAX_INPUT);
    let result = assemble(
        &tasks,
        &mut groups,
        brief,
        &json!({"heading":"Ready","lead":"Read on","summaries":[{"group":0,"summary":"A"},{"group":1,"summary":"B"}],"next":[]}),
    )?;
    assert_eq!(result["open"].as_array().unwrap().len(), tasks.len());
    Ok(())
}

#[test]
fn unedited_duplicate_names_remain_distinct() -> Result<()> {
    let tasks = [
        json!({"project":"Web","sourceId":"a"}),
        json!({"project":"Web","sourceId":"b"}),
        json!({"project":"API","sourceId":"c"}),
    ];
    let mut result = json!({"groups":separate(&tasks)?});
    for edits in [json!({}), json!({"c":"Services"})] {
        regroup(&mut result, &edits)?;
        assert_eq!(result["groups"].as_array().unwrap().len(), 3);
    }
    Ok(())
}

#[test]
fn exclude_earlier_requests_without_losing_project_activity() -> Result<()> {
    let tasks = [json!({"id":"a","sourceId":"a","done":false,"changed":true,
        "state":"Waiting for approval","requestNew":false,"requestAt":1000,"updatedAt":5000})];
    let answer = json!({"heading":"Update","lead":"Updated","summaries":[{"group":0,"summary":"Review updated"}],
        "next":[{"task":0,"level":"Confirmed","title":"Approve","detail":"Review"}]});
    let result = report(&tasks, false, &answer)?;
    assert_eq!(result["next"], json!([]));
    assert_eq!(result["open"][0]["changed"], true);
    let next = report(&tasks, true, &answer)?;
    assert_eq!(next["next"][0]["requestAt"], 1000);
    assert_eq!(next["next"][0]["requestNew"], false);
    Ok(())
}
