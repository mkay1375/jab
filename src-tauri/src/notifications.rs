use crate::{engine::Engine, storage::Store};
#[cfg(target_os = "macos")]
use anyhow::Context;
use anyhow::{ensure, Result};
#[cfg(target_os = "macos")]
use block2::RcBlock;
#[cfg(target_os = "macos")]
use objc2::runtime::Bool;
#[cfg(target_os = "macos")]
use objc2_foundation::{NSError, NSString};
#[cfg(target_os = "macos")]
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
    UNUserNotificationCenter,
};
use serde_json::Value;
#[cfg(target_os = "macos")]
use std::{
    sync::{mpsc, Arc},
    time::Duration,
};

#[cfg(not(target_os = "macos"))]
use std::sync::Arc;

pub fn available() -> bool {
    #[cfg(windows)]
    {
        notifier()
            .and_then(|n| n.Setting())
            .is_ok_and(|s| s == windows::UI::Notifications::NotificationSetting::Enabled)
    }
    #[cfg(target_os = "linux")]
    {
        crate::platform::executable("notify-send").is_some()
            && std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
    }
    #[cfg(target_os = "macos")]
    {
        true
    }
}

#[cfg(not(target_os = "macos"))]
fn authorize() -> Result<()> {
    ensure!(
        available(),
        "Desktop notifications unavailable. Check the notification service and permissions."
    );
    Ok(())
}

#[cfg(windows)]
fn notifier() -> windows::core::Result<windows::UI::Notifications::ToastNotifier> {
    windows::UI::Notifications::ToastNotificationManager::CreateToastNotifierWithId(
        &"com.mkay1375.jab".into(),
    )
}

#[cfg(windows)]
pub fn send() {
    use windows::{Data::Xml::Dom::XmlDocument, UI::Notifications::ToastNotification};
    let show = || -> windows::core::Result<()> {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&r#"<toast><visual><binding template="ToastGeneric"><text>JAB</text><text>Task activity changed.</text></binding></visual></toast>"#.into())?;
        notifier()?.Show(&ToastNotification::CreateToastNotification(&xml)?)
    };
    if show().is_err() {
        eprintln!("Windows could not deliver the task notification.");
    }
}

#[cfg(target_os = "linux")]
pub fn send() {
    use wait_timeout::ChildExt;
    let Some(exe) = crate::platform::executable("notify-send") else {
        return;
    };
    if let Ok(mut child) = std::process::Command::new(exe)
        .args(["JAB", "Task activity changed."])
        .spawn()
    {
        std::thread::spawn(move || {
            if !matches!(
                child.wait_timeout(std::time::Duration::from_secs(5)),
                Ok(Some(_))
            ) {
                let _ = child.kill();
                let _ = child.wait();
            }
        });
    }
}

const KEY: &str = "notifications";

pub fn enabled(store: &Store) -> bool {
    matches!(store.setting(KEY), Ok(Value::Bool(true)))
}

#[cfg(target_os = "macos")]
fn authorize() -> Result<()> {
    let (tx, rx) = mpsc::channel();
    let callback = RcBlock::new(move |allowed: Bool, error: *mut NSError| {
        let _ = tx.send(allowed.as_bool() && error.is_null());
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert,
            &callback,
        );
    let allowed = rx
        .recv_timeout(Duration::from_secs(120))
        .context("No response from macOS. Try saving again.")?;
    ensure!(
        allowed,
        "Allow JAB in System Settings → Notifications, then save again."
    );
    Ok(())
}

#[tauri::command]
pub async fn notifications(
    state: tauri::State<'_, Arc<Engine>>,
    value: Option<bool>,
) -> Result<bool, String> {
    let engine = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<bool> {
        if let Some(value) = value {
            // Never request permission on launch or while holding the board lock.
            if value {
                authorize()?;
            }
            engine.lock().store.save_setting(KEY, &Value::Bool(value))?;
            Ok(value)
        } else {
            Ok(engine.lock().store.setting(KEY)? == true)
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
pub fn send() {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str("JAB"));
    content.setBody(&NSString::from_str("Task activity changed."));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&uuid::Uuid::new_v4().to_string()),
        &content,
        None,
    );
    let callback = RcBlock::new(|error: *mut NSError| {
        if !error.is_null() {
            eprintln!("macOS could not deliver the task notification.");
        }
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, Some(&callback));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::Board;
    use serde_json::json;
    #[test]
    fn opt_in_persists_and_only_active_to_idle_triggers() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let open = || Store::open(dir.path(), None);
        {
            let store = open()?;
            assert!(!enabled(&store));
            store.save_setting(KEY, &json!(true))?;
        }
        let board = Board::new(open()?)?;
        assert!(enabled(&board.store));
        let merge = |status: &str| {
            board
                .merge(
                    &json!({"id":"demo"}),
                    vec![json!({
                        "instanceId":"demo","threadId":"thread","title":"Private title",
                        "codexStatus":status,"updatedAt":1
                    })],
                    &Default::default(),
                )
                .map(|result| result.notify)
        };
        assert!(!merge("Codex running")?);
        assert!(merge("Idle")?);
        assert!(!merge("Idle")?);
        board.store.save_setting(KEY, &json!(false))?;
        drop(board);
        assert!(!enabled(&open()?));
        Ok(())
    }
}
