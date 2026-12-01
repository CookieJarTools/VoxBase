//! Account passwords and Microsoft refresh tokens.
//!
//! Where Postie is set up, they stay in Postie's own `credentials.json`, a file only the user can read,
//! so both apps sign in with the same saved secrets and either can change them.
//!
//! Otherwise they are kept in the operating system's credential store: the Secret Service on Linux (GNOME
//! Keyring, KWallet, KeePassXC), Credential Manager on Windows.
//!
//! A Linux session with no Secret Service running falls back to a file only the user can read (0600), as
//! Postie kept them. What goes in here is app passwords and tokens, each of which can be revoked from the
//! provider without touching the real account password.
//!
//! Nothing in this file puts a secret into an error, a log line or a `Debug` output.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;

use anyhow::{Result, anyhow, bail};
use serde::Serialize;

use crate::paths::{self, Paths};

/// The name the secrets are filed under in the system's store.
const SERVICE: &str = "VoxBase Mail";
/// Windows refuses a credential over 2560 bytes of UTF-16, and Microsoft's tokens can be longer, so a long
/// secret is spread over several entries.
const CHUNK_CHARS: usize = 1000;
const PARTS_MARK: &str = "voxbase-parts:";

pub trait SecretStore: Send + Sync {
    fn get(&self, id: &str) -> Result<Option<String>>;
    fn set(&self, id: &str, secret: &str) -> Result<()>;
    fn delete(&self, id: &str) -> Result<()>;
}

/// Where the secrets are, for the settings screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// The system's credential store.
    Keyring,
    /// The owner-only file, because no credential store answered.
    File,
    /// Postie's own owner-only file, shared with it.
    Postie,
}

#[derive(Clone, Debug, Serialize)]
pub struct Location {
    pub kind: Kind,
    /// One sentence for the settings screen.
    pub detail: String,
}

pub struct Vault {
    paths: Paths,
    /// Chosen the first time a secret is needed, so starting VoxBase never asks to unlock a keyring.
    store: OnceLock<(Kind, Box<dyn SecretStore>)>,
}

impl Vault {
    pub fn new(paths: Paths) -> Self {
        Self { paths, store: OnceLock::new() }
    }

    /// A vault on a store of the caller's choosing, for tests and for reading another app's file.
    pub fn with_store(paths: Paths, kind: Kind, store: Box<dyn SecretStore>) -> Self {
        let vault = Self::new(paths);
        _ = vault.store.set((kind, store));
        vault
    }

    /// A vault that only ever uses the owner-only file under `paths`.
    pub fn file_only(paths: Paths) -> Self {
        let file = FileStore::new(paths.credentials_file());
        Self::with_store(paths, Kind::File, Box::new(file))
    }

    fn store(&self) -> &(Kind, Box<dyn SecretStore>) {
        self.store.get_or_init(|| pick(&self.paths))
    }

    pub fn password(&self, account_id: &str) -> Option<String> {
        match self.store().1.get(account_id) {
            Ok(secret) => secret,
            Err(err) => {
                log::warn!("couldn't read the saved sign-in for account {account_id}: {err:#}");
                None
            }
        }
    }

    pub fn set_password(&self, account_id: &str, secret: &str) -> Result<()> {
        self.store().1.set(account_id, secret)
    }

    pub fn forget(&self, account_id: &str) -> Result<()> {
        self.store().1.delete(account_id)
    }

    pub fn location(&self) -> Location {
        let kind = self.store().0;
        let detail = match kind {
            Kind::Keyring if cfg!(windows) => {
                "Passwords and sign-in tokens are kept in Windows Credential Manager.".into()
            }
            Kind::Keyring => "Passwords and sign-in tokens are kept in your system keyring (Secret Service).".into(),
            Kind::Postie => format!(
                "Passwords and sign-in tokens are shared with Postie, in {}, a file only you can read.",
                self.paths.credentials_file().display()
            ),
            Kind::File => format!(
                "No system keyring is running, so passwords and sign-in tokens are kept in {}, a file only you can read. \
                 Start a keyring such as GNOME Keyring or KeePassXC and restart VoxBase to move them there.",
                self.paths.credentials_file().display()
            ),
        };
        Location { kind, detail }
    }
}

fn pick(paths: &Paths) -> (Kind, Box<dyn SecretStore>) {
    if paths.shared().is_some() {
        return (Kind::Postie, Box::new(FileStore::shared(paths.credentials_file())));
    }
    own_store(paths)
}

#[cfg(target_os = "linux")]
fn own_store(paths: &Paths) -> (Kind, Box<dyn SecretStore>) {
    let file = FileStore::new(paths.credentials_file());
    let keyring = Chunked(Keyring);
    if let Err(err) = Keyring.probe() {
        log::warn!("no system keyring ({err:#}); keeping secrets in an owner-only file");
        return (Kind::File, Box::new(file));
    }
    // Secrets saved while no keyring was running move into it once there is one.
    match move_all(&file, &keyring) {
        Ok(0) => {}
        Ok(count) => log::info!("moved {count} saved sign-ins into the system keyring"),
        Err(err) => log::warn!("couldn't move saved sign-ins into the system keyring: {err:#}"),
    }
    (Kind::Keyring, Box::new(keyring))
}

#[cfg(not(target_os = "linux"))]
fn own_store(_paths: &Paths) -> (Kind, Box<dyn SecretStore>) {
    (Kind::Keyring, Box::new(Chunked(Keyring)))
}

/// Moves every secret in the file into `to`, taking each out of the file only once it is safely stored.
pub fn move_all(file: &FileStore, to: &dyn SecretStore) -> Result<usize> {
    let all = file.load()?;
    let mut moved = 0;
    for (id, secret) in &all {
        let Some(secret) = secret.as_str() else { continue };
        to.set(id, secret)?;
        file.delete(id)?;
        moved += 1;
    }
    Ok(moved)
}

// ---------- the system's credential store ----------

struct Keyring;

impl Keyring {
    fn entry(id: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(SERVICE, id).map_err(|err| anyhow!("the system keyring refused: {}", describe(&err)))
    }

    /// Whether a credential store answers at all.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn probe(&self) -> Result<()> {
        self.get("voxbase-probe").map(|_| ())
    }
}

/// A keyring error in words, never with the secret's bytes that some of its variants carry.
fn describe(err: &keyring::Error) -> String {
    match err {
        keyring::Error::BadEncoding(_) => "the saved secret isn't text".into(),
        keyring::Error::TooLong(..) => "the secret is too long for it".into(),
        keyring::Error::Invalid(..) => "it rejected the entry's name".into(),
        keyring::Error::Ambiguous(_) => "it holds more than one entry for this account".into(),
        other => other.to_string(),
    }
}

impl SecretStore for Keyring {
    fn get(&self, id: &str) -> Result<Option<String>> {
        match Self::entry(id)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => bail!("couldn't read from the system keyring: {}", describe(&err)),
        }
    }

    fn set(&self, id: &str, secret: &str) -> Result<()> {
        Self::entry(id)?
            .set_password(secret)
            .map_err(|err| anyhow!("couldn't save to the system keyring: {}", describe(&err)))
    }

    fn delete(&self, id: &str) -> Result<()> {
        match Self::entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => bail!("couldn't remove it from the system keyring: {}", describe(&err)),
        }
    }
}

/// Spreads a long secret over several entries: the entry under the account's id says how many parts
/// follow, under `<id>#1`, `<id>#2` and so on.
pub struct Chunked<S>(pub S);

impl<S: SecretStore> Chunked<S> {
    fn parts(&self, id: &str) -> Result<usize> {
        Ok(self.0.get(id)?.and_then(|head| head.strip_prefix(PARTS_MARK)?.parse().ok()).unwrap_or(0))
    }
}

impl<S: SecretStore> SecretStore for Chunked<S> {
    fn get(&self, id: &str) -> Result<Option<String>> {
        let Some(head) = self.0.get(id)? else { return Ok(None) };
        let Some(count) = head.strip_prefix(PARTS_MARK).and_then(|count| count.parse::<usize>().ok()) else {
            return Ok(Some(head));
        };
        let mut secret = String::new();
        for part in 1..=count {
            match self.0.get(&format!("{id}#{part}"))? {
                Some(piece) => secret.push_str(&piece),
                // Half a secret is no secret.
                None => return Ok(None),
            }
        }
        Ok(Some(secret))
    }

    fn set(&self, id: &str, secret: &str) -> Result<()> {
        let before = self.parts(id)?;
        let chars: Vec<char> = secret.chars().collect();
        let count = if chars.len() <= CHUNK_CHARS && !secret.starts_with(PARTS_MARK) {
            self.0.set(id, secret)?;
            0
        } else {
            let pieces: Vec<String> = chars.chunks(CHUNK_CHARS).map(|piece| piece.iter().collect()).collect();
            for (index, piece) in pieces.iter().enumerate() {
                self.0.set(&format!("{id}#{}", index + 1), piece)?;
            }
            self.0.set(id, &format!("{PARTS_MARK}{}", pieces.len()))?;
            pieces.len()
        };
        for stale in count + 1..=before {
            self.0.delete(&format!("{id}#{stale}"))?;
        }
        Ok(())
    }

    fn delete(&self, id: &str) -> Result<()> {
        for part in 1..=self.parts(id)? {
            self.0.delete(&format!("{id}#{part}"))?;
        }
        self.0.delete(id)
    }
}

// ---------- the owner-only file ----------

/// A JSON object of account id to secret, in a file only the user can read: Postie's `credentials.json`,
/// or our own fallback of the same shape.
pub struct FileStore {
    path: PathBuf,
    /// Postie's file stays in place when its last secret goes; our own fallback is removed.
    keep_empty: bool,
}

impl FileStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into(), keep_empty: false }
    }

    /// Postie's own file, written the way Postie writes it.
    pub fn shared(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into(), keep_empty: true }
    }

    /// Everything in the file, including entries that aren't text, so writing it back loses nothing. A
    /// file that is there but can't be read is an error, never an empty store to be written over it.
    fn load(&self) -> Result<BTreeMap<String, serde_json::Value>> {
        match std::fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| anyhow!("{} isn't a file of saved sign-ins that can be read", self.path.display())),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(err) => bail!("couldn't read {}: {err}", self.path.display()),
        }
    }

    fn save(&self, all: &BTreeMap<String, serde_json::Value>) -> Result<()> {
        if all.is_empty() && !self.keep_empty {
            return match std::fs::remove_file(&self.path) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
                    bail!("couldn't remove {}: {err}", self.path.display())
                }
                _ => Ok(()),
            };
        }
        let json = serde_json::to_vec_pretty(all)?;
        paths::write_private(&self.path, &json).map_err(|err| anyhow!("couldn't write {}: {err}", self.path.display()))
    }
}

impl SecretStore for FileStore {
    fn get(&self, id: &str) -> Result<Option<String>> {
        Ok(self.load()?.get(id).and_then(|secret| secret.as_str()).map(str::to_owned))
    }

    fn set(&self, id: &str, secret: &str) -> Result<()> {
        let mut all = self.load()?;
        all.insert(id.to_owned(), secret.into());
        self.save(&all)
    }

    fn delete(&self, id: &str) -> Result<()> {
        let mut all = self.load()?;
        if all.remove(id).is_some() {
            self.save(&all)?;
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Mutex;

    use super::*;

    /// Stands in for the system keyring.
    #[derive(Default)]
    pub struct Memory(pub Mutex<BTreeMap<String, String>>);

    impl SecretStore for Memory {
        fn get(&self, id: &str) -> Result<Option<String>> {
            Ok(self.0.lock().unwrap().get(id).cloned())
        }

        fn set(&self, id: &str, secret: &str) -> Result<()> {
            self.0.lock().unwrap().insert(id.to_owned(), secret.to_owned());
            Ok(())
        }

        fn delete(&self, id: &str) -> Result<()> {
            self.0.lock().unwrap().remove(id);
            Ok(())
        }
    }

    #[test]
    fn the_file_keeps_and_forgets_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::file_only(Paths::new(dir.path()));
        assert_eq!(vault.password("a1"), None);
        vault.set_password("a1", "app password").unwrap();
        vault.set_password("a2", "token").unwrap();
        assert_eq!(vault.password("a1").as_deref(), Some("app password"));
        assert_eq!(vault.location().kind, Kind::File);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.path().join("credentials.json")).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        vault.forget("a1").unwrap();
        vault.forget("a2").unwrap();
        assert_eq!(vault.password("a1"), None);
        assert!(!dir.path().join("credentials.json").exists(), "an empty file isn't left behind");
    }

    #[test]
    fn long_secrets_are_spread_over_entries_and_come_back_whole() {
        let store = Chunked(Memory::default());
        let long: String = (0..2600).map(|i| char::from(b'a' + (i % 26) as u8)).collect();
        store.set("a1", &long).unwrap();
        assert_eq!(store.0.0.lock().unwrap().len(), 4, "a head and three parts");
        assert!(store.0.0.lock().unwrap().values().all(|piece| piece.chars().count() <= CHUNK_CHARS));
        assert_eq!(store.get("a1").unwrap().as_deref(), Some(long.as_str()));

        store.set("a1", "short").unwrap();
        assert_eq!(store.0.0.lock().unwrap().len(), 1, "the old parts are cleared");
        assert_eq!(store.get("a1").unwrap().as_deref(), Some("short"));

        store.set("a1", &long).unwrap();
        store.delete("a1").unwrap();
        assert!(store.0.0.lock().unwrap().is_empty());
        assert_eq!(store.get("a1").unwrap(), None);
    }

    #[test]
    fn secrets_in_the_file_move_to_a_keyring_that_appears() {
        let dir = tempfile::tempdir().unwrap();
        let file = FileStore::new(dir.path().join("credentials.json"));
        file.set("a1", "one").unwrap();
        file.set("a2", "two").unwrap();
        let keyring = Chunked(Memory::default());
        assert_eq!(move_all(&file, &keyring).unwrap(), 2);
        assert_eq!(keyring.get("a2").unwrap().as_deref(), Some("two"));
        assert!(!dir.path().join("credentials.json").exists());
    }

    #[test]
    fn keyring_errors_never_carry_the_secret() {
        let text = describe(&keyring::Error::BadEncoding(b"hunter2".to_vec()));
        assert!(!text.contains("hunter2") && !text.contains("104"), "{text}");
    }

    #[test]
    fn posties_file_is_shared_and_keeps_what_it_holds() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("credentials.json");
        std::fs::write(&file, br#"{"a1":"app-password","note":{"added":"by a newer Postie"}}"#).unwrap();
        let vault = Vault::new(Paths::shared_with(dir.path().join("ours"), dir.path()));
        assert_eq!(vault.location().kind, Kind::Postie);
        assert_eq!(vault.password("a1").as_deref(), Some("app-password"));
        assert_eq!(vault.password("note"), None, "only text is a secret");

        vault.set_password("a2", "token").unwrap();
        vault.forget("a1").unwrap();
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved, serde_json::json!({ "a2": "token", "note": { "added": "by a newer Postie" } }));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // What Postie writes meanwhile is seen at once.
        std::fs::write(&file, br#"{"a2":"changed in Postie"}"#).unwrap();
        assert_eq!(vault.password("a2").as_deref(), Some("changed in Postie"));
        vault.forget("a2").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap().trim(), "{}", "Postie's file is emptied, not removed");
        assert!(!dir.path().join("ours").exists(), "nothing of ours is written when sharing");
    }

    #[test]
    fn a_credentials_file_that_cannot_be_read_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("credentials.json");
        std::fs::write(&file, b"{ half").unwrap();
        let store = FileStore::shared(&file);
        assert!(store.set("a1", "secret").is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"{ half");
    }
}
