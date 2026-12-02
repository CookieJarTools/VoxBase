//! What belongs to VoxBase as an app rather than to one module: the tray icon, whether closing the window
//! leaves it running there, whether it starts when the user signs in, and updating itself.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// Closing the window hides it and leaves VoxBase running in the tray.
    pub keep_in_tray: bool,
    /// Look for a newer VoxBase each time it starts.
    pub check_for_updates: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self { keep_in_tray: false, check_for_updates: true }
    }
}

/// What the settings screen shows: the stored preferences, what the system is asked rather than stored here,
/// and facts about this copy of VoxBase.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AllPrefs {
    keep_in_tray: bool,
    check_for_updates: bool,
    start_at_sign_in: bool,
    version: String,
    /// Why this copy can't update itself, when it can't.
    cannot_update: Option<&'static str>,
}

/// What the settings screen may change.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewPrefs {
    keep_in_tray: bool,
    check_for_updates: bool,
    start_at_sign_in: bool,
}

/// An update that has been found and can be installed.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

#[derive(Clone, Serialize)]
struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
}

pub struct State {
    file: PathBuf,
    prefs: Mutex<Prefs>,
    startup_link: Mutex<Option<String>>,
    /// The update the last check found, kept for installing.
    update: Mutex<Option<Update>>,
}

impl State {
    pub fn new(home: PathBuf, startup_link: Option<String>) -> Self {
        let file = home.join("app.json");
        // A missing or damaged file means the defaults.
        let prefs = std::fs::read_to_string(&file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        Self { file, prefs: Mutex::new(prefs), startup_link: Mutex::new(startup_link), update: Mutex::new(None) }
    }

    pub fn prefs(&self) -> Prefs {
        *self.prefs.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Only an installed copy that VoxBase itself can replace updates itself: the Windows install, or the AppImage
/// on Linux. A build from source or a `.deb` is updated the way it was installed.
fn cannot_update() -> Option<&'static str> {
    if cfg!(debug_assertions) {
        Some("This is a development build, so it is updated by rebuilding it.")
    } else if cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none() {
        Some("This copy wasn't installed as an AppImage, so it is updated the way it was installed.")
    } else {
        None
    }
}

#[tauri::command]
pub fn app_prefs(app: AppHandle, state: tauri::State<'_, State>) -> AllPrefs {
    let prefs = state.prefs();
    AllPrefs {
        keep_in_tray: prefs.keep_in_tray,
        check_for_updates: prefs.check_for_updates,
        start_at_sign_in: app.autolaunch().is_enabled().unwrap_or(false),
        version: app.package_info().version.to_string(),
        cannot_update: cannot_update(),
    }
}

#[tauri::command]
pub fn app_set_prefs(app: AppHandle, state: tauri::State<'_, State>, prefs: NewPrefs) -> Result<AllPrefs, String> {
    let stored = Prefs { keep_in_tray: prefs.keep_in_tray, check_for_updates: prefs.check_for_updates };
    let text = serde_json::to_string_pretty(&stored).map_err(|error| error.to_string())?;
    std::fs::write(&state.file, text).map_err(|error| format!("VoxBase couldn't save its settings: {error}"))?;
    *state.prefs.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = stored;

    let launcher = app.autolaunch();
    if prefs.start_at_sign_in != launcher.is_enabled().unwrap_or(false) {
        // The entry records where this copy is. A development build sits in the project's build folder,
        // which may not be there at sign-in and goes stale on the next build.
        if prefs.start_at_sign_in && cfg!(debug_assertions) {
            return Err("This is a development build, so it can't be set to start when you sign in. Turn this on in the installed VoxBase instead.".into());
        }
        let changed = if prefs.start_at_sign_in { launcher.enable() } else { launcher.disable() };
        changed.map_err(|error| format!("VoxBase couldn't change whether it starts when you sign in: {error}"))?;
    }
    Ok(app_prefs(app, state))
}

/// Looks for a newer VoxBase among its GitHub releases. Each release carries a signed description of itself;
/// the signature is checked against the key built into this copy before anything is installed.
#[tauri::command]
pub async fn app_update_check(app: AppHandle, state: tauri::State<'_, State>) -> Result<Option<UpdateInfo>, String> {
    if let Some(reason) = cannot_update() {
        return Err(reason.to_owned());
    }
    let updater = app.updater().map_err(|error| format!("VoxBase couldn't look for updates: {error}"))?;
    let found = updater.check().await.map_err(|error| format!("VoxBase couldn't look for updates: {error}"))?;
    let info = found.as_ref().map(|update| UpdateInfo { version: update.version.clone(), notes: update.body.clone() });
    *state.update.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = found;
    Ok(info)
}

/// Downloads and installs the update the last check found, reporting progress as `app-update-progress`, then
/// restarts into it.
#[tauri::command]
pub async fn app_update_install(app: AppHandle, state: tauri::State<'_, State>) -> Result<(), String> {
    let update = state.update.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
    let update = update.ok_or("Check for an update first.")?;
    let mut downloaded = 0;
    let progress = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                _ = progress.emit("app-update-progress", UpdateProgress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|error| format!("The update couldn't be installed, and VoxBase is unchanged: {error}"))?;
    app.restart()
}

/// The link VoxBase was started with, handed over once the window is ready for it.
#[tauri::command]
pub fn app_startup_link(state: tauri::State<'_, State>) -> Option<String> {
    state.startup_link.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take()
}

pub fn add_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open VoxBase", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit VoxBase", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main").tooltip("VoxBase").menu(&menu).show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, event| match event.id().as_ref() {
        "open" => crate::show_window(app),
        "quit" => app.exit(0),
        _ => {}
    })
    .on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
            crate::show_window(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}
