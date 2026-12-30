use super::*;
use crate::{board::extend, discovery};
use std::collections::HashSet;

pub(super) fn health(p: &Value, state: &str, history: &str, error: Option<&str>) -> Value {
    let (installation, authentication) = match kind(p) {
        "jsonl" => ("notRequired", "notRequired"),
        "acp" if matches!(state, "ready" | "limited") => ("installed", "unknown"),
        _ => ("unknown", "unknown"),
    };
    json!({"state":state,"installation":installation,"authentication":authentication,"history":history,"error":error})
}

// Inspect fixed executable names only. A transcript alone cannot tell us
// whether a CLI or a desktop editor is still installed or signed in.
fn installation(p: &Value) -> Option<&'static str> {
    if !p["distro"].is_null() {
        return None;
    }
    let names: &[&str] = match kind(p) {
        "codex" => &["codex"],
        "claude" => &["claude"],
        "opencode" => &["opencode"],
        "cursor" => &["cursor", "cursor-agent"],
        _ => return None,
    };
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&path).take(128).collect();
    if let Some(home) = std::env::home_dir() {
        dirs.extend([home.join(".local/bin"), home.join(".opencode/bin")]);
    }
    #[cfg(target_os = "macos")]
    dirs.extend(
        [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/Applications/Codex.app/Contents/Resources",
            "/Applications/Cursor.app/Contents/Resources/app/bin",
        ]
        .map(std::path::PathBuf::from),
    );
    let found = dirs.iter().any(|dir| {
        platform::absolute(&dir.to_string_lossy())
            && names.iter().any(|name| {
                dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
                    .is_file()
            })
    });
    found.then_some("installed")
}

fn report(p: &Value, caps: &Capabilities, empty: bool, warning: Option<&str>) -> Value {
    let history = if !caps.history {
        "unsupported"
    } else if empty {
        "empty"
    } else {
        "available"
    };
    let state = if warning.is_some() || !caps.history {
        "limited"
    } else {
        "ready"
    };
    let mut health = health(p, state, history, warning);
    if let Some(found) = installation(p) {
        health["installation"] = json!(found);
    }
    let mut capabilities = caps.clone();
    capabilities.open |= platform::agent_chat::supported(p) && caps.history;
    json!({"health":health,"capabilities":capabilities})
}

pub(crate) fn failure(p: &Value, error: &anyhow::Error) -> Value {
    let mut health = health(p, "error", "unavailable", Some(&error.to_string()));
    if kind(p) == "acp" && error.is::<acp::AuthenticationRequired>() {
        health["installation"] = json!("installed");
        health["authentication"] = json!("signedOut");
    }
    json!({"health":health, "capabilities":Capabilities::default()})
}

pub(crate) fn codex_report(p: &Value, empty: bool, warning: Option<&str>) -> Value {
    let open = platform::chat_link(p, "00000000-0000-0000-0000-000000000000").is_string();
    let socket = p["socket"].is_string();
    let history = socket
        || if p["distro"].is_string() {
            p["historyAvailable"] == true
        } else {
            discovery::indexed_history(p)
        };
    #[cfg(windows)]
    let send = platform::public_profiles(std::slice::from_ref(p))[0]["todoEligible"] == true;
    #[cfg(not(windows))]
    let send = cfg!(target_os = "macos") && open;
    report(
        p,
        &Capabilities {
            list: true,
            history,
            follow: true,
            live: socket,
            open,
            send,
        },
        empty,
        warning,
    )
}

fn scan(p: &Value, page: Option<&str>, changes: &Value) -> Result<Page> {
    let result = if kind(p) == "acp" {
        acp::validate(p)?;
        ensure!(
            p["trust"] == fingerprint(p)?,
            "The ACP command changed. Remove and check it again."
        );
        acp::scan(p, page, changes)?
    } else if p["distro"].is_string() {
        validate_files(p)?;
        wsl::scan(p, page, changes)?
    } else {
        files(p, page, changes)?
    };
    ensure!(
        serde_json::to_vec(&result.changes)?.len() <= 1024 * 1024
            && serde_json::to_vec(&result)?.len() <= 12 * 1024 * 1024
            && result
                .next
                .as_ref()
                .is_none_or(|s| !s.is_empty() && s.len() <= 4096)
            && !result.capabilities.open
            && !result.capabilities.send
            && result.sessions.iter().all(|s| !s.id.is_empty()
                && s.id.len() <= 1024
                && s.messages
                    .iter()
                    .all(|m| matches!(m.role.as_str(), "user" | "assistant"))),
        "Unsupported agent response or history size."
    );
    Ok(result)
}

pub(super) fn preview(engine: &Engine, mut checked: Value) -> Result<Value> {
    checked["id"] = json!("preview");
    checked["enabled"] = json!(true);
    let (mut output, mut sessions, acceptable) = if kind(&checked) == "codex" {
        let rows = if checked["distro"].is_string() {
            checked["historyAvailable"] = json!(wsl::indexed_history(&checked)?);
            wsl::preview(&checked)?
        } else {
            discovery::preview(&checked)?
        };
        let report = codex_report(&checked, rows.is_empty(), None);
        let sessions = rows
            .into_iter()
            .take(5)
            .map(|row| Session {
                id: text(&row["threadId"]).to_owned(),
                title: text(&row["title"]).to_owned(),
                cwd: row["projectFolder"].as_str().map(str::to_owned),
                created_at: millis(&row["createdAt"]),
                updated_at: millis(&row["updatedAt"]),
                status: codex_status(&row),
                ..Default::default()
            })
            .collect();
        (report, sessions, false)
    } else {
        let page = scan(&checked, None, &Value::Null)?;
        let acceptable = page.capabilities.list
            && (kind(&checked) == "acp"
                || (kind(&checked) == "cursor" && !page.sessions.is_empty())
                || (page.capabilities.history
                    && (kind(&checked) != "jsonl" || !page.sessions.is_empty())));
        (
            report(
                &checked,
                &page.capabilities,
                page.sessions.is_empty(),
                page.warning.as_deref(),
            ),
            page.sessions,
            acceptable,
        )
    };
    sessions.truncate(5);
    for s in &mut sessions {
        s.messages.truncate(4);
        for m in &mut s.messages {
            m.text = m.text.chars().take(1024).collect();
        }
    }
    output["sessions"] = json!(sessions);
    if acceptable {
        output["proof"] = json!(engine.lock().monitors.issue(checked));
    }
    Ok(output)
}

fn millis(v: &Value) -> Option<i64> {
    v.as_i64()?.checked_mul(1000)
}

pub(crate) fn codex_status(row: &Value) -> Status {
    match text(&row["codexStatus"]) {
        "Codex running" | "Last recorded turn is in progress" => Status::Running,
        "Waiting for input" | "Waiting for approval" => Status::AwaitingInput,
        "Last turn completed" => Status::Completed,
        "Last turn failed" | "Codex reported an error" | "Last turn interrupted" => Status::Failed,
        _ => Status::Unknown,
    }
}

fn save_session(b: &Board, p: &Value, session: &Session) -> Result<()> {
    let env = environment(p);
    let profile = text(&p["id"]);
    let id = b
        .store
        .session_id(&env, kind(p), profile, &session.id)?
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let old = b.store.row(&id)?.unwrap_or_default();
    let mut row = if old.is_null() {
        json!({"id":id})
    } else {
        old.clone()
    };
    let project = session
        .cwd
        .as_deref()
        .and_then(|path| {
            path.trim_end_matches(['/', '\\'])
                .rsplit(['/', '\\'])
                .next()
        })
        .filter(|v| !v.is_empty())
        .unwrap_or("Unknown project");
    let title = if session.title.trim().is_empty() {
        "Untitled conversation"
    } else {
        session.title.trim()
    };
    let updated = session
        .updated_at
        .or(session.created_at)
        .map(|at| at as f64 / 1000.);
    let created = session.created_at.map(|at| at as f64 / 1000.).or(updated);
    extend(
        &mut row,
        json!({
            "environmentId":env,"instanceId":profile,"harness":kind(p),"threadId":session.id,
            "nativeId":session.id,"sourceMetadata":session.metadata,"sourceStatus":session.status,
            "attentionReason":session.attention,"title":title,"cwd":session.cwd,"project":project,
            "createdAt":created,"updatedAt":updated,
            "userMessageCount":session.messages.iter().filter(|m|m.role=="user").count()
        }),
    );
    let key = format!("monitor.v1.transcript.{id}");
    let messages = json!(session.messages);
    let mut revision = old["transcriptRevision"].as_u64().unwrap_or_default();
    if b.store.setting(&key)? != messages {
        b.store.save_setting(&key, &messages)?;
        revision = revision.saturating_add(1);
    }
    row["transcriptRevision"] = json!(revision);
    b.write(&old, row)?;
    Ok(())
}

pub(crate) fn conversation(
    b: &Board,
    row: &Value,
    p: &Value,
    before: Option<&str>,
) -> Result<Value> {
    ensure!(
        kind(row) == kind(p) && environment(p) == row["environmentId"],
        "Source changed."
    );
    let cached = b
        .store
        .setting(&format!("monitor.v1.transcript.{}", text(&row["id"])))?;
    let messages = cached.as_array().context("History unavailable.")?;
    let end = before
        .map(str::parse::<usize>)
        .transpose()?
        .unwrap_or(messages.len());
    ensure!(end <= messages.len(), "Refresh the transcript.");
    let start = end.saturating_sub(50);
    let page: Vec<_> = messages[start..end]
        .iter()
        .map(|m| {
            json!({
                "role":if m["role"]=="user" {"You"} else {"Assistant"},"text":m["text"]
            })
        })
        .collect();
    Ok(
        json!({"title":row["customTitle"].as_str().or(row["title"].as_str()),"project":row["project"],
        "instance":p["name"],"messages":page,"nextCursor":(start>0).then(||start.to_string()),"harness":kind(p),"openUrl":platform::agent_chat::link(b,p,row)}),
    )
}

// File readers return changed sessions and a checkpoint covering all native
// IDs. JSONL and SQLite instead return a full paged snapshot on change, an
// unchanged checkpoint on a cache hit, or null if pages came from mixed scans.
// ACP provides a complete list within a single connection.
fn inventory(b: &Board, p: &Value, progress: &Value, page: &Page) -> Result<bool> {
    let profile = text(&p["id"]);
    let prior = progress["seen"] == true;
    let continuing = progress["next"].is_string();
    let files = matches!(kind(p), "claude" | "cursor");
    if !page.capabilities.list {
        return Ok(prior);
    }
    if kind(p) != "acp" {
        if page.changes.is_null() {
            b.store.clear_inventory(profile)?;
            return Ok(prior || !page.sessions.is_empty());
        }
        if !continuing
            && page.next.is_none()
            && page.sessions.is_empty()
            && progress["changes"] == page.changes
        {
            return Ok(prior);
        }
    }
    let ids = if files {
        if page.next.is_some() {
            return Ok(prior || !page.sessions.is_empty());
        }
        json!(page
            .changes
            .as_object()
            .context("Missing file inventory.")?
            .iter()
            .filter_map(|(id, checkpoint)| (checkpoint["empty"] != true).then_some(id))
            .collect::<Vec<_>>())
    } else {
        json!(page.sessions.iter().map(|s| &s.id).collect::<Vec<_>>())
    };
    if page.next.is_some() {
        b.store.stage_inventory(profile, &ids)?;
        return Ok(prior || !page.sessions.is_empty());
    }
    b.store
        .reconcile_inventory(&environment(p), kind(p), profile, &ids)
}

// One profile worker at a time. Never hold the board lock while talking to a reader.
// Bound pages per poll and resume at the last atomically published checkpoint.
pub(crate) fn sync(engine: &Engine, p: &Value, generation: u64) -> Result<Value> {
    sync_with(engine, p, generation, scan)
}

pub(crate) fn sync_with(
    engine: &Engine,
    p: &Value,
    generation: u64,
    mut read: impl FnMut(&Value, Option<&str>, &Value) -> Result<Page>,
) -> Result<Value> {
    let current = |b: &Board| {
        b.monitors.generation == generation && p["enabled"] == true && b.profiles.contains(p)
    };
    let key = format!("monitor.v1.cursor.{}", text(&p["id"]));
    let mut progress = {
        let b = engine.lock();
        ensure!(current(&b), "Profile changed.");
        b.store.setting(&key)?
    };
    ensure!(
        progress.is_null() || progress["scope"] == stable_id(p),
        "Unexpected monitor checkpoint."
    );
    // Old file checkpoints did not distinguish empty transcripts from
    // unchanged sessions. Force one full pass for those readers.
    let version = if matches!(kind(p), "claude" | "cursor") {
        2
    } else {
        1
    };
    if progress["inventoryVersion"] != version {
        progress = Value::Null;
    }
    let mut tokens = HashSet::new();
    let mut warning = None;
    for _ in 0..8 {
        let cursor = progress["next"].as_str();
        ensure!(
            tokens.insert(cursor.map(str::to_owned)),
            "Repeated agent cursor."
        );
        ensure!(current(&engine.lock()), "Profile changed.");
        let page = read(p, cursor, &progress["changes"])?;
        ensure!(
            !page
                .next
                .as_ref()
                .is_some_and(|next| tokens.contains(&Some(next.clone()))),
            "Repeated agent cursor."
        );
        let b = engine.lock();
        ensure!(current(&b), "Profile changed.");
        let tx = b.store.db.unchecked_transaction()?;
        for session in &page.sessions {
            save_session(&b, p, session)?;
        }
        let seen = inventory(&b, p, &progress, &page)?;
        let next = json!({"inventoryVersion":version,"scope":stable_id(p),"next":page.next,"changes":page.changes,"seen":seen});
        if next != progress {
            b.store.save_setting(&key, &next)?;
        }
        tx.commit()?;
        progress = next;
        warning = warning.or(page.warning);
        if page.next.is_none() || tokens.len() == 8 {
            return Ok(report(p, &page.capabilities, !seen, warning.as_deref()));
        }
    }
    unreachable!()
}
