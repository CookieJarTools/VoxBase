//! The VoxBase window. One command, `call`, carries every request to [`backend::Backend`], which hands it to
//! the module it names.

mod app;
mod backend;
#[cfg(debug_assertions)]
mod bridge;
mod clipboard;
mod editor;
mod git;
mod issues;
mod launcher;
mod links;
mod mail;
mod notes;

use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use tauri::{Emitter, Manager};

use backend::Backend;

/// What the window gets when a command fails: one message a person can read.
#[derive(Serialize)]
struct Failure {
    message: String,
}

#[tauri::command]
async fn call(backend: tauri::State<'_, Arc<Backend>>, command: String, args: Option<Value>) -> Result<Value, Failure> {
    let backend = backend.inner().clone();
    // Commands may read files, run git or wait on the network, so none of them runs on the window's thread.
    let outcome =
        tauri::async_runtime::spawn_blocking(move || backend.dispatch(&command, args.unwrap_or(Value::Null))).await;
    match outcome {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(Failure { message: format!("{error:#}") }),
        Err(error) => Err(Failure { message: format!("the command stopped unexpectedly: {error}") }),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Mail previews run the system's PDF tools, which mustn't load the libraries bundled in an AppImage.
    voxbase_mail::preview::set_tool_env(editor::system::child_env());
    let backend = match Backend::new() {
        Ok(backend) => Arc::new(backend),
        Err(error) => {
            eprintln!("VoxBase couldn't start: {error:#}");
            std::process::exit(1);
        }
    };

    #[cfg(debug_assertions)]
    {
        // `voxbase --bridge` serves the back end alone, with no window.
        if std::env::args().any(|arg| arg == "--bridge") {
            return bridge::serve(backend);
        }
        if bridge::enabled() {
            let backend = backend.clone();
            std::thread::spawn(move || bridge::serve(backend));
        }
    }

    let events = backend.clone();
    let forwarded = backend.clone();
    let home = backend.ctx.home.clone();
    // A link VoxBase was started with, such as a `mailto:` address clicked in a browser.
    let startup_link = std::env::args().skip(1).find(|arg| is_link(arg));
    tauri::Builder::default()
        // Launching again brings the open window forward instead of opening a second one, and hands it
        // whatever the second launch was asked to open.
        .plugin(tauri_plugin_single_instance::init(move |app, argv, cwd| {
            show_window(app);
            if let Some(link) = argv.iter().skip(1).find(|arg| is_link(arg)) {
                forwarded.ctx.emit("app-open-link", link);
                return;
            }
            let wanted = editor::open_args(argv, &cwd);
            if wanted.folder.is_some() || !wanted.files.is_empty() {
                forwarded.ctx.emit("editor-open-args", wanted);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(backend)
        .manage(app::State::new(home, startup_link))
        .invoke_handler(tauri::generate_handler![call, app::app_prefs, app::app_set_prefs, app::app_startup_link, app::app_update_check, app::app_update_install, clipboard::clipboard_picture])
        .on_window_event(|window, event| {
            // With "keep running in the tray" on, closing the window only hides it, so mail keeps arriving.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && window.state::<app::State>().prefs().keep_in_tray
            {
                api.prevent_close();
                _ = window.hide();
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            // Windows shows its own prompt over this window when the locked notes are opened.
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main")
                && let Ok(handle) = window.hwnd()
            {
                events.ctx.set_window(handle.0 as isize);
            }
            events.ctx.add_sink(move |event, payload| _ = handle.emit(event, payload));
            app::add_tray(app.handle())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the VoxBase window failed to start");
}

fn is_link(arg: &str) -> bool {
    arg.to_ascii_lowercase().starts_with("mailto:")
}

/// Brings the window back, whether it was minimised, behind something, or hidden in the tray.
pub(crate) fn show_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        _ = window.show();
        _ = window.unminimize();
        _ = window.set_focus();
    }
}
