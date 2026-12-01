//! What the Code module shares with the standalone Whisk editor: the `~/.whisk` folder (plugins, debug
//! adapters, temporary files, logs) and `~/.whisk/settings.json`, which holds the preferences Whisk keeps in
//! its window's local storage, under the same keys and as the same JSON.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde_json::{Map, Value};

/// `~/.whisk`. The home folder rather than AppData, because Windows redirects AppData for apps launched from
/// packaged (MSIX) apps, which leaves Explorer unable to open it.
pub fn home() -> Result<PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .context("Can't tell where your home folder is")?;
    Ok(PathBuf::from(home).join(".whisk"))
}

/// A folder inside `~/.whisk`, made when it's first asked for.
pub fn folder(name: &str) -> Result<PathBuf> {
    let dir = home()?.join(name);
    std::fs::create_dir_all(&dir).with_context(|| format!("Can't create {}", dir.display()))?;
    Ok(dir)
}

pub fn settings_path() -> Result<PathBuf> {
    Ok(home()?.join("settings.json"))
}

/// The settings file as the window sees it.
#[derive(Serialize)]
pub struct Snapshot {
    /// When the file last changed, in milliseconds; `None` while there is no file.
    pub modified: Option<u64>,
    pub values: Map<String, Value>,
    /// The file is there but isn't the JSON object it should be. It is left as it is.
    pub broken: bool,
}

pub fn modified(path: &Path) -> Option<u64> {
    let time = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(time.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
}

pub fn read_settings(path: &Path) -> Snapshot {
    let stamp = modified(path);
    let parsed = std::fs::read_to_string(path).ok().map(|text| serde_json::from_str::<Map<String, Value>>(&text));
    match parsed {
        Some(Ok(values)) => Snapshot { modified: stamp, values, broken: false },
        Some(Err(_)) => Snapshot { modified: stamp, values: Map::new(), broken: true },
        None => Snapshot { modified: None, values: Map::new(), broken: false },
    }
}

/// Changes some keys of the settings file and leaves every other key as it was; a `null` removes its key.
/// The new file is written beside the old one and moved over it, so a reader never sees half a file.
pub fn write_settings(path: &Path, patch: Map<String, Value>) -> Result<Snapshot> {
    let current = read_settings(path);
    if current.broken {
        bail!("{} isn't valid JSON, so settings aren't being saved. Fix the file or delete it.", path.display());
    }
    let mut values = current.values;
    for (key, value) in patch {
        if value.is_null() {
            values.remove(&key);
        } else {
            values.insert(key, value);
        }
    }
    let dir = path.parent().context("The settings file has no folder")?;
    std::fs::create_dir_all(dir).with_context(|| format!("Can't create {}", dir.display()))?;
    let draft = dir.join(format!(".settings.{}.tmp", std::process::id()));
    let text = serde_json::to_string_pretty(&values)? + "\n";
    std::fs::write(&draft, text).with_context(|| format!("Can't write {}", draft.display()))?;
    if let Err(error) = std::fs::rename(&draft, path) {
        _ = std::fs::remove_file(&draft);
        return Err(error).with_context(|| format!("Can't save {}", path.display()));
    }
    Ok(Snapshot { modified: modified(path), values, broken: false })
}

/// The keys of Whisk's local storage that are preferences rather than the state of one project.
fn is_shared_key(key: &str) -> bool {
    matches!(key, "whisk.settings" | "whisk.recent" | "whisk.showHidden" | "whisk.newProjectLocation")
        || key.starts_with("whisk.setting.")
}

/// Where Whisk's window keeps its local storage. WebKitGTK (Linux) keeps one SQLite file per origin; WebView2
/// (Windows) keeps a LevelDB folder, which isn't read here.
pub fn whisk_local_storage() -> Option<PathBuf> {
    if cfg!(windows) {
        return None;
    }
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local").join("share")))?;
    let dir = data.join("com.cookiejar.whisk").join("localstorage");
    let usual = dir.join("tauri_localhost_0.localstorage");
    if usual.is_file() {
        return Some(usual);
    }
    let mut stores: Vec<PathBuf> = std::fs::read_dir(&dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "localstorage"))
        .collect();
    stores.sort();
    stores.into_iter().next()
}

/// Reads the shared keys out of a WebKit local storage file. The file is copied to `scratch` first and the
/// copy is what gets opened, so Whisk's own file is only ever read.
pub fn read_local_storage(store: &Path, scratch: &Path) -> Result<Map<String, Value>> {
    std::fs::create_dir_all(scratch)?;
    let copy = scratch.join("whisk.localstorage");
    let beside = |path: &Path, suffix: &str| PathBuf::from(format!("{}{suffix}", path.display()));
    std::fs::copy(store, &copy)?;
    for suffix in ["-wal", "-shm"] {
        _ = std::fs::remove_file(beside(&copy, suffix));
        if beside(store, suffix).is_file() {
            std::fs::copy(beside(store, suffix), beside(&copy, suffix))?;
        }
    }
    let outcome = (|| -> Result<Map<String, Value>> {
        let db = rusqlite::Connection::open(&copy)?;
        let mut query = db.prepare("SELECT key, value FROM ItemTable")?;
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)))?;
        let mut values = Map::new();
        for (key, bytes) in rows.flatten() {
            if !is_shared_key(&key) {
                continue;
            }
            // WebKit stores each value as UTF-16.
            let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
            let text = String::from_utf16_lossy(&units);
            values.insert(key, serde_json::from_str(&text).unwrap_or(Value::String(text)));
        }
        Ok(values)
    })();
    for suffix in ["", "-wal", "-shm"] {
        _ = std::fs::remove_file(beside(&copy, suffix));
    }
    outcome
}

/// The first time, when there is no settings file yet: starts it from what Whisk has in its own storage, so
/// the keymap and preferences are already set up. Anything going wrong leaves things as they are.
pub fn seed_settings(path: &Path, store: Option<PathBuf>, scratch: &Path) {
    if path.exists() {
        return;
    }
    let Some(store) = store else { return };
    match read_local_storage(&store, scratch) {
        Ok(values) if !values.is_empty() => _ = write_settings(path, values),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("voxbase-editor-{name}-{}", std::process::id()));
        _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn patch(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn keys_it_does_not_know_survive_a_write() {
        let dir = scratch("unknown-keys");
        let path = dir.join("settings.json");
        std::fs::write(&path, r#"{"whisk.settings":{"wordWrap":true},"someone.else":[1,2]}"#).unwrap();
        let saved = write_settings(&path, patch(json!({ "whisk.recent": ["/a"], "whisk.showHidden": null }))).unwrap();
        assert!(saved.modified.is_some());
        let read = read_settings(&path);
        assert_eq!(read.values["someone.else"], json!([1, 2]));
        assert_eq!(read.values["whisk.settings"], json!({ "wordWrap": true }));
        assert_eq!(read.values["whisk.recent"], json!(["/a"]));
        _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_null_removes_its_key() {
        let dir = scratch("remove-key");
        let path = dir.join("settings.json");
        write_settings(&path, patch(json!({ "a": 1, "b": 2 }))).unwrap();
        write_settings(&path, patch(json!({ "a": null }))).unwrap();
        assert_eq!(Value::Object(read_settings(&path).values), json!({ "b": 2 }));
        _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn writes_a_whole_file_and_leaves_no_draft_behind() {
        let dir = scratch("atomic");
        let path = dir.join("nested").join("settings.json");
        write_settings(&path, patch(json!({ "whisk.recent": ["/a", "/b"] }))).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!({ "whisk.recent": ["/a", "/b"] }));
        let names: Vec<String> = std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["settings.json"]);
        _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_that_does_not_parse_is_left_alone() {
        let dir = scratch("broken");
        let path = dir.join("settings.json");
        std::fs::write(&path, "{ not json").unwrap();
        assert!(read_settings(&path).broken);
        assert!(write_settings(&path, patch(json!({ "a": 1 }))).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
        _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_missing_file_reads_as_empty() {
        let dir = scratch("missing");
        let read = read_settings(&dir.join("settings.json"));
        assert!(read.modified.is_none() && read.values.is_empty() && !read.broken);
        _ = std::fs::remove_dir_all(dir);
    }

    /// A local storage file as WebKitGTK writes one: `ItemTable`, values in UTF-16.
    fn fixture_store(dir: &Path, items: &[(&str, &str)]) -> PathBuf {
        let path = dir.join("tauri_localhost_0.localstorage");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute(
            "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL)",
            [],
        )
        .unwrap();
        for (key, value) in items {
            let bytes: Vec<u8> = value.encode_utf16().flat_map(u16::to_le_bytes).collect();
            db.execute("INSERT INTO ItemTable (key, value) VALUES (?1, ?2)", rusqlite::params![key, bytes]).unwrap();
        }
        path
    }

    #[test]
    fn seeds_the_settings_from_whisks_storage_once() {
        let dir = scratch("seed");
        let store = fixture_store(
            &dir,
            &[
                ("whisk.settings", r#"{"keymapPreset":"rider","editorFontSize":14,"note":"é"}"#),
                ("whisk.recent", r#"["/home/me/Game"]"#),
                ("whisk.setting.claude.model", r#""opus""#),
                ("whisk.breakpoints./home/me/game", r#"{"a.cs":[]}"#),
                ("whisk.root", r#""/home/me/Game""#),
            ],
        );
        let before = std::fs::read(&store).unwrap();
        let path = dir.join("home").join("settings.json");
        seed_settings(&path, Some(store.clone()), &dir.join("scratch"));
        let seeded = read_settings(&path).values;
        assert_eq!(seeded["whisk.settings"], json!({ "keymapPreset": "rider", "editorFontSize": 14, "note": "é" }));
        assert_eq!(seeded["whisk.recent"], json!(["/home/me/Game"]));
        assert_eq!(seeded["whisk.setting.claude.model"], json!("opus"));
        assert_eq!(seeded.len(), 3, "per-project state stays behind");
        assert_eq!(std::fs::read(&store).unwrap(), before, "Whisk's storage is never written");
        assert!(std::fs::read_dir(dir.join("scratch")).unwrap().next().is_none(), "the copy is removed");

        // A settings file that is already there is never replaced.
        std::fs::write(&path, r#"{"mine":true}"#).unwrap();
        seed_settings(&path, Some(store), &dir.join("scratch"));
        assert_eq!(Value::Object(read_settings(&path).values), json!({ "mine": true }));
        _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn seeding_from_nothing_or_from_rubbish_does_nothing() {
        let dir = scratch("seed-nothing");
        let path = dir.join("settings.json");
        seed_settings(&path, None, &dir.join("scratch"));
        seed_settings(&path, Some(dir.join("no-such.localstorage")), &dir.join("scratch"));
        let rubbish = dir.join("rubbish.localstorage");
        std::fs::write(&rubbish, "this is not a database").unwrap();
        seed_settings(&path, Some(rubbish), &dir.join("scratch"));
        assert!(!path.exists());
        _ = std::fs::remove_dir_all(dir);
    }
}
