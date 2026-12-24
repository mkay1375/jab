use crate::{alert, engine::Engine, external_link, storage::Store};
use anyhow::{ensure, Context, Result};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    AppHandle, Manager, Wry,
};
use tauri_plugin_updater::UpdaterExt;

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
        let next = Preferences {
            check: self.check.is_checked()?,
            install: self.install.is_checked()?,
        };
        let result = next.save(&app.state::<Arc<Engine>>().lock().store);
        let saved = preferences(app)?;
        self.check.set_checked(saved.check)?;
        self.install.set_checked(saved.install)?;
        self.install.set_enabled(saved.check)?;
        result
    }
}

pub fn manual(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if !configured() {
            if let Err(message) = external_link(RELEASES.into()).await {
                alert(&message);
            }
        } else if let Err(error) = run(&app, false).await {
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
            if let Err(error) = run(&app, true).await {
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

async fn install(
    app: &AppHandle,
    mut update: tauri_plugin_updater::Update,
    action: Action,
) -> Result<bool> {
    update.timeout = Some(Duration::from_secs(300));
    let bytes = update.download(|_, _| {}, || {}).await?;
    if action == Action::Install && !preferences(app)?.install {
        return Ok(false);
    }
    update.install(bytes)?;
    Ok(true)
}

async fn run(app: &AppHandle, background: bool) -> Result<()> {
    // Serialize the entire flow, including dialogs. Never replace the bundle again
    // while the running process still reports the old version.
    static INSTALLED: tokio::sync::Mutex<bool> = tokio::sync::Mutex::const_new(false);
    let Ok(mut installed) = INSTALLED.try_lock() else {
        if !background {
            alert("An update check or installation is already in progress.");
        }
        return Ok(());
    };
    if !*installed {
        if background && !preferences(app)?.check {
            return Ok(());
        }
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
        let Some(update) = updater.check().await? else {
            if !background {
                alert("JAB is up to date.");
            }
            return Ok(());
        };
        ensure!(
            update.download_url.scheme() == "https",
            "Downloads require HTTPS."
        );
        let action = preferences(app)?.action(background);
        match action {
            Action::Skip => return Ok(()),
            Action::Ask => {
                let question = format!(
                    "JAB {} is available. Download and install it?",
                    update.version
                );
                if !confirm(&question, "Install").await {
                    return Ok(());
                }
            }
            Action::Install => {}
        }
        match install(app, update, action).await {
            Ok(true) => *installed = true,
            Ok(false) => return Ok(()),
            Err(error) => {
                alert(&format!("Could not install the JAB update. {error}"));
                return Ok(());
            }
        }
    } else if background {
        return Ok(());
    }
    if confirm(
        "Update installed. Restart JAB to finish updating.",
        "Restart JAB",
    )
    .await
    {
        app.request_restart();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
