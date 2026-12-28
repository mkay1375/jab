use super::*;

fn separate(tasks: &[Value]) -> Result<Vec<Group>> {
    groups::infer(false, &Value::Null, tasks, |_| panic!("grouping disabled"))
}

fn response(body: Value) -> Result<Answer> {
    Ok(Answer {
        body,
        model: Some("sample".into()),
    })
}

fn card(id: usize, task: usize, running: bool) -> Value {
    let active = if running { vec![task] } else { vec![] };
    json!({"id":id,
        "done":{"text":"Reviewed a task.","refs":[task]},
        "doing":{"text":"Analyzing results.","refs":active},
        "next":{"text":"Check the plan.","refs":[task]}})
}

fn snapshot() -> Value {
    json!({"from":1000,"to":2000,"earlier":true,"overrides":{"requests":"Service"},"tasks":[
        {"id":"private-a","sourceId":"web","project":"Shop","title":"Receipt","changed":true,
         "state":"Activity recorded","lane":"resolved","done":false,"running":true,"updatedAt":1500,
         "original":"Explain the issue","latest":"Try again","replies":["First result","Second result"]},
        {"id":"private-b","sourceId":"requests","project":"API","title":"Retry","changed":false,
         "state":"Waiting for input","lane":"open","updatedAt":900,"note":"Choose retry count",
         "messages":[{"role":"You","text":"Can it recover?"},{"role":"Codex","text":"Please choose"}]},
        {"id":"private-c","sourceId":"else","project":"Archive","title":"Logo","changed":false,
         "state":"Open","updatedAt":400},
        {"id":"private-d","sourceId":"mobile","project":"App","title":"iOS","changed":true,
         "state":"Activity recorded","lane":"resolved","updatedAt":1200,"events":[{"event":"auto-resolved"}]}
    ]})
}

#[test]
fn pipeline_isolates_writers_reviews_shared_evidence_and_orders_verified_cards() -> Result<()> {
    let mut report = generate_with(&Settings::default(), &snapshot(), |stage, input| {
        let serialized = input.to_string();
        assert!(!serialized.contains("private-"));
        match stage {
            Stage::Grouping => {
                assert_eq!(input["catalog"][0]["work"], json!(["Receipt"]));
                assert!(!serialized.contains("Explain") && !serialized.contains("Choose"));
                response(
                    json!({"assignments":[{"source":1,"name":"Shop"},{"source":4,"name":"Shop"},
                    {"source":3,"name":"Archive"},{"source":2,"name":"API"}]}),
                )
            }
            Stage::Writer => {
                let p = &input["project"];
                let row = &p["tasks"][0];
                let id = p["id"].as_u64().unwrap() as usize;
                if id == 1 {
                    assert_eq!(p["name"], "Shop");
                    assert_eq!(row["lane"], "Resolved");
                    assert_eq!(row["state"], "running");
                    assert_eq!(row["original"], "Explain the issue");
                    assert_eq!(row["replies"][1], "Second result");
                    assert_eq!(p["tasks"][1]["state"], "auto");
                    assert!(!serialized.contains("Choose"));
                } else {
                    assert_eq!(p["name"], "Service");
                    assert_eq!(row["latest"], "Can it recover?");
                    assert_eq!(
                        row["replies"],
                        json!(["Board note: Choose retry count", "Please choose"])
                    );
                    assert!(!serialized.contains("Explain"));
                }
                response(
                    json!({"threads":[{"text":"First topic","refs":[id]}],"card":card(id,id,id==1)}),
                )
            }
            Stage::Reviewer => {
                assert_eq!(input["drafts"].as_array().unwrap().len(), 2);
                assert_eq!(input["projects"][0]["tasks"][0]["latest"], "Try again");
                let mut a = input["drafts"][0]["card"].clone();
                a["done"] = json!({"text":"Verified the issue.","refs":[1,4]});
                response(json!({"cards":[input["drafts"][1]["card"],a]}))
            }
            Stage::Ranker => {
                assert_eq!(input["projects"][0]["done"], "Verified the issue.");
                assert_eq!(input["projects"][0]["running"], 1);
                assert!(!serialized.contains("Explain") && !serialized.contains("tasks"));
                response(
                    json!({"ranking":[{"id":2,"reason":"Needs input."},{"id":1,"reason":"In progress."}]}),
                )
            }
            _ => panic!("unexpected agent"),
        }
    })?;
    assert_eq!(report["narrative"], true);
    assert_eq!(report["model"], "sample");
    assert_eq!(report["groups"][0]["name"], "Service");
    assert_eq!(
        report["groups"][1]["card"]["done"]["text"],
        "Verified the issue."
    );
    assert_eq!(
        report["groups"][1]["card"]["done"]["refs"],
        json!(["private-a", "private-d"])
    );
    assert_eq!(report["groups"][2]["name"], "Archive");
    assert!(report["groups"][2]["card"].is_null());
    assert_eq!(report["suggestedGroups"][0]["name"], "API");
    assert_eq!(report["open"][0]["running"], true);
    assert_eq!(report["open"].as_array().unwrap().len(), 4);
    for excerpt in [
        "First topic",
        "Explain the issue",
        "Second result",
        "Try again",
    ] {
        assert!(!report.to_string().contains(excerpt));
    }
    regroup(&mut report, &json!({"web":"Sales","mobile":"Sales"}))?;
    assert!(report["groups"][1]["card"].is_object());
    regroup(&mut report, &json!({"mobile":"Mobile"}))?;
    assert!(report["groups"][1]["card"].is_null());
    assert!(report["groups"][2]["card"].is_null());
    assert_eq!(report["groups"][1]["summary"], "1 task changed.");
    Ok(())
}

#[test]
fn dated_merge_is_visible_even_when_task_remains_open() -> Result<()> {
    let tasks = [
        json!({"id":"one","title":"Export","sourceId":"s","changed":true,
        "state":"Open","lane":"open","codexStatus":"Last turn interrupted","reopened":true,"events":[{"event":"reopened","at":1201}],
        "done":false,"at":1200,"mergedAt":1200,"pr":7,"updatedAt":1201}),
    ];
    let groups = separate(&tasks)?;
    let (projects, _) = projects::prepare(&tasks, &groups, false)?;
    assert_eq!(projects[0].tasks[0]["mergedThisPeriod"], true);
    assert_eq!(projects[0].tasks[0]["reopenedThisPeriod"], true);
    assert_eq!(projects[0].tasks[0]["lane"], "Open");
    let report = assemble(&tasks, &groups, "");
    assert_eq!(report["done"][0]["state"], "Merged");
    assert_eq!(report["done"][0]["at"], 1200);
    assert_eq!(report["open"][0]["state"], "Open");
    for source in ["Export", "Last turn interrupted", "reopened"] {
        assert!(text(&report["open"][0]["evidence"]).contains(source));
    }
    Ok(())
}

#[test]
fn rejects_invented_or_duplicate_citations_cards_and_ranks() -> Result<()> {
    let tasks = &snapshot()["tasks"];
    let tasks = &tasks.as_array().unwrap()[..2];
    let groups = separate(tasks)?;
    let (projects, _) = projects::prepare(tasks, &groups, true)?;
    let a = card(1, 1, true);
    let b = card(2, 2, false);
    for refs in [json!([1, 1]), json!([2]), json!([0])] {
        let mut bad = a.clone();
        bad["done"]["refs"] = refs.clone();
        assert!(cards::draft(json!({"threads":[],"card":bad}), &projects[0], true).is_err());
        assert!(cards::draft(
            json!({"threads":[{"text":"Topic","refs":refs}],"card":a}),
            &projects[0],
            true
        )
        .is_err());
        assert!(cards::reviewed(json!({"cards":[bad,b]}), &projects, true).is_err());
    }
    for bad in [
        json!([a]),
        json!([a, a]),
        json!([a, card(3, 2, false)]),
        json!([card(1, 1, false), b]),
        json!([a, card(2, 2, true)]),
    ] {
        assert!(cards::reviewed(json!({"cards":bad}), &projects, true).is_err());
    }
    let valid = cards::reviewed(json!({"cards":[a,b]}), &projects, true)?;
    for ids in [vec![1], vec![1, 1], vec![1, 3]] {
        let entries: Vec<_> = ids
            .iter()
            .map(|id| json!({"id":id,"reason":"Review."}))
            .collect();
        assert!(rank(&projects, &valid, "", "", &|_, _| response(
            json!({"ranking":entries})
        ))
        .is_err());
    }
    Ok(())
}

#[test]
fn evidence_budget_is_shared_across_projects_after_grouping() -> Result<()> {
    let mut tasks = vec![
        json!({"id":"a","sourceId":"web","project":"Shop","changed":true,"done":false,"updatedAt":1100,"note":"a".repeat(600)});
        500
    ];
    tasks.push(json!({"id":"b","sourceId":"api","project":"Shop","changed":true,"done":false,"updatedAt":2000,"title":"Second source"}));
    tasks.push(json!({"id":"c","sourceId":"web","changed":true,"running":true,"updatedAt":3000}));
    let groups = separate(&tasks)?;
    let (projects, warning) = projects::prepare(&tasks, &groups, false)?;
    assert_eq!(projects.len(), 2);
    assert!(projects[0].lookup.len() < tasks.len() - 2);
    assert!(projects[0].lookup.len() > 60);
    assert_eq!(projects[0].running(), 1);
    assert_eq!(projects[1].tasks[0]["label"], "Second source");
    assert!(!warning.is_empty());
    assert!(serde_json::to_vec(&projects)?.len() <= MAX_INPUT);
    assert_eq!(
        assemble(&tasks, &groups, &warning)["open"]
            .as_array()
            .unwrap()
            .len(),
        tasks.len()
    );
    Ok(())
}

#[test]
fn older_requests_cannot_crowd_out_the_first_change() -> Result<()> {
    let mut tasks = vec![
        json!({"sourceId":"web","project":"Shop","lane":"open","state":"Waiting for approval",
            "changed":false,"updatedAt":1000,"note":"a".repeat(600)});
        500
    ];
    tasks.push(json!({"sourceId":"web","changed":true,"updatedAt":2000,"title":"Reopened order"}));
    let groups = separate(&tasks)?;
    let (projects, warning) = projects::prepare(&tasks, &groups, true)?;
    assert!(!warning.is_empty());
    assert_eq!(projects[0].tasks[0]["label"], "Reopened order");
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
    for (held, earlier, state) in [
        (false, false, "Waiting for approval"),
        (false, false, "Open"),
        (true, true, "On Hold"),
        (false, true, "Waiting for approval"),
    ] {
        let allowed = !held && earlier;
        let input = json!({"from":1200,"to":6000,"earlier":earlier,"tasks":[
            {"id":"a","sourceId":"a","done":false,"changed":true,"lane":"open","held":held,
            "state":state,"requestNew":false,"requestAt":1000,"updatedAt":5000,
            "original":"older request","latest":"older reply","replies":["older follow-up"]}]});
        let report = generate_with(&Settings::default(), &input, |stage, input| {
            assert_eq!(input.to_string().contains("older"), allowed);
            match stage {
                Stage::Writer => response(json!({"threads":[],"card":card(1,1,false)})),
                Stage::Reviewer => response(json!({"cards":[card(1,1,false)]})),
                _ => panic!("unexpected agent"),
            }
        })?;
        let card = &report["groups"][0]["card"];
        assert_eq!(
            card["next"]["refs"].as_array().unwrap().len(),
            usize::from(allowed)
        );
        assert_eq!(card["done"]["refs"], json!(["a"]));
    }
    Ok(())
}

#[test]
fn a_custom_lane_cannot_claim_a_resolution() -> Result<()> {
    let tasks = [json!({"id":"a","sourceId":"web","changed":true,
        "updatedAt":1500,"state":"Marked resolved","done":false,"held":true,"lane":"custom"})];
    let groups = separate(&tasks)?;
    let (projects, _) = projects::prepare(&tasks, &groups, false)?;
    assert_eq!(projects[0].tasks[0]["state"], "open");
    assert_eq!(projects[0].tasks[0]["lane"], "On hold");
    Ok(())
}

#[test]
fn past_reports_do_not_assert_a_live_execution_state() -> Result<()> {
    let tasks = [json!({"id":"a","sourceId":"web","changed":true,
        "updatedAt":1500,"historical":true,"running":false})];
    let groups = separate(&tasks)?;
    let (projects, _) = projects::prepare(&tasks, &groups, false)?;
    let checked = cards::reviewed(json!({"cards":[card(1,1,false)]}), &projects, false)?;
    let bound = checked[&1].bind(&projects[0]);
    assert!(text(&bound["doing"]["text"]).contains("نمی‌توان تشخیص داد"));
    assert_eq!(bound["doing"]["refs"], json!([]));
    Ok(())
}

#[test]
fn no_citations_never_preserve_unsupported_claims() -> Result<()> {
    let tasks = [json!({"id":"a","sourceId":"s","changed":true,
        "state":"Open","lane":"open","updatedAt":1500})];
    let groups = separate(&tasks)?;
    let (projects, _) = projects::prepare(&tasks, &groups, false)?;
    let mut row = card(1, 1, false);
    row["done"]["refs"] = json!([]);
    row["next"]["refs"] = json!([]);
    let checked = cards::reviewed(json!({"cards":[row]}), &projects, false)?;
    let bound = checked[&1].bind(&projects[0]);
    for section in ["done", "doing", "next"] {
        assert_eq!(bound[section]["refs"], json!([]));
        assert_ne!(bound[section]["text"], row[section]["text"]);
        assert!(!text(&bound[section]["text"]).is_empty());
    }
    Ok(())
}

#[test]
fn neither_quiet_nor_oversized_scopes_start_writers() -> Result<()> {
    let settings = Settings {
        group: false,
        ..Settings::default()
    };
    let mut tasks: Vec<_> = (0..33)
        .map(|id| {
            json!({
                "id":format!("task-{id}"),"sourceId":format!("project-{id}"),"project":"Reader",
                "changed":true,"updatedAt":1500
            })
        })
        .collect();
    let run = |tasks: &[Value]| {
        generate_with(
            &settings,
            &json!({"tasks":tasks,"from":1000,"to":2000}),
            |_, _| panic!("unexpected agent"),
        )
    };
    assert!(run(&tasks)
        .unwrap_err()
        .to_string()
        .contains("32 active projects"));
    for row in &mut tasks {
        row["changed"] = json!(false);
    }
    let report = run(&tasks)?;
    assert_eq!(report["open"].as_array().unwrap().len(), tasks.len());
    assert!(report["groups"][0]["card"].is_null());
    Ok(())
}
