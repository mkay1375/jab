#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
#![recursion_limit = "256"]
mod board;
mod briefing;
mod columns;
mod discovery;
mod engine;
mod ipc;
mod lifecycle;
mod mcp;
mod notifications;
mod platform;
mod storage;
mod tags;
mod wsl;

use anyhow::{ensure, Context, Result};
use board::{Board, Input};
use engine::Engine;
use serde::Serialize;
use std::{path::PathBuf, process::Command, sync::Arc};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize)]
struct Failure {
    status: u16,
    message: String,
}
fn failure(error: impl ToString) -> Failure {
    let message = error.to_string();
    let status = if message.starts_with("Conflict:") {
        409
    } else if message.contains("not found") {
        404
    } else if message.contains("GitHub") || message.contains("Codex ") {
        502
    } else {
        400
    };
    Failure { status, message }
}
macro_rules! commands {
    ($($name:ident($body:ty) -> $reply:ty),* $(,)?) => {
        $(
            #[tauri::command]
            async fn $name(
                state: tauri::State<'_, Arc<Engine>>,
                input: Input,
            ) -> Result<$reply, Failure> {
                let engine = state.inner().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let action = stringify!($name);
                    ipc::decode::<$body>(&input, action).map_err(failure)?;
                    let result = engine.execute(action, input).map_err(failure)?;
                    serde_json::from_value(result).map_err(|error|Failure{
                        status:500, message:format!("Invalid {action} response: {error}")
                    })
                }).await.map_err(failure)?
            }
        )*
        fn builder() -> tauri::Builder<tauri::Wry> {
            tauri::Builder::default().invoke_handler(tauri::generate_handler![$($name,)*external_link, capabilities, wsl_distros, notifications::notifications])
        }
    }
}

commands!(
    board(()) -> board::Snapshot,
    todo(engine::TodoChange) -> board::Snapshot,
    todo_detail(ipc::TodoId) -> ipc::TodoPrompt,
    mcp_settings(mcp::Settings) -> board::Snapshot,
    briefing_settings(briefing::Settings) -> board::Snapshot,
    briefing_history(briefing::Scope) -> ipc::Fields,
    briefing_models(briefing::ModelRequest) -> ipc::Fields,
    briefing_groups(briefing::GroupEdit) -> ipc::Fields,
    briefing_generate(briefing::Generation) -> ipc::Fields,
    preferences(()) -> ipc::Preferences,
    save_preferences(ipc::PreferencePatch) -> ipc::Preferences,
    columns(columns::Change) -> board::Snapshot,
    column_layout(ipc::Columns) -> ipc::Layout,
    settings(ipc::Configure) -> board::Snapshot,
    instances(Vec<ipc::Fields>) -> ipc::Instances,
    open_codex(ipc::Url) -> ipc::Requested,
    project_terminal(ipc::ProjectPath) -> ipc::Requested,
    browse_folder(ipc::TodoId) -> Option<String>,
    projects(()) -> Vec<ipc::Project>,
    history_more(Option<ipc::Fields>) -> board::Snapshot,
    refresh(Option<ipc::Fields>) -> ipc::Refreshing,
    open_terminal(Option<ipc::Fields>) -> ipc::Requested,
    tag(tags::Change) -> board::Snapshot,
    note(ipc::Note) -> board::Snapshot,
    rename(ipc::Title) -> board::Snapshot,
    auto_resolve(ipc::Override) -> board::Snapshot,
    cancel_auto_resolve(ipc::Countdown) -> board::Snapshot,
    later(ipc::Hold) -> board::Snapshot,
    done(ipc::Completion) -> board::Snapshot,
    pull(ipc::Pull) -> board::Snapshot,
    conversation(()) -> ipc::Transcript,
);

#[tauri::command]
async fn wsl_distros() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(wsl::distros)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

struct TrayAvailable(bool);

#[tauri::command]
fn capabilities(app: AppHandle) -> serde_json::Value {
    let mut state = platform::capabilities();
    state["tray"] = serde_json::json!(app.try_state::<TrayAvailable>().is_some_and(|t| t.0));
    state["login"] = serde_json::json!(app.autolaunch().is_enabled().is_ok());
    state
}

#[tauri::command]
async fn external_link(url: String) -> Result<(), String> {
    let link = url::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(link.scheme(), "https" | "http")
        || link.host_str().is_none()
        || !link.username().is_empty()
        || link.password().is_some()
    {
        return Err("Invalid external link".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let command = PathBuf::from("/usr/bin/open");
        #[cfg(target_os = "linux")]
        let command = platform::executable("xdg-open").ok_or("Install xdg-utils to open links.")?;
        #[cfg(windows)]
        let command =
            platform::executable("rundll32").ok_or("Windows link handler unavailable.")?;
        let mut open = Command::new(command);
        #[cfg(windows)]
        open.arg("url.dll,FileProtocolHandler");
        open.arg(link.as_str()).status().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?
    .success()
    .then_some(())
    .ok_or_else(|| "Could not open this link".into())
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
#[cfg(not(target_os = "macos"))]
fn alert(message: &str) {
    eprintln!("{message}");
    #[cfg(target_os = "linux")]
    if let Some(dialog) = platform::executable("zenity") {
        let _ = Command::new(dialog)
            .args(["--error", "--no-markup", "--title=JAB", "--text", message])
            .status();
    }
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(hwnd: isize, text: *const u16, title: *const u16, flags: u32) -> i32;
        }
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
        // Both NUL-terminated buffers live until the synchronous call returns.
        unsafe {
            MessageBoxW(0, wide(message).as_ptr(), wide("JAB").as_ptr(), 0x10);
        }
    }
}
#[cfg(target_os = "macos")]
fn alert(message: &str) {
    let _ = Command::new("/usr/bin/osascript")
        .args([
            "-e",
            "on run argv\ndisplay alert \"JAB\" message (item 1 of argv)\nend run",
            "--",
            message,
        ])
        .status();
}
fn board_dir(app: Option<&AppHandle>) -> Result<PathBuf> {
    let dir = match (std::env::var_os("JAB_DATA_DIR"), app) {
        (Some(path), _) => PathBuf::from(path),
        (None, Some(handle)) => handle.path().app_local_data_dir()?,
        (None, None) => dirs::data_local_dir()
            .context("Missing data directory")?
            .join("com.mkay1375.jab"),
    };
    ensure!(dir.is_absolute(), "Use an absolute board data directory");
    #[cfg(windows)]
    ensure!(
        matches!(dir.components().next(),Some(std::path::Component::Prefix(prefix)) if matches!(prefix.kind(),std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))),
        "Use a local drive for board storage."
    );
    Ok(dir)
}
const KEY: Option<&str> = option_env!("JAB_UPDATER_KEY");
const FEED: Option<&str> = option_env!("JAB_UPDATER_URL");
async fn update(app: AppHandle) -> Result<()> {
    let url = url::Url::parse(FEED.context("Updates are disabled.")?)?;
    ensure!(url.scheme() == "https", "Updates require HTTPS.");
    let updater = app
        .updater_builder()
        .endpoints(vec![url])?
        .pubkey(KEY.context("Missing public key")?)
        .build()?;
    if let Some(update) = updater.check().await? {
        update.download_and_install(|_, _| {}, || {}).await?;
        alert("Update installed. Quit and reopen to finish.");
    } else {
        alert("JAB is up to date.")
    }
    Ok(())
}
fn setup(app: &mut tauri::App) -> Result<()> {
    let dir = board_dir(Some(app.handle()))?;
    let b = Board::new(storage::Store::open(&dir, None)?)?;
    let handle = app.handle().clone();
    let notifier = handle.clone();
    let engine = Engine::start(
        b,
        move |revision| {
            let _ = handle.emit("board-changed", revision);
        },
        move || {
            if notifier
                .try_state::<Arc<Engine>>()
                .is_some_and(|e| notifications::enabled(&e.lock().store))
            {
                notifications::send();
            }
        },
    );
    mcp::transport::start(dir, engine.clone());
    app.manage(engine);
    let tray = install_tray(app);
    if let Err(e) = &tray {
        eprintln!("Tray unavailable: {e}");
    }
    app.manage(TrayAvailable(tray.is_ok()));
    Ok(())
}
#[cfg(target_os = "macos")]
const TRAY_TEMPLATE: tauri::image::Image<'static> =
    tauri::include_image!("icons/tray-template.png");

#[cfg(all(test, target_os = "macos"))]
#[test]
fn tray_template_has_two_open_columns() {
    // macOS uses only the alpha channel when tinting template images.
    let width = TRAY_TEMPLATE.width() as usize;
    let middle = TRAY_TEMPLATE.height() as usize / 2;
    let alpha = |x: usize| TRAY_TEMPLATE.rgba()[(middle * width + x) * 4 + 3];
    assert_eq!(alpha(width / 4), 0);
    assert_eq!(alpha(width / 2), 255);
    assert_eq!(alpha(3 * width / 4), 0);
}

fn install_tray(app: &mut tauri::App) -> Result<()> {
    let open = MenuItem::with_id(app, "show", "Show JAB", true, None::<&str>)?;
    let login = CheckMenuItem::with_id(
        app,
        "login",
        "Open at Login",
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let configured =
        KEY.is_some_and(|s| !s.is_empty()) && FEED.is_some_and(|s| s.starts_with("https://"));
    let updates = MenuItem::with_id(
        app,
        "update",
        if configured {
            "Check and Install Signed Update"
        } else {
            "Updates Disabled"
        },
        configured,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit JAB", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &login, &updates, &quit])?;
    #[cfg(target_os = "macos")]
    let tray = TrayIconBuilder::new().icon_templated(TRAY_TEMPLATE);
    #[cfg(not(target_os = "macos"))]
    let tray =
        TrayIconBuilder::new().icon(app.default_window_icon().context("Missing icon")?.clone());
    tray.menu(&menu)
        .on_menu_event(move |app, event| {
            let result = (|| -> Result<()> {
                match event.id.as_ref() {
                    "show" => show(app),
                    "quit" => app.exit(0),
                    "login" => {
                        let manager = app.autolaunch();
                        if login.is_checked()? {
                            manager.enable()?
                        } else {
                            manager.disable()?
                        }
                    }
                    "update" if configured => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = update(app).await {
                                alert(&e.to_string())
                            }
                        });
                    }
                    _ => {}
                }
                Ok(())
            })();
            if let Err(e) = result {
                alert(&e.to_string())
            }
        })
        .build(app)?;
    Ok(())
}
fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("mcp")) {
        if board_dir(None).and_then(mcp::transport::stdio).is_err() {
            eprintln!("JAB MCP transport stopped.");
            std::process::exit(1);
        }
        return;
    }
    let result = builder()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation")
                .on_navigation(|_, url| {
                    (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                        || (cfg!(windows)
                            && url.scheme() == "http"
                            && url.host_str() == Some("tauri.localhost")
                            && url.port().is_none())
                })
                .build(),
        )
        .setup(|app| {
            if let Err(error) = setup(app) {
                eprintln!("Startup failed: {error:#}");
                if std::env::var_os("JAB_DATA_DIR").is_none() {
                    alert(&format!("{error:#}"))
                }
                app.handle().exit(1);
            }
            Ok(())
        })
        .on_window_event(|w, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // A Linux desktop can accept a tray registration with no visible indicator.
                if cfg!(target_os = "linux") || !w.try_state::<TrayAvailable>().is_some_and(|t| t.0)
                {
                    w.app_handle().exit(0);
                    return;
                }
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .build(tauri::generate_context!());
    match result {
        Ok(app) => app.run(|_app, _event| {
            #[cfg(target_os = "macos")]
            match _event {
                tauri::RunEvent::Reopen { .. } => show(_app),
                tauri::RunEvent::Exit => platform::handoff::shutdown(),
                _ => {}
            }
        }),
        Err(error) => {
            eprintln!("{error:?}");
            if std::env::var_os("JAB_DATA_DIR").is_none() {
                alert(&error.to_string())
            }
            std::process::exit(1)
        }
    }
}
