use super::{codex::valid_model, generator, Settings};
use crate::board::{text, Board};
use anyhow::Result;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, io::Read, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRequest {
    instance_id: String,
}

pub(crate) fn effort(value: &str) -> bool {
    matches!(
        value,
        "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
    )
}

// This cache is an optional UI hint. Never return the model instructions,
// provider configuration or other contents of the selected Codex home.
fn catalog(home: &Path) -> Option<Vec<Value>> {
    if !home.is_absolute() {
        return None;
    }
    let path = home.join("models_cache.json");
    let metadata = fs::symlink_metadata(&path).ok()?;
    const MAX: u64 = 8 * 1024 * 1024;
    if !metadata.is_file() || metadata.len() > MAX {
        return None;
    }
    let cache: Value = serde_json::from_reader(fs::File::open(path).ok()?.take(MAX)).ok()?;
    let mut list = vec![];
    for model in cache["models"].as_array()? {
        let slug = text(&model["slug"]);
        if model["visibility"] != "list" || !valid_model(slug) {
            continue;
        }
        let name = text(&model["display_name"]);
        let efforts: Vec<_> = model["supported_reasoning_levels"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| text(&r["effort"]))
            .filter(|v| !v.is_empty() && effort(v))
            .collect();
        list.push(json!({"slug":slug,"name":if name.is_empty()||name.len()>160{slug}else{name},"efforts":efforts}));
    }
    Some(list)
}
pub fn models(board: &Board, request: ModelRequest) -> Result<Value> {
    let p = generator(
        board,
        &Settings {
            instance_id: request.instance_id,
            ..Settings::default()
        },
    )?;
    Ok(json!({"models":catalog(Path::new(text(&p["home"]))).unwrap_or_default()}))
}

#[cfg(test)]
#[test]
fn filters_catalog_to_visible_valid_models_and_efforts() -> Result<()> {
    let dir = tempfile::tempdir()?;
    assert!(catalog(dir.path()).is_none());
    fs::write(dir.path().join("models_cache.json"),json!({"models":[
        {"visibility":"list","slug":"demo","instructions":"private","supported_reasoning_levels":[{"effort":"medium"},{"effort":"max"},{"effort":"ultra"},{"effort":"invalid"}]},
        {"visibility":"hide","slug":"hidden"},{"visibility":"list","slug":"--flag"}
    ]}).to_string())?;
    assert_eq!(
        catalog(dir.path()).unwrap(),
        vec![json!({"slug":"demo","name":"demo","efforts":["medium","max","ultra"]})]
    );
    Ok(())
}
