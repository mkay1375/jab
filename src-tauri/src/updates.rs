use crate::{alert, board::now, engine::Engine, external_link, storage::Store};
use anyhow::{ensure, Context, Result};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    AppHandle, Emitter, Manager, Wry,
};
use tauri_plugin_updater::{Update, UpdaterExt};

const LAST_CHECK: &str = "lastUpdateCheck";
const KEY: Option<&str> = option_env!("JAB_UPDATER_KEY");
const FEED: Option<&str> = option_env!("JAB_UPDATER_URL");
const RELEASES: &str = "https://github.com/mkay1375/jab/releases/latest";

fn configured() -> bool {
    KEY.is_some_and(|s| !s.trim().is_empty()) && FEED.is_some_and(|s| s.starts_with("https://"))
}

#[derive(Debug, PartialEq)]
struct Preferences {
    check: bool,
    install: bool,
}

#[derive(Debug, PartialEq)]
enum Action {
    Skip,
    Ask,
    Install,
}

impl Preferences {
    fn action(&self, background: bool) -> Action {
        if !background {
            Action::Ask
        } else if !self.check {
            Action::Skip
        } else if self.install {
            Action::Install
        } else {
            Action::Ask
        }
    }

    fn load(store: &Store) -> Result<Self> {
        let saved = store.setting("updates")?;
        let check = saved.is_null() || saved["check"] == true;
        Ok(Self {
            check,
            install: check && saved["install"] == true,
        })
    }

    fn save(&self, store: &Store) -> Result<()> {
        store.save_setting(
            "updates",
            &json!({"check":self.check,"install":self.check && self.install}),
        )
    }
}

fn preferences(app: &AppHandle) -> Result<Preferences> {
    Preferences::load(&app.state::<Arc<Engine>>().lock().store)
}

pub struct Controls {
    check: CheckMenuItem<Wry>,
    install: CheckMenuItem<Wry>,
}

impl Controls {
    pub fn append(app: &tauri::App, menu: &Menu<Wry>) -> Result<Option<Self>> {
        menu.append(&MenuItem::with_id(
            app,
            "update",
            "Check for Updates…",
            true,
            None::<&str>,
        )?)?;
        if !configured() {
            return Ok(None);
        }
        let prefs = preferences(app.handle())?;
        let check = CheckMenuItem::with_id(
            app,
            "check-automatically",
            "Automatically Check for Updates",
            true,
            prefs.check,
            None::<&str>,
        )?;
        let install = CheckMenuItem::with_id(
            app,
            "install-automatically",
            "Automatically Download and Install",
            prefs.check,
            prefs.install,
            None::<&str>,
        )?;
        menu.append_items(&[&check, &install])?;
        Ok(Some(Self { check, install }))
    }

    pub fn save(&self, app: &AppHandle) -> Result<()> {
        save_preferences(
            app,
            Preferences {
                check: self.check.is_checked()?,
                install: self.install.is_checked()?,
            },
        )
    }
}

fn save_preferences(app: &AppHandle, next: Preferences) -> Result<()> {
    ensure!(
        configured(),
        "Automatic updates are unavailable in this build."
    );
    let result = next.save(&app.state::<Arc<Engine>>().lock().store);
    // Refresh from storage even on failure to restore any toggled tray item.
    let saved = preferences(app)?;
    let _ = app.emit("updates-changed", ());
    if let Some(controls) = app.try_state::<Controls>() {
        controls.check.set_checked(saved.check)?;
        controls.install.set_checked(saved.install)?;
        controls.install.set_enabled(saved.check)?;
    }
    result
}

#[tauri::command]
pub fn save_update_preferences(app: AppHandle, check: bool, install: bool) -> Result<(), String> {
    save_preferences(&app, Preferences { check, install }).map_err(|e| e.to_string())
}

#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Checking,
    Current,
    Available(Box<Update>),
    Downloading(String, Option<u8>),
    Installing(String),
    Ready(String),
    Error(String),
}

#[derive(Clone, Copy, PartialEq)]
enum Request<'a> {
    Check,
    Install(&'a str),
    Restart,
    Tray,
    Background,
}

enum Operation {
    Check,
    Install(Box<Update>),
    Restart,
    PromptRestart,
    Skip,
}

impl Phase {
    fn operation(&self, request: Request<'_>) -> Result<Operation> {
        match (self, request) {
            (Self::Ready(_), Request::Restart) => Ok(Operation::Restart),
            (Self::Ready(_), Request::Tray) => Ok(Operation::PromptRestart),
            // Never replace a bundle twice while still running the old version.
            (Self::Ready(_), _) => Ok(Operation::Skip),
            (_, Request::Restart) => anyhow::bail!("No update is ready to restart."),
            // Use the exact native offer shown to the user. A webview cannot
            // supply its own download URL, verification key or executable.
            (Self::Available(update), Request::Install(version)) if update.version == version => {
                Ok(Operation::Install(update.clone()))
            }
            (_, Request::Install(_)) => {
                anyhow::bail!("This offer has changed. Check for updates again.")
            }
            _ => Ok(Operation::Check),
        }
    }

    fn snapshot(&self, version: &str, store: &Store) -> Result<Value> {
        let prefs = Preferences::load(store)?;
        let (phase, offered, progress, error) = match self {
            Self::Idle => ("idle", None, None, None),
            Self::Checking => ("checking", None, None, None),
            Self::Current => ("current", None, None, None),
            Self::Available(update) => ("available", Some(&update.version), None, None),
            Self::Downloading(v, percent) => ("downloading", Some(v), *percent, None),
            Self::Installing(v) => ("installing", Some(v), None, None),
            Self::Ready(v) => ("ready", Some(v), None, None),
            Self::Error(error) => ("error", None, None, Some(error)),
        };
        Ok(json!({
            "version": version, "configured": configured(),
            "check": prefs.check, "install": prefs.install,
            "phase": phase, "updateVersion": offered, "progress": progress,
            "error": error, "lastChecked": store.setting(LAST_CHECK)?.as_i64(),
        }))
    }
}

#[derive(Default)]
pub struct Updater {
    // All entry points share one operation, including native prompts. Status
    // remains readable during network requests and installations.
    operation: tokio::sync::Mutex<()>,
    phase: Mutex<Phase>,
}

impl Updater {
    fn publish(&self, app: &AppHandle, phase: Phase) {
        *self.phase.lock().unwrap() = phase;
        let _ = app.emit("updates-changed", ());
    }
}

#[tauri::command]
pub async fn update_status(app: AppHandle) -> Result<Value, String> {
    let board = app.state::<Arc<Engine>>();
    let board = board.lock();
    let state = app.state::<Updater>();
    let phase = state.phase.lock().unwrap();
    phase
        .snapshot(&app.package_info().version.to_string(), &board.store)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<(), String> {
    if !configured() {
        return external_link(RELEASES.into()).await;
    }
    run(&app, Request::Check).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    run(&app, Request::Install(&version))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restart_after_update(app: AppHandle) -> Result<(), String> {
    run(&app, Request::Restart).await.map_err(|e| e.to_string())
}

pub fn manual(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if !configured() {
            if let Err(message) = external_link(RELEASES.into()).await {
                alert(&message);
            }
        } else if let Err(error) = run(&app, Request::Tray).await {
            alert(&format!("Could not update JAB. {error}"));
        }
    });
}

pub fn schedule(app: &AppHandle) {
    if !configured() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        loop {
            if let Err(error) = run(&app, Request::Background).await {
                eprintln!("Background update failed: {error}");
            }
            tokio::time::sleep(Duration::from_secs(24 * 60 * 60)).await;
        }
    });
}

async fn confirm(message: &str, action: &str) -> bool {
    let choice = AsyncMessageDialog::new()
        .set_title("JAB")
        .set_description(message)
        .set_buttons(MessageButtons::OkCancelCustom(
            action.into(),
            "Later".into(),
        ))
        .show()
        .await;
    choice == MessageDialogResult::Custom(action.into()) || choice == MessageDialogResult::Ok
}

async fn check(app: &AppHandle) -> Result<Option<Update>> {
    let url = url::Url::parse(FEED.context("Missing update feed")?)?;
    ensure!(url.scheme() == "https", "Updates require HTTPS.");
    let updater = app
        .updater_builder()
        .endpoints(vec![url])?
        .pubkey(KEY.context("Missing public key")?.trim())
        .timeout(Duration::from_secs(30))
        .version_comparator(|current, release| {
            release.version.pre.is_empty() && release.version > current
        })
        .build()?;
    let update = updater.check().await?;
    if let Some(update) = &update {
        ensure!(
            update.download_url.scheme() == "https",
            "Downloads require HTTPS."
        );
    }
    Ok(update)
}

async fn install(app: &AppHandle, mut update: Update, automatic: bool) -> Result<Phase> {
    let state = app.state::<Updater>();
    let downloading =
        |percent| state.publish(app, Phase::Downloading(update.version.clone(), percent));
    downloading(None);
    update.timeout = Some(Duration::from_secs(300));
    let mut downloaded = 0u64;
    let mut reported = 0;
    let bytes = update
        .download(
            |size, total| {
                downloaded += size as u64;
                if let Some(total) = total.filter(|n| *n > 0) {
                    let percent = (downloaded.saturating_mul(100) / total).min(100) as u8;
                    if percent > reported {
                        downloading(Some(percent));
                        reported = percent;
                    }
                }
            },
            || {},
        )
        .await?;
    if automatic && !preferences(app)?.install {
        return Ok(Phase::Available(Box::new(update)));
    }
    state.publish(app, Phase::Installing(update.version.clone()));
    update.install(bytes)?;
    Ok(Phase::Ready(update.version))
}

async fn offer(app: &AppHandle, request: Request<'_>) -> Result<Phase> {
    let update = check(app).await?;
    let engine = app.state::<Arc<Engine>>();
    if let Err(error) = engine.lock().store.save_setting(LAST_CHECK, &json!(now())) {
        eprintln!("Could not save update check time: {error}");
    }
    let Some(update) = update else {
        if request == Request::Tray {
            alert("JAB is up to date.");
        }
        return Ok(Phase::Current);
    };
    if request == Request::Check {
        return Ok(Phase::Available(Box::new(update)));
    }
    let action = preferences(app)?.action(request == Request::Background);
    match action {
        Action::Skip => return Ok(Phase::Idle),
        Action::Ask => {
            let question = format!(
                "JAB {} is available. Download and install it?",
                update.version
            );
            if !confirm(&question, "Install").await {
                return Ok(Phase::Available(Box::new(update)));
            }
        }
        Action::Install => {}
    }
    let result = install(app, update, action == Action::Install).await;
    if let (Request::Background, Err(error)) = (request, &result) {
        alert(&format!("Could not install the JAB update. {error}"));
    }
    result
}

async fn prompt_restart(app: &AppHandle) {
    if confirm(
        "Update installed. Restart JAB to finish updating.",
        "Restart JAB",
    )
    .await
    {
        app.request_restart();
    }
}

async fn run(app: &AppHandle, request: Request<'_>) -> Result<()> {
    let state = app.state::<Updater>();
    let Ok(_guard) = state.operation.try_lock() else {
        ensure!(
            request == Request::Background,
            "An update check or installation is already in progress."
        );
        return Ok(());
    };
    let operation = state.phase.lock().unwrap().operation(request)?;
    let result = match operation {
        Operation::Skip => return Ok(()),
        Operation::Restart => {
            app.request_restart();
            return Ok(());
        }
        Operation::PromptRestart => {
            prompt_restart(app).await;
            return Ok(());
        }
        Operation::Install(update) => install(app, *update, false).await,
        Operation::Check => {
            if request == Request::Background && !preferences(app)?.check {
                return Ok(());
            }
            state.publish(app, Phase::Checking);
            offer(app, request).await
        }
    };
    match result {
        Ok(phase) => {
            if matches!(phase, Phase::Ready(_)) && !matches!(request, Request::Install(_)) {
                prompt_restart(app).await;
            }
            state.publish(app, phase);
            Ok(())
        }
        Err(error) => {
            state.publish(app, Phase::Error(error.to_string()));
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restart_requires_installation_and_an_installed_bundle_is_never_replaced() -> Result<()> {
        for phase in [Phase::Idle, Phase::Current, Phase::Error("Offline".into())] {
            assert!(phase.operation(Request::Restart).is_err());
            assert!(phase.operation(Request::Install("2.0.0")).is_err());
            assert!(matches!(phase.operation(Request::Check)?, Operation::Check));
        }
        let ready = Phase::Ready("2.0.0".into());
        assert!(matches!(
            ready.operation(Request::Restart)?,
            Operation::Restart
        ));
        assert!(matches!(
            ready.operation(Request::Tray)?,
            Operation::PromptRestart
        ));
        for request in [
            Request::Check,
            Request::Background,
            Request::Install("2.0.0"),
        ] {
            assert!(matches!(ready.operation(request)?, Operation::Skip));
        }
        Ok(())
    }

    #[test]
    fn settings_expose_shared_preferences_and_persist_the_last_successful_check() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let timestamp = now();
        {
            let store = Store::open(dir.path(), None)?;
            let initial = Phase::Idle.snapshot("1.0.0", &store)?;
            assert!(initial["lastChecked"].is_null());
            assert_eq!(initial["check"], true);
            assert_eq!(initial["install"], false);
            store.save_setting(LAST_CHECK, &json!(timestamp))?;
            Preferences {
                check: false,
                install: true,
            }
            .save(&store)?;
        }
        let store = Store::open(dir.path(), None)?;
        let download = Phase::Downloading("2.0.0".into(), Some(45)).snapshot("1.0.0", &store)?;
        assert_eq!(download["version"], "1.0.0");
        assert_eq!(download["check"], false);
        assert_eq!(download["install"], false);
        assert_eq!(download["phase"], "downloading");
        assert_eq!(download["updateVersion"], "2.0.0");
        assert_eq!(download["progress"], 45);
        let failed = Phase::Error("Offline".into()).snapshot("1.0.0", &store)?;
        assert_eq!(failed["lastChecked"], timestamp);
        assert_eq!(failed["error"], "Offline");
        assert!(failed["updateVersion"].is_null());
        assert!(failed["progress"].is_null());
        Ok(())
    }

    #[test]
    fn manual_checks_always_prompt_and_background_checks_respect_both_switches() {
        for (check, install, expected) in [
            (false, false, Action::Skip),
            (false, true, Action::Skip),
            (true, false, Action::Ask),
            (true, true, Action::Install),
        ] {
            let prefs = Preferences { check, install };
            assert_eq!(prefs.action(false), Action::Ask);
            assert_eq!(prefs.action(true), expected);
        }
    }

    #[test]
    fn automatic_install_requires_opt_in_and_resets_when_checks_stop() -> Result<()> {
        let dir = tempfile::tempdir()?;
        {
            let store = Store::open(dir.path(), None)?;
            assert_eq!(
                Preferences::load(&store)?,
                Preferences {
                    check: true,
                    install: false
                }
            );
            Preferences {
                check: true,
                install: true,
            }
            .save(&store)?;
        }
        let store = Store::open(dir.path(), None)?;
        assert!(Preferences::load(&store)?.install);
        Preferences {
            check: false,
            install: true,
        }
        .save(&store)?;
        assert_eq!(
            Preferences::load(&store)?,
            Preferences {
                check: false,
                install: false
            }
        );
        assert_eq!(store.setting("updates")?["install"], false);
        Ok(())
    }
}
