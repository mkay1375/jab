//! On-demand only. The WebView selects a project, never a command, prompt or path.
use crate::{
    board::{text, Board},
    engine::Engine,
};
use anyhow::{ensure, Context, Result};
use chrono::{Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;

mod codex;
mod report;
static GENERATING: Mutex<()> = Mutex::new(());
const CONFIG: &str = "briefing";
const HISTORY: &str = "briefing-history";

#[derive(Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub instance_id: String,
    pub notes: bool,
    pub chats: bool,
    pub other: bool,
}
#[derive(Deserialize)]
pub struct Scope {
    #[serde(rename = "project")]
    _project: String,
}

fn generator<'a>(board: &'a Board, cfg: &Settings) -> Result<&'a Value> {
    board
        .profiles
        .iter()
        .find(|p| {
            p["id"] == cfg.instance_id
                && p["enabled"] == true
                && p["distro"].is_null()
                && p["home"].is_string()
        })
        .context("Choose an enabled local Codex instance in Daily briefing settings.")
}

// Bind permission to the specific source homes as well as the destination.
// A changed profile requires a fresh opt-in before sharing any context.
fn binding(board: &Board, cfg: &Settings) -> Value {
    let mut sources = std::collections::BTreeMap::new();
    for p in &board.profiles {
        if p["enabled"] == true && (cfg.other || p["id"] == cfg.instance_id) {
            sources.insert(text(&p["id"]), json!([p["home"], p["distro"], p["socket"]]));
        }
    }
    json!({"config":cfg,"sources":sources})
}
pub fn settings(board: &Board) -> Result<Settings> {
    let saved = board.store.setting(CONFIG)?;
    if saved.is_null() {
        return Ok(Settings::default());
    }
    let cfg: Settings = serde_json::from_value(saved["config"].clone())?;
    if generator(board, &cfg).is_ok() && saved == binding(board, &cfg) {
        Ok(cfg)
    } else {
        Ok(Settings::default())
    }
}
pub fn configure(board: &Board, cfg: Settings) -> Result<()> {
    let saved = if cfg.instance_id.is_empty() {
        Value::Null
    } else {
        generator(board, &cfg)?;
        binding(board, &cfg)
    };
    board.store.save_setting(CONFIG, &saved)
}
fn saved_reports(board: &Board) -> Result<Vec<Value>> {
    let list = board.store.setting(HISTORY)?;
    Ok(match list {
        Value::Array(items) => items,
        _ => vec![],
    })
}
pub fn history(board: &Board, project: &str) -> Result<Value> {
    let cfg = settings(board)?;
    let scope = binding(board, &cfg);
    let reports: Vec<_> = if cfg.instance_id.is_empty() {
        vec![]
    } else {
        saved_reports(board)?
            .into_iter()
            .filter(|v| v["scope"] == scope && v["project"] == project)
            .map(|mut v| v["report"].take())
            .collect()
    };
    Ok(json!({"today":Local::now().date_naive().to_string(),"reports":reports}))
}
fn check_scope(board: &Board, scope: &Value) -> Result<()> {
    ensure!(
        board.store.setting(CONFIG)? == *scope && binding(board, &settings(board)?) == *scope,
        "Briefing settings changed. Generate again."
    );
    Ok(())
}
fn save(board: &Board, project: &str, scope: &Value, report: Value) -> Result<Value> {
    check_scope(board, scope)?;
    let mut list = saved_reports(board)?;
    list.retain(|v| {
        v["scope"] != *scope || v["project"] != project || v["report"]["date"] != report["date"]
    });
    list.insert(0, json!({"scope":scope,"project":project,"report":report}));
    list.truncate(30);
    board.store.save_setting(HISTORY, &json!(list))?;
    history(board, project)
}
pub fn generate(engine: &Engine, project: &str) -> Result<Value> {
    let _job = GENERATING
        .try_lock()
        .map_err(|_| anyhow::anyhow!("A briefing is already being generated."))?;
    ensure!(project.len() <= 32768, "Invalid project");
    let board = engine.lock();
    let cfg = settings(&board)?;
    let p = generator(&board, &cfg)?.clone();
    let scope = binding(&board, &cfg);
    let input = board.briefing(&cfg, project)?;
    drop(board);
    let snapshot = input.finish();
    ensure!(snapshot["tasks"].as_array().is_some_and(|t|!t.is_empty()),"No open tasks or recorded completions yesterday in this scope. Load more history or check the selected project and instance.");
    let at = snapshot["asOf"].as_i64().context("Missing snapshot time")?;
    let date = Local
        .timestamp_millis_opt(at)
        .single()
        .context("Invalid snapshot time")?
        .date_naive()
        .to_string();
    check_scope(&engine.lock(), &scope)?;
    let answer = codex::run(text(&p["home"]), &snapshot)?;
    let mut report = report::assemble(&snapshot, answer)?;
    report["date"] = json!(date);
    report["generatedAt"] = json!(at);
    report["instance"] = p["name"].clone();
    report["warning"] = snapshot["warning"].clone();
    save(&engine.lock(), project, &scope, report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Store;

    #[test]
    fn history_is_scoped_replaced_and_persisted() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut b = Board::new(Store::open(dir.path(), None)?)?;
        let profiles = vec![
            json!({"id":"work","enabled":true,"home":"/workspace/work"}),
            json!({"id":"wsl","enabled":true,"home":"/workspace/demo","distro":"demo"}),
        ];
        b.profiles = profiles.clone();
        let config = || Settings {
            instance_id: "work".into(),
            ..Default::default()
        };
        assert!(configure(
            &b,
            Settings {
                instance_id: "wsl".into(),
                ..Default::default()
            }
        )
        .is_err());
        assert!(settings(&b)?.instance_id.is_empty());
        configure(&b, config())?;
        let scope = binding(&b, &config());
        for n in 0..2 {
            save(
                &b,
                "demo",
                &scope,
                json!({"date":"2026-03-04","generation":n}),
            )?;
        }
        drop(b);
        let mut b = Board::new(Store::open(dir.path(), None)?)?;
        b.profiles = profiles;
        assert_eq!(
            history(&b, "demo")?["reports"],
            json!([{"date":"2026-03-04","generation":1}])
        );
        assert_eq!(history(&b, "")?["reports"], json!([]));
        configure(
            &b,
            Settings {
                notes: true,
                ..config()
            },
        )?;
        assert_eq!(history(&b, "demo")?["reports"], json!([]));
        assert!(save(&b, "demo", &scope, json!({})).is_err());
        b.profiles[0]["home"] = json!("/workspace/changed");
        assert!(settings(&b)?.instance_id.is_empty());
        Ok(())
    }

    #[test]
    fn model_cannot_invent_refs_evidence_or_move_tasks() -> Result<()> {
        let input = json!({"tasks":[{"id":"a","done":true,"state":"Merged","title":"Receipt","pr":80},{"id":"b","done":false,"state":"Waiting for input","note":"Choose retry count"}]});
        let mut answer = json!({"heading":"Two updates","lead":"Review checkout.","items":[{"id":"b","detail":"Waiting","done":true},{"id":"a","detail":"Merged"}],"next":[{"id":"b","level":"Confirmed","title":"Pick a retry limit","detail":"Reply","evidence":"invented"}]});
        let result = report::assemble(&input, answer.clone())?;
        assert_eq!(result["open"][0]["id"], "b");
        assert_eq!(result["done"][0]["title"], "Receipt");
        assert!(text(&result["next"][0]["evidence"]).contains("Choose retry count"));
        for invalid in ["a", "invented"] {
            answer["next"][0]["id"] = json!(invalid);
            assert!(report::assemble(&input, answer.clone()).is_err());
        }
        answer["next"] = json!([]);
        answer["items"][0]["id"] = json!("a");
        assert!(report::assemble(&input, answer).is_err());
        Ok(())
    }
}
