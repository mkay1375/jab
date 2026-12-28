use super::*;
use crate::storage::Store;
use chrono::{DateTime, Days, Duration, TimeZone};
use history::Archive;

fn config() -> Settings {
    Settings {
        instance_id: "work".into(),
        ..Default::default()
    }
}

fn board(dir: &tempfile::TempDir) -> Result<Board> {
    let mut b = Board::new(Store::open(dir.path(), None)?)?;
    b.profiles = vec![
        json!({"id":"work","enabled":true,"home":"/workspace/work"}),
        json!({"id":"wsl","enabled":true,"home":"/workspace/demo","distro":"demo"}),
    ];
    Ok(b)
}

fn plan(archive: &Archive, at: DateTime<Local>, body: Value) -> Result<period::Plan> {
    let mut args = json!({"project":""});
    crate::board::extend(&mut args, body);
    serde_json::from_value::<Generation>(args)?.plan(archive, at)
}

fn insert(b: &Board, at: DateTime<Local>, body: Value) -> Result<Value> {
    let mut archive = Archive::load(b, &settings(b)?, "")?;
    let p = plan(&archive, at, body)?;
    let report = json!({"heading":"Progress","lead":"Review the design","date":at.date_naive().to_string(),
        "generatedAt":at.timestamp_millis(),"group":true,
        "groups":[{"name":"Shop","summary":"Updated","sources":[{"id":"api","label":"API"},{"id":"web","label":"Shop Web"}]}],
        "open":[{"sourceId":"web","id":"a","changed":true}],"done":[]});
    archive.insert(&p, report, json!({"private":at.timestamp_millis()}))?;
    archive.save(b)
}

#[test]
fn legacy_history_survives_upgrades_and_model_changes_but_respects_permissions() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    let scope = binding(&b, &config());
    b.store.save_setting(CONFIG, &scope)?;
    b.store.save_setting("briefing-history",&json!([{"scope":scope,"project":"demo","report":{"generatedAt":1234,"date":"2026-03-04"}}]))?;
    drop(b);
    let mut b = board(&dir)?;
    assert!(settings(&b)?.group);
    assert!(!settings(&b)?.context);
    assert!(binding(&b, &config())["config"].get("context").is_none());
    assert_eq!(settings(&b)?.reasoning, "medium");
    configure(
        &b,
        Settings {
            model: "demo-model".into(),
            reasoning: "high".into(),
            quiet: true,
            group: false,
            ..config()
        },
    )?;
    assert_eq!(settings(&b)?.model, "demo-model");
    assert_eq!(history(&b, "demo")?["baseline"], 1234);
    assert_eq!(history(&b, "")?["reports"], json!([]));
    assert!(check_scope(&b, &config(), &scope, b.settings.show_generated).is_err());
    let rich = Settings {
        context: true,
        ..config()
    };
    configure(&b, rich.clone())?;
    assert!(settings(&b)?.context);
    assert!(check_scope(&b, &rich, &scope, b.settings.show_generated).is_err());
    assert_eq!(history(&b, "demo")?["reports"], json!([]));
    insert(&b, Local::now(), json!({}))?;
    configure(&b, config())?;
    assert_eq!(history(&b, "")?["reports"], json!([]));
    assert_eq!(history(&b, "demo")?["baseline"], 1234);
    configure(
        &b,
        Settings {
            notes: true,
            ..config()
        },
    )?;
    assert_eq!(history(&b, "demo")?["reports"], json!([]));
    for invalid in [
        Settings {
            instance_id: "wsl".into(),
            ..config()
        },
        Settings {
            model: "--help".into(),
            ..config()
        },
        Settings {
            reasoning: "high\nother=1".into(),
            ..config()
        },
    ] {
        assert!(configure(&b, invalid).is_err());
    }
    configure(&b, config())?;
    b.profiles[0]["home"] = json!("/workspace/changed");
    assert!(settings(&b)?.instance_id.is_empty());
    assert!(check_scope(&b, &config(), &scope, b.settings.show_generated).is_err());
    Ok(())
}

#[test]
fn time_ranges_use_calendar_dates_and_reject_invalid_bounds() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    configure(&b, config())?;
    let a = Archive::load(&b, &config(), "")?;
    let now = Local
        .with_ymd_and_hms(2026, 3, 9, 12, 30, 0)
        .single()
        .unwrap();
    let yesterday = now.date_naive() - Days::new(1);
    let daily = plan(&a, now, json!({}))?;
    assert_eq!(daily.window.from, Board::day_start(yesterday));
    assert_eq!(daily.window.to, now.timestamp_millis());
    assert!(daily.advance && !daily.window.historical);
    assert_eq!(daily.window.compare, Comparison::Dates);
    let day = plan(&a, now, json!({"range":"yesterday"}))?;
    assert_eq!(day.window.from, Board::day_start(yesterday));
    assert_eq!(day.window.to + 1, Board::day_start(now.date_naive()));
    assert!(day.window.historical);
    let week = plan(&a, now, json!({"range":"week","earlier":false}))?;
    assert!(!week.advance && !week.window.earlier);
    assert_eq!(
        week.window.from,
        (now - Duration::days(7)).timestamp_millis()
    );
    for (from, to) in [
        ("2026-03-08", "2026-03-07"),
        ("2026-03-09", "2026-03-10"),
        ("invalid", "2026-03-08"),
    ] {
        assert!(plan(&a, now, json!({"range":"custom","from":from,"to":to})).is_err());
    }
    let custom = insert(
        &b,
        now,
        json!({"range":"custom","from":"2026-03-08","to":"2026-03-09"}),
    )?;
    assert_eq!(custom["reports"][0]["from"], day.window.from);
    assert_eq!(custom["reports"][0]["to"], now.timestamp_millis());
    assert!(Archive::load(&b, &config(), "")?.baseline().is_none());
    Ok(())
}

#[test]
fn daily_window_repeats_in_full_and_sets_the_since_checkpoint() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    configure(&b, config())?;
    let at = Local
        .with_ymd_and_hms(2026, 3, 9, 8, 30, 0)
        .single()
        .unwrap();
    let first = insert(&b, at, json!({}))?;
    assert_eq!(first["reports"][0]["range"], "yesterdayToNow");
    let archive = Archive::load(&b, &config(), "")?;
    let later = at + Duration::hours(2);
    for request in [
        json!({"range":"yesterdayToNow"}),
        json!({"regenerate":at.timestamp_millis()}),
    ] {
        let p = plan(&archive, later, request)?;
        assert_eq!(p.window.from, first["reports"][0]["from"]);
        assert_eq!(p.window.to, later.timestamp_millis());
        assert!(p.advance);
        assert_eq!(p.window.compare, Comparison::Overlapping);
        assert_eq!(
            archive.previous_states(&p)["private"],
            at.timestamp_millis()
        );
    }
    let since = plan(&archive, later, json!({"range":"since"}))?;
    assert_eq!(since.window.from, at.timestamp_millis() + 1);
    assert_eq!(since.window.compare, Comparison::Incremental);
    let distant = plan(&archive, later + Duration::days(3), json!({}))?;
    assert_eq!(distant.window.compare, Comparison::Dates);
    Ok(())
}

#[test]
fn regular_runs_advance_only_on_success_and_regenerate_uses_original_checkpoint() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    configure(&b, config())?;
    let t = Local
        .with_ymd_and_hms(2026, 12, 23, 9, 15, 0)
        .single()
        .unwrap();
    let first = insert(&b, t, json!({"range":"since"}))?;
    let start = t.timestamp_millis();
    assert_eq!(first["reports"][0]["from"], start - 86400000);
    assert!(!first.to_string().contains("private"));
    let later = t + Duration::hours(2);
    let second = insert(&b, later, json!({"range":"since"}))?;
    assert_eq!(second["reports"][0]["from"], start + 1);
    assert_eq!(second["reports"].as_array().unwrap().len(), 2);
    let recap = insert(&b, later + Duration::minutes(10), json!({"range":"day"}))?;
    assert_eq!(recap["baseline"], later.timestamp_millis());
    let saved = Archive::load(&b, &config(), "")?;
    let recent = plan(
        &saved,
        later + Duration::minutes(11),
        json!({"range":"day"}),
    )?;
    assert_eq!(recent.window.compare, Comparison::Dates);
    assert_eq!(
        saved.previous_states(&recent)["private"],
        later.timestamp_millis()
    );
    drop(b);
    let b = board(&dir)?;
    let archive = Archive::load(&b, &config(), "")?;
    let now = later + Duration::hours(1);
    let regular = plan(&archive, now, json!({"range":"since"}))?;
    assert_eq!(
        archive.previous_states(&regular)["private"],
        later.timestamp_millis()
    );
    assert!(plan(&archive, now, json!({"regenerate":1})).is_err());
    let older = plan(&archive, now, json!({"regenerate":start}))?;
    assert!(!older.advance);
    assert_eq!(older.window.to, start);
    let regenerate = json!({"regenerate":later.timestamp_millis()});
    let refresh = plan(&archive, now, regenerate.clone())?;
    assert_eq!(archive.previous_states(&refresh)["private"], start);
    assert_eq!(history(&b, "")?["baseline"], later.timestamp_millis());
    let result = insert(&b, now, regenerate)?;
    assert_eq!(result["reports"].as_array().unwrap().len(), 3);
    assert_eq!(result["reports"][0]["from"], start + 1);
    assert_eq!(result["baseline"], now.timestamp_millis());
    assert!(history(&b, "demo")?["baseline"].is_null());
    Ok(())
}

#[test]
fn regenerating_since_does_not_move_an_unchanged_edit_to_today() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    configure(&b, config())?;
    let at = Local::now();
    let mut archive = Archive::load(&b, &config(), "")?;
    let original = plan(&archive, at, json!({"range":"since"}))?;
    archive.insert(
        &original,
        json!({"generatedAt":at.timestamp_millis()}),
        json!({"a":{"signature":"same","editObservedAt":at.timestamp_millis(),"activityAt":at.timestamp_millis()},
            "b":{"signature":"original","activityAt":at.timestamp_millis()}}),
    )?;
    let later = at + Duration::days(4);
    let refresh = plan(&archive, later, json!({"regenerate":at.timestamp_millis()}))?;
    assert_eq!(
        archive.evidence_states(&refresh)["a"]["replaced"]["activityAt"],
        at.timestamp_millis()
    );
    archive.insert(
        &refresh,
        json!({"generatedAt":later.timestamp_millis()}),
        json!({"a":{"signature":"same","editObservedAt":later.timestamp_millis(),"activityAt":later.timestamp_millis()},
            "b":{"signature":"renamed","activityAt":at.timestamp_millis()}}),
    )?;
    let next = plan(&archive, later + Duration::minutes(1), json!({}))?;
    assert_eq!(
        archive.previous_states(&next)["a"]["editObservedAt"],
        at.timestamp_millis()
    );
    assert_eq!(
        archive.previous_states(&next)["a"]["activityAt"],
        at.timestamp_millis()
    );
    assert_eq!(
        archive.previous_states(&next)["b"]["editObservedAt"],
        later.timestamp_millis()
    );
    Ok(())
}

#[test]
fn corrections_are_local_to_the_scope_and_reset_restores_suggestions() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    configure(&b, config())?;
    let t = Local::now();
    let original = insert(&b, t, json!({}))?;
    let edit = |names: Value| -> Result<Value> {
        regroup(
            &b,
            serde_json::from_value(
                json!({"project":"","generatedAt":t.timestamp_millis(),"names":names}),
            )?,
        )
    };
    assert!(edit(json!({"api":"Warehouse","unknown":"Shop"})).is_err());
    assert!(edit(json!({"api":" ","web":"Shop"})).is_err());
    let split = edit(json!({"api":"Warehouse","web":"Shop"}))?;
    assert_eq!(split["reports"][0]["groups"].as_array().unwrap().len(), 2);
    let a = Archive::load(&b, &config(), "")?;
    let mut snapshot = json!({});
    a.context(
        &mut snapshot,
        &plan(&a, t + Duration::minutes(1), json!({}))?,
    );
    assert_eq!(snapshot["overrides"]["api"], "Warehouse");
    assert_eq!(snapshot["overrides"]["web"], "Shop");
    let mut suggestion = json!({"groups":[{"name":"Warehouse","summary":"","sources":[
        {"id":"web","label":"Web"},{"id":"api","label":"API"}]}]});
    report::regroup(&mut suggestion, &snapshot["overrides"])?;
    assert_eq!(suggestion["groups"].as_array().unwrap().len(), 2);
    assert_eq!(snapshot["hints"]["api"], "Shop");
    assert_eq!(snapshot["previous"]["heading"], "Progress");
    assert_eq!(edit(json!({}))?["reports"], original["reports"]);
    Ok(())
}

#[test]
fn editing_an_older_group_keeps_newer_corrections_to_other_sources() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    configure(&b, config())?;
    let first = Local::now();
    let second = first + Duration::minutes(1);
    insert(&b, first, json!({}))?;
    insert(&b, second, json!({}))?;
    let mut a = Archive::load(&b, &config(), "")?;
    for (time, names) in [
        (second, json!({"api":"Warehouse","web":"Shop"})),
        (first, json!({"api":"Shop","web":"Catalog"})),
    ] {
        a.edit(serde_json::from_value(
            json!({"project":"","generatedAt":time.timestamp_millis(),"names":names}),
        )?)?;
    }
    let mut snapshot = json!({});
    a.context(
        &mut snapshot,
        &plan(&a, second + Duration::minutes(1), json!({}))?,
    );
    assert_eq!(
        snapshot["overrides"],
        json!({"api":"Warehouse","web":"Catalog"})
    );
    assert_eq!(
        a.get(first.timestamp_millis())?["groups"][0]["name"],
        "Shop"
    );
    a.save(&b)?;
    let mut a = Archive::load(&b, &config(), "")?;
    a.edit(serde_json::from_value(
        json!({"project":"","generatedAt":first.timestamp_millis(),"names":{}}),
    )?)?;
    a.context(
        &mut snapshot,
        &plan(&a, second + Duration::minutes(2), json!({}))?,
    );
    assert_eq!(snapshot["overrides"], json!({"api":"Warehouse"}));
    Ok(())
}

#[test]
fn hiding_generated_chats_drops_prior_prose_and_hints_but_keeps_checkpoint() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut b = board(&dir)?;
    configure(&b, config())?;
    b.settings.show_generated = true;
    let t = Local::now();
    insert(&b, t, json!({}))?;
    b.settings.show_generated = false;
    let archive = Archive::load(&b, &config(), "")?;
    let mut next = json!({});
    archive.context(
        &mut next,
        &plan(&archive, t + Duration::minutes(1), json!({}))?,
    );
    assert!(next["previous"].is_null() && next["hints"].is_null());
    assert_eq!(archive.baseline(), Some(t.timestamp_millis()));
    assert_eq!(archive.get(t.timestamp_millis())?["heading"], "Progress");
    assert!(check_scope(&b, &config(), &archive.scope, true).is_err());
    Ok(())
}

#[test]
fn a_merge_pins_the_destination_across_new_suggestions() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let b = board(&dir)?;
    configure(&b, config())?;
    let t = Local::now();
    insert(&b, t, json!({}))?;
    let mut archive = Archive::load(&b, &config(), "")?;
    for name in ["Warehouse", "Shop"] {
        archive.edit(serde_json::from_value(json!({"project":"","generatedAt":t.timestamp_millis(),"names":{"api":name,"web":"Shop"}}))?)?;
    }
    archive.save(&b)?;
    let archive = Archive::load(&b, &config(), "")?;
    let mut next = json!({});
    archive.context(
        &mut next,
        &plan(&archive, t + Duration::minutes(1), json!({}))?,
    );
    assert_eq!(next["overrides"], json!({"api":"Shop","web":"Shop"}));
    let mut next_report = json!({"groups":[
        {"name":"API","summary":"","sources":[{"id":"api","label":"API"}]},
        {"name":"New web suggestion","summary":"","sources":[{"id":"web","label":"Shop Web"}]}]});
    report::regroup(&mut next_report, &next["overrides"])?;
    assert_eq!(next_report["groups"].as_array().unwrap().len(), 1);
    assert_eq!(next_report["groups"][0]["name"], "Shop");
    Ok(())
}
