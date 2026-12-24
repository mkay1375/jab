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

pub fn projects(p: &Value) -> Result<Value> {
    let dir = Path::new(home(p)?);
    let remote = if p["socket"].is_string() {
        rpc(p).and_then(list)
    } else {
        Ok(vec![])
    };
    let local = crate::discovery::project_roots(p);
    let saved = saved_projects(dir);
    let activity = crate::discovery::project_activity(p);
    let result = catalog(
        p,
        remote.as_deref().unwrap_or_default(),
        local.as_deref().unwrap_or_default(),
        saved.as_ref().unwrap_or(&Value::Null),
        activity.as_deref().unwrap_or_default(),
    );
    // An unavailable source must not hide usable results from another source.
    if result.is_empty() {
        remote?;
        saved?;
        local?;
    }
    Ok(Value::Array(result))
}

pub(super) fn catalog(
    p: &Value,
    remote: &[Value],
    local: &[(String, Option<String>)],
    saved: &Value,
    activity: &[(String, i64)],
) -> Vec<Value> {
    use std::{collections::BTreeMap, path::PathBuf};
    let mut roots = BTreeMap::<PathBuf, (Option<String>, Option<i64>)>::new();
    let mut add = |path: &str, name: Option<&str>| {
        if !absolute(path) || !Path::new(path).is_dir() {
            return;
        }
        let (label, _) = roots.entry(path.into()).or_default();
        if label.is_none() {
            *label = name.filter(|s| !s.is_empty()).map(str::to_owned);
        }
    };
    for entry in remote {
        for root in entry["roots"].as_array().into_iter().flatten() {
            if let Some(path) = root["path"].as_str() {
                add(path, entry["name"].as_str());
            }
        }
    }
    for (path, name) in local {
        add(path, name.as_deref());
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
                add(path, project["name"].as_str());
            }
        }
    }
    for path in saved["electron-saved-workspace-roots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        add(path, None);
    }
    for (path, updated) in activity {
        if let Some((_, last)) = roots.get_mut(Path::new(path)) {
            *last = (*last).max(Some(*updated));
        }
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
