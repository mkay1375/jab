//! On-demand briefings. Only the native worker resolves profiles, reads
//! snapshots and selects the command and prompt.
use crate::{
    board::{text, Board},
    engine::Engine,
};
use anyhow::{ensure, Context, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;

pub(crate) mod codex;
mod history;
mod models;
mod period;
mod report;
#[cfg(test)]
mod tests;
pub(crate) use codex::valid_model;
pub use history::{history, regroup, GroupEdit};
pub(crate) use models::effort as valid_effort;
pub use models::{models, ModelRequest};
pub use period::Generation;
pub(crate) use period::{Comparison, Window};
static GENERATING: Mutex<()> = Mutex::new(());
const CONFIG: &str = "briefing";

#[derive(Serialize, Deserialize, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub instance_id: String,
    pub notes: bool,
    pub chats: bool,
    #[serde(default)]
    pub context: bool,
    pub other: bool,
    #[serde(default)]
    pub model: String,
    #[serde(default = "medium")]
    pub reasoning: String,
    #[serde(default = "concise")]
    pub style: String,
    #[serde(default = "yes")]
    pub group: bool,
    #[serde(default)]
    pub quiet: bool,
}

fn yes() -> bool {
    true
}
fn medium() -> String {
    "medium".into()
}
fn concise() -> String {
    "concise".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            instance_id: String::new(),
            notes: false,
            chats: false,
            context: false,
            other: false,
            model: String::new(),
            reasoning: medium(),
            style: concise(),
            group: true,
            quiet: false,
        }
    }
}
impl Settings {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.model.is_empty() || codex::valid_model(&self.model),
            "Invalid Codex model ID."
        );
        ensure!(models::effort(&self.reasoning), "Invalid reasoning effort.");
        ensure!(
            matches!(self.style.as_str(), "concise" | "detailed"),
            "Invalid briefing detail level."
        );
        Ok(())
    }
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
            crate::harnesses::kind(p) == "codex"
                && p["id"] == cfg.instance_id
                && p["enabled"] == true
                && p["distro"].is_null()
                && p["home"].is_string()
        })
        .context("Choose an enabled local Codex instance in Daily briefing settings.")
}

// Keep the original permission identity so upgrading or changing the model
// doesn't hide earlier reports. A different set of sources needs new consent.
pub(crate) fn binding(board: &Board, cfg: &Settings) -> Value {
    let mut sources = std::collections::BTreeMap::new();
    for p in &board.profiles {
        if crate::harnesses::kind(p) == "codex"
            && p["enabled"] == true
            && (cfg.other || p["id"] == cfg.instance_id)
        {
            sources.insert(text(&p["id"]), json!([p["home"], p["distro"], p["socket"]]));
        }
    }
    let mut config =
        json!({"instanceId":cfg.instance_id,"notes":cfg.notes,"chats":cfg.chats,"other":cfg.other});
    // Omit false to preserve the scope of reports saved before project context.
    if cfg.context {
        config["context"] = json!(true);
    }
    json!({"config":config,"sources":sources})
}
pub fn settings(board: &Board) -> Result<Settings> {
    let saved = board.store.setting(CONFIG)?;
    if saved.is_null() {
        return Ok(Settings::default());
    }
    let cfg: Settings = serde_json::from_value(saved["config"].clone())?;
    if generator(board, &cfg).is_ok()
        && saved["sources"] == binding(board, &cfg)["sources"]
        && cfg.validate().is_ok()
    {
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
        cfg.validate()?;
        let mut saved = binding(board, &cfg);
        saved["config"] = json!(cfg);
        saved
    };
    board.store.save_setting(CONFIG, &saved)
}

fn check_scope(board: &Board, cfg: &Settings, scope: &Value, show_generated: bool) -> Result<()> {
    ensure!(
        board.settings.show_generated == show_generated
            && settings(board)? == *cfg
            && binding(board, cfg) == *scope,
        "Briefing settings changed. Generate again."
    );
    Ok(())
}

pub fn generate(engine: &Engine, request: Generation) -> Result<Value> {
    let _job = GENERATING
        .try_lock()
        .map_err(|_| anyhow::anyhow!("A briefing is already being generated."))?;
    let board = engine.lock();
    let cfg = settings(&board)?;
    let p = generator(&board, &cfg)?.clone();
    let mut history = history::Archive::load(&board, &cfg, &request.project)?;
    let now = Local::now();
    let plan = request.plan(&history, now)?;
    let input = board.briefing(
        &cfg,
        &request.project,
        &plan.window,
        &history.evidence_states(&plan),
    )?;
    drop(board);
    let mut snapshot = input.finish();
    ensure!(
        snapshot["tasks"].as_array().is_some_and(|t| !t.is_empty()),
        "No tasks found in this period. Choose “Load previous 7 days” on the board or check the selected project and instance."
    );
    let states = snapshot["states"].take();
    snapshot["to"] = json!(plan.window.to);
    snapshot["earlier"] = json!(plan.window.earlier);
    history.context(&mut snapshot, &plan);
    let check = || check_scope(&engine.lock(), &cfg, &history.scope, history.show_generated);
    check()?;
    let mut result = report::generate(text(&p["home"]), &cfg, &snapshot, check)?;
    result["date"] = json!(now.date_naive().to_string());
    result["generatedAt"] = json!(now.timestamp_millis());
    result["instance"] = p["name"].clone();
    result["requestedModel"] = json!(cfg.model);
    result["reasoning"] = json!(cfg.reasoning);
    result["group"] = json!(cfg.group);
    result["warning"] = json!([text(&snapshot["warning"]), text(&result["warning"])]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" "));
    let board = engine.lock();
    check_scope(&board, &cfg, &history.scope, history.show_generated)?;
    history.insert(&plan, result, states)?;
    history.save(&board)
}
