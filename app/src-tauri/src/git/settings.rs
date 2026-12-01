//! Where the git module's settings live. When the standalone CrumbTree app has a settings file on this
//! computer, that file is the store, so a favourite or a workspace made in one shows up in the other.
//! Otherwise the module keeps a file of its own in the same shape.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result};
use serde::Serialize;
use serde_json::ser::{PrettyFormatter, Serializer};
use serde_json::{Map, Value, json};

/// The folder Electron gives CrumbTree for its data. Its `package.json` has no top-level `productName`,
/// so Electron names the folder after `name`.
const CRUMBTREE_FOLDER: &str = "crumbtree";

/// Which file is in use, for the front end.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    /// True when the settings are CrumbTree's own file.
    pub shared: bool,
    /// The file being read and written.
    pub path: String,
    /// CrumbTree's file, when it is there but can't be read as settings. It is then left alone.
    pub broken: Option<String>,
    /// When the file in use last changed, in milliseconds since 1970. Zero while there is no file yet.
    pub stamp: u64,
}

pub struct Store {
    /// The module's own `settings.json`.
    own: PathBuf,
    /// Where CrumbTree's `config.json` may be.
    shared: Option<PathBuf>,
    /// Held while a file is read, changed and written back.
    lock: Mutex<()>,
}

enum Target {
    Shared(PathBuf, Map<String, Value>),
    Own { broken: Option<PathBuf> },
}

impl Store {
    pub fn new(folder: &Path) -> Self {
        Self::at(folder.join("settings.json"), crumbtree_config())
    }

    pub fn at(own: PathBuf, shared: Option<PathBuf>) -> Self {
        Self { own, shared, lock: Mutex::new(()) }
    }

    fn target(&self) -> Target {
        let Some(path) = self.shared.as_ref().filter(|path| path.is_file()) else {
            return Target::Own { broken: None };
        };
        match fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()) {
            Some(Value::Object(settings)) => Target::Shared(path.clone(), settings),
            _ => Target::Own { broken: Some(path.clone()) },
        }
    }

    fn read_own(&self) -> Map<String, Value> {
        match fs::read(&self.own).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()) {
            Some(Value::Object(settings)) => settings,
            _ => Map::new(),
        }
    }

    fn info_of(&self, target: &Target) -> Info {
        let (shared, path, broken) = match target {
            Target::Shared(path, _) => (true, path, None),
            Target::Own { broken } => (false, &self.own, broken.as_ref()),
        };
        let modified = fs::metadata(path).and_then(|meta| meta.modified()).ok();
        let stamp = modified.and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |since| since.as_millis());
        Info {
            shared,
            path: path.to_string_lossy().into_owned(),
            broken: broken.map(|path| path.to_string_lossy().into_owned()),
            stamp: stamp as u64,
        }
    }

    pub fn info(&self) -> Info {
        self.info_of(&self.target())
    }

    /// The settings, with every key the front end expects.
    pub fn load(&self) -> (Map<String, Value>, Info) {
        let _guard = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let target = self.target();
        let info = self.info_of(&target);
        let saved = match target {
            Target::Shared(_, settings) => settings,
            Target::Own { .. } => self.read_own(),
        };
        let mut settings = defaults();
        settings.extend(saved);
        (settings, info)
    }

    /// Changes the settings on disk. Only the keys `change` touches differ afterwards: everything else in
    /// the file, known or not, is written back as it was read.
    pub fn update(&self, change: impl FnOnce(&mut Map<String, Value>)) -> Result<Info> {
        let _guard = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let target = self.target();
        match &target {
            Target::Shared(path, settings) => {
                let mut settings = settings.clone();
                change(&mut settings);
                // electron-store indents with tabs.
                write(path, &settings, b"\t")?;
            }
            Target::Own { .. } => {
                let mut settings = self.read_own();
                change(&mut settings);
                write(&self.own, &settings, b"  ")?;
            }
        }
        Ok(self.info_of(&target))
    }
}

fn defaults() -> Map<String, Value> {
    match json!({
        "recentRepos": [],
        "lastRepo": null,
        "openRepos": [],
        "activeRepo": null,
        "workspaces": [],
        "activeWorkspaceId": "default",
        "favourites": { "repos": [], "branches": {}, "commits": {} },
        "layout": {},
        "noobMode": false,
        "gitFriend": true,
    }) {
        Value::Object(defaults) => defaults,
        _ => Map::new(),
    }
}

/// Written beside the real file and moved over it, so a crash can't leave half a file.
fn write(path: &Path, settings: &Map<String, Value>, indent: &[u8]) -> Result<()> {
    let folder = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(folder).with_context(|| format!("the folder {} couldn't be created", folder.display()))?;
    let mut bytes = Vec::new();
    let mut serializer = Serializer::with_formatter(&mut bytes, PrettyFormatter::with_indent(indent));
    settings.serialize(&mut serializer)?;
    let mut draft = path.as_os_str().to_owned();
    draft.push(format!(".{}.tmp", std::process::id()));
    let draft = PathBuf::from(draft);
    fs::write(&draft, bytes).context("the git settings couldn't be saved")?;
    fs::rename(&draft, path).context("the git settings couldn't be saved")?;
    Ok(())
}

/// Where Electron keeps CrumbTree's `config.json` on this system.
fn crumbtree_config() -> Option<PathBuf> {
    let var = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    let base = if cfg!(windows) {
        var("APPDATA")?
    } else if cfg!(target_os = "macos") {
        var("HOME")?.join("Library").join("Application Support")
    } else {
        var("XDG_CONFIG_HOME").or_else(|| Some(var("HOME")?.join(".config")))?
    };
    Some(base.join(CRUMBTREE_FOLDER).join("config.json"))
}

#[cfg(test)]
mod tests {
    use super::super::tests::TempDir;
    use super::*;

    fn store(dir: &TempDir) -> Store {
        Store::at(dir.0.join("git").join("settings.json"), Some(dir.0.join("crumbtree").join("config.json")))
    }

    fn write_shared(dir: &TempDir, text: &str) -> PathBuf {
        let path = dir.0.join("crumbtree").join("config.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }

    #[test]
    fn without_crumbtree_the_modules_own_file_is_used() {
        let dir = TempDir::new("settings-own");
        let store = store(&dir);
        let (settings, info) = store.load();
        assert!(!info.shared);
        assert_eq!(info.broken, None);
        assert_eq!(info.stamp, 0);
        assert_eq!(settings["favourites"]["repos"], json!([]));
        assert_eq!(settings["gitFriend"], true);
        assert_eq!(settings["noobMode"], false);

        let info =
            store.update(|settings| drop(settings.insert("layout".into(), json!({ "historyRightW": 480 })))).unwrap();
        assert!(!info.shared && info.stamp > 0);
        assert!(info.path.ends_with("settings.json"));
        let (settings, _) = store.load();
        assert_eq!(settings["layout"]["historyRightW"], 480);
        assert_eq!(settings["activeRepo"], Value::Null);
        assert!(!dir.0.join("crumbtree").exists());
    }

    #[test]
    fn unknown_keys_survive_a_write_to_crumbtrees_file() {
        let dir = TempDir::new("settings-shared");
        let original = json!({
            "window": { "width": 1280, "height": 820, "x": -12, "y": 40 },
            "compactMode": true,
            "githubToken": "djEwAAECAwQ=",
            "lastRepo": "/repo/a",
            "somethingNew": { "nested": [1, 2.5, "three", null] },
            "favourites": { "repos": ["/repo/a"], "branches": {}, "commits": {} },
            "noobMode": false
        });
        let path = write_shared(&dir, &serde_json::to_string_pretty(&original).unwrap());
        let store = store(&dir);

        let (settings, info) = store.load();
        assert!(info.shared);
        assert_eq!(info.path, path.to_string_lossy());
        assert_eq!(settings["favourites"]["repos"], json!(["/repo/a"]));
        // A key CrumbTree hasn't written yet still has its default.
        assert_eq!(settings["gitFriend"], true);

        store.update(|settings| drop(settings.insert("noobMode".into(), json!(true)))).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("\n\t\"noobMode\": true"), "{text}");
        let Value::Object(written) = serde_json::from_str(&text).unwrap() else { panic!("not an object") };
        assert_eq!(written["noobMode"], true);
        for key in ["window", "compactMode", "githubToken", "lastRepo", "somethingNew", "favourites"] {
            assert_eq!(written[key], original[key], "{key}");
        }
        // Nothing is added that wasn't asked for, and nothing is left beside the file.
        assert_eq!(written.len(), original.as_object().unwrap().len());
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
        assert!(!dir.0.join("git").exists());
    }

    #[test]
    fn an_unparsable_file_is_left_untouched() {
        let dir = TempDir::new("settings-broken");
        let broken = "{ \"recentRepos\": [ this is not json";
        let path = write_shared(&dir, broken);
        let store = store(&dir);

        let (settings, info) = store.load();
        assert!(!info.shared);
        assert_eq!(info.broken.as_deref(), Some(&*path.to_string_lossy()));
        assert_eq!(settings["recentRepos"], json!([]));

        let info = store.update(|settings| drop(settings.insert("gitFriend".into(), json!(false)))).unwrap();
        assert!(!info.shared);
        assert_eq!(fs::read_to_string(&path).unwrap(), broken);
        assert_eq!(store.load().0["gitFriend"], false);
        assert!(dir.0.join("git").join("settings.json").is_file());

        // A file holding something other than an object is no better.
        fs::write(&path, "[1, 2]").unwrap();
        assert!(store.info().broken.is_some());
        store.update(|settings| drop(settings.insert("noobMode".into(), json!(true)))).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "[1, 2]");
    }

    #[test]
    fn the_stamp_follows_the_file_in_use() {
        let dir = TempDir::new("settings-stamp");
        let store = store(&dir);
        store.update(|settings| drop(settings.insert("noobMode".into(), json!(true)))).unwrap();
        let own = store.info();
        // Once CrumbTree has a file, it takes over, and what the module had saved stays where it was.
        write_shared(&dir, "{\"noobMode\": false}");
        let shared = store.info();
        assert!(shared.shared);
        assert_ne!(own, shared);
        assert_eq!(store.load().0["noobMode"], false);
    }
}
