use super::*;
fn list(mut client: transport::Rpc) -> Result<Vec<Value>> {
    let mut params = json!({"limit":100});
    let mut cursors = HashSet::new();
    let mut all = vec![];
    loop {
        let page = client.call("project/list", params.clone())?;
        all.extend_from_slice(page["data"].as_array().context("Invalid Codex list.")?);
        let Some(next) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
            break;
        };
        ensure!(cursors.insert(next.to_owned()), "Repeated Codex cursor.");
        params["cursor"] = json!(next);
    }
    Ok(all)
}

fn saved_projects(dir: &Path) -> Result<Value> {
    let file = dir.join(".codex-global-state.json");
    if !file.try_exists()? {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_slice(&fs::read(file)?)?)
}

fn configured_projects(dir: &Path) -> Result<Vec<String>> {
    let file = dir.join("config.toml");
    if !file.try_exists()? {
        return Ok(vec![]);
    }
    // Parse errors may contain private config lines.
    let config: toml::Table = toml::from_str(&fs::read_to_string(file)?)
        .map_err(|_| anyhow::anyhow!("Could not parse Codex config.toml."))?;
    Ok(config
        .get("projects")
        .and_then(toml::Value::as_table)
        .map(|projects| projects.keys().cloned().collect())
        .unwrap_or_default())
}

pub fn projects(p: &Value) -> Result<Value> {
    let dir = Path::new(home(p)?);
    let remote = if p["socket"].is_string() {
        rpc(p).and_then(list)
    } else {
        Ok(vec![])
    };
    let saved = saved_projects(dir);
    let configured = configured_projects(dir);
    let activity = crate::discovery::project_activity(p);
    let result = catalog(
        p,
        remote.as_deref().unwrap_or_default(),
        saved.as_ref().unwrap_or(&Value::Null),
        configured.as_deref().unwrap_or_default(),
        activity.as_deref().unwrap_or_default(),
    );
    // An unavailable source must not hide usable results from another source.
    if result.is_empty() {
        remote?;
        saved?;
        configured?;
        activity?;
    }
    Ok(Value::Array(result))
}

pub(super) fn catalog(
    p: &Value,
    remote: &[Value],
    saved: &Value,
    configured: &[String],
    activity: &[(String, i64)],
) -> Vec<Value> {
    use std::{collections::BTreeMap, path::PathBuf};
    let mut roots = BTreeMap::<PathBuf, (Option<String>, Option<i64>)>::new();
    let mut add = |path: &str, name: Option<&str>, updated: Option<i64>, discovered: bool| {
        if !absolute(path) || (discovered && !Path::new(path).is_dir()) {
            return;
        }
        let (label, last) = roots.entry(path.into()).or_default();
        if label.is_none() {
            *label = name.filter(|s| !s.is_empty()).map(str::to_owned);
        }
        *last = (*last).max(updated);
    };
    for entry in remote {
        for root in entry["roots"].as_array().into_iter().flatten() {
            if let Some(path) = root["path"].as_str() {
                add(path, entry["name"].as_str(), None, false);
            }
        }
    }
    // project-order can omit older projects.
    if let Some(projects) = saved["local-projects"].as_object() {
        for project in projects.values() {
            for path in project["rootPaths"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                add(path, project["name"].as_str(), None, false);
            }
        }
    }
    for path in saved["electron-saved-workspace-roots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        add(path, None, None, false);
    }
    for path in configured {
        add(path, None, None, true);
    }
    for (path, updated) in activity {
        add(path, None, Some(*updated), true);
    }
    roots
        .into_iter()
        .map(|(root, (label, last))| {
            let path = root.to_string_lossy();
            let name = label
                .as_deref()
                .or_else(|| root.file_name()?.to_str())
                .unwrap_or(&path);
            json!({"path":path,"name":name,"projectOpenUrl":project_link(p,&path),"lastUsed":last})
        })
        .collect()
}
