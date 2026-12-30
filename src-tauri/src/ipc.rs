//! IPC bodies are decoded before the worker sees a command. External Codex
//! records retain version-specific fields when crossing the WebView boundary.
use crate::board::Input;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

macro_rules! record {
    ($name:ident { $($key:ident: $ty:ty),* }) => {
        #[derive(Deserialize,Serialize)]
        #[serde(rename_all="camelCase")]
        pub struct $name { $($key:$ty),* }
    };
}
record!(Url { url: String });
record!(TodoId { id: String });
record!(TodoPrompt { prompt: String, skills: Vec<crate::board::drafts::Skill> });
record!(TodoSkills {
    id: String,
    instance_id: String,
    cwd: String,
    browsed: bool
});
record!(Pull {url:Option<String>});
record!(Note { note: String });
record!(Title { title: String });
record!(Hold { later: bool, column_id: Option<String> });
record!(Completion { done: bool });
record!(Override {enabled:Option<bool>});
record!(Countdown { turn_id: String });
record!(Configure {
    auto_resolve: Value
});
record!(Refreshing { refreshing: bool });
record!(Requested { requested: bool });
record!(InstancesDetected {profiles:Vec<Value>});
record!(Instances {instances:Vec<Value>});
record!(Layout {
    column_layout: Value
});
record!(Transcript {harness:Option<String>,messages:Vec<Value>,next_cursor:Option<String>,title:Value,project:Value,instance:Value,open_url:Value});
record!(ProjectPath { path: String });
record!(Project {
    environment_id: String,
    name: String,
    path: String,
    project_open_url: Value,
    last_used: Option<i64>
});
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Columns {
    collapsed_columns: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width_mode: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum PreferencePatch {
    Legacy {
        legacy: BTreeMap<String, String>,
    },
    Changes {
        changes: BTreeMap<String, Option<String>>,
    },
}
pub type Preferences = BTreeMap<String, String>;
pub type Fields = BTreeMap<String, Value>;

pub fn decode<T: serde::de::DeserializeOwned>(input: &Input, action: &str) -> anyhow::Result<()> {
    if let Some(key) = match action {
        "auto_resolve" => Some("enabled"),
        "pull" => Some("url"),
        _ => None,
    } {
        anyhow::ensure!(input.body.get(key).is_some(), "Missing {key}");
    }
    T::deserialize(&input.body)?;
    Ok(())
}
