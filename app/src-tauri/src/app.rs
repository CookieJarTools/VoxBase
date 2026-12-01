//! What belongs to VoxBase as an app rather than to one module: the tray icon, whether closing the window
//! leaves it running there, and whether it starts when the user signs in.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// Closing the window hides it and leaves VoxBase running in the tray.
    pub keep_in_tray: bool,
}

/// The same, with what the system is asked rather than stored here.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AllPrefs {
    keep_in_tray: bool,
    start_at_sign_in: bool,
}

pub struct State {
    file: PathBuf,
    prefs: Mutex<Prefs>,
    startup_link: Mutex<Option<String>>,
}

impl State {
    pub fn new(home: PathBuf, startup_link: Option<String>) -> Self {
        let file = home.join("app.json");
        // A missing or damaged file means the defaults.
        let prefs = std::fs::read_to_string(&file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        Self { file, prefs: Mutex::new(prefs), startup_link: Mutex::new(startup_link) }
    }

    pub fn prefs(&self) -> Prefs {
        *self.prefs.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[tauri::command]
pub fn app_prefs(app: AppHandle, state: tauri::State<'_, State>) -> AllPrefs {
    AllPrefs { keep_in_tray: state.prefs().keep_in_tray, start_at_sign_in: app.autolaunch().is_enabled().unwrap_or(false) }
}

#[tauri::command]
pub fn app_set_prefs(app: AppHandle, state: tauri::State<'_, State>, prefs: AllPrefs) -> Result<AllPrefs, String> {
    let stored = Prefs { keep_in_tray: prefs.keep_in_tray };
    let text = serde_json::to_string_pretty(&stored).map_err(|error| error.to_string())?;
    std::fs::write(&state.file, text).map_err(|error| format!("VoxBase couldn't save its settings: {error}"))?;
    *state.prefs.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = stored;

    let launcher = app.autolaunch();
    if prefs.start_at_sign_in != launcher.is_enabled().unwrap_or(false) {
        let changed = if prefs.start_at_sign_in { launcher.enable() } else { launcher.disable() };
        changed.map_err(|error| format!("VoxBase couldn't change whether it starts when you sign in: {error}"))?;
    }
    Ok(app_prefs(app, state))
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
