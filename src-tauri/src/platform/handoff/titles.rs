//! Optional naming pass for an already queued Todo. No thread is started here.
use super::*;
use crate::briefing::{codex, Settings};
use std::cmp::Reverse;
use std::time::Duration;

fn candidates(rows: &[Value]) -> Vec<Settings> {
    let mut ranked = vec![];
    for row in rows {
        let model = row["model"].as_str().unwrap_or_default();
        let description = row["description"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        if row["hidden"] != false
            || row["deprecated"] == true
            || row["available"] == false
            || !codex::valid_model(model)
            || ["premium", "deprecated", "most capable", "unavailable"]
                .iter()
                .any(|s| description.contains(s))
        {
            continue;
        }
        // Descriptions are hints, not a price list. Never default to the
        // task model or the account default when no lightweight model fits.
        let tier = if [
            "affordable",
            "low-cost",
            "lightweight",
            "simpler tasks",
            "simple tasks",
            "easier tasks",
        ]
        .iter()
        .any(|s| description.contains(s))
            || model.ends_with("-luna")
            || model.ends_with("-nano")
            || model.ends_with("-mini")
        {
            0
        } else if description.starts_with("efficient model") {
            1
        } else {
            continue;
        };
        let Some(levels) = row["supportedReasoningEfforts"].as_array() else {
            continue;
        };
        let Some(effort) = [
            "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
        ]
        .into_iter()
        .find(|e| levels.iter().any(|v| v["reasoningEffort"] == *e)) else {
            continue;
        };
        let version = model
            .split(['-', '.'])
            .filter_map(|s| s.parse::<u32>().ok())
            .collect::<Vec<_>>();
        ranked.push((tier, Reverse(version), model, effort));
    }
    ranked.sort();
    let mut seen = HashSet::new();
    ranked
        .into_iter()
        .filter(|(_, _, m, _)| seen.insert(*m))
        .take(3)
        .map(|(_, _, model, effort)| Settings {
            model: model.into(),
            reasoning: effort.into(),
            ..Settings::default()
        })
        .collect()
}

pub(crate) fn improve(
    cli: &Path,
    cwd: &str,
    thread: &str,
    initial: &str,
    prompt: &str,
    current: impl Fn() -> Result<Value>,
) -> Result<()> {
    let id = thread_id(thread)?.to_owned();
    let profile = current()?;
    let choices = Helper::new(&profile, cwd, cli)?.run(|client| {
        let mut rows = vec![];
        let mut cursor = Value::Null;
        for _ in 0..5 {
            let result = client.call(
                "model/list",
                json!({"includeHidden":false,"limit":100,"cursor":cursor}),
            )?;
            rows.extend_from_slice(result["data"].as_array().context("Missing models")?);
            cursor = result["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        Ok(candidates(&rows))
    })?;
    for cfg in choices {
        let profile = current()?;
        let mut command = Command::new(cli);
        command
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CODEX_SQLITE_HOME")
            .env_remove("CODEX_INTERNAL_ORIGINATOR_OVERRIDE")
            .env_remove("CODEX_APP_SERVER_USE_LOCAL_DAEMON")
            .env_remove("CODEX_ELECTRON_USER_DATA_PATH");
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x08000000);
        let Ok(answer) = codex::execute(
            command,
            Path::new(home(&profile)?),
            &cfg,
            codex::Stage::Title,
            &json!({"request":prompt}),
            Duration::from_secs(20),
        ) else {
            continue;
        };
        let title = answer.body["title"].as_str().unwrap_or_default().trim();
        if title.is_empty() || title.chars().any(char::is_control) || title.chars().count() > 60 {
            continue;
        }
        let (cwd, initial, title) = (cwd.to_owned(), initial.to_owned(), title.to_owned());
        return Helper::new(&current()?, &cwd, cli)?.run(move |client| {
            let result = client.call("thread/read", json!({"threadId":id,"includeTurns":false}))?;
            let thread = &result["thread"];
            ensure!(
                thread["id"] == id
                    && same_project(&cwd, &thread["cwd"])
                    && thread["name"] == initial,
                "Chat changed"
            );
            client.call("thread/name/set", json!({"threadId":id,"name":title}))?;
            Ok(())
        });
    }
    bail!("No suggested title")
}

#[test]
fn ranks_new_lightweight_models_and_uses_lowest_advertised_effort() {
    let model = |id: &str, description: &str| {
        json!({"model":id,"description":description,
        "hidden":false,"supportedReasoningEfforts":[{"reasoningEffort":"high"},{"reasoningEffort":"minimal"}]})
    };
    let mut hidden = model("gpt-14-luna", "");
    hidden["hidden"] = json!(true);
    let list = candidates(&[
        hidden,
        model("gpt-12-luna", "Deprecated"),
        model("gpt-11", "Premium lightweight"),
        model("gpt-10", "Most capable model"),
        model("--flag", "affordable"),
        model("gpt-7-luna", ""),
        model("gpt-7-luna", ""),
        model("gpt-9-new", "Lightweight model"),
        model("gpt-8-luna", ""),
        model("gpt-10-terra", "Efficient model"),
    ]);
    assert_eq!(
        list.iter().map(|s| s.model.as_str()).collect::<Vec<_>>(),
        ["gpt-9-new", "gpt-8-luna", "gpt-7-luna"]
    );
    assert!(list.iter().all(|s| s.reasoning == "minimal"));
    assert!(candidates(&[model("default", "General purpose")]).is_empty());
}
