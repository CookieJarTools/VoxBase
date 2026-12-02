//! Keys kept in the system's credential store: the Secret Service on Linux (GNOME Keyring, KWallet,
//! KeePassXC), Credential Manager on Windows. The store is unlocked by signing in, so a key in it is out of
//! reach of other accounts, of a copy of VoxBase's files and of a disk read elsewhere.
//!
//! There is no fallback to a file: a key lying beside what it encrypts protects nothing.
//!
//! Nothing here puts a key into an error or a log line.

use anyhow::{Result, anyhow, bail, ensure};

/// The name the keys are filed under in the system's store.
const SERVICE: &str = "VoxBase";

pub type Key = [u8; 32];

fn entry(name: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, name).map_err(|error| anyhow!("{}", describe(&error)))
}

/// A keyring error in words, never with the secret's bytes that some of its variants carry.
fn describe(error: &keyring::Error) -> String {
    let store = if cfg!(windows) { "Windows Credential Manager" } else { "The system keyring" };
    match error {
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) if cfg!(target_os = "linux") => {
            "No system keyring answered. Start one, such as GNOME Keyring or KeePassXC, and try again.".into()
        }
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => format!("{store} didn't answer."),
        keyring::Error::Ambiguous(_) => format!("{store} holds more than one entry for this key."),
        _ => format!("{store} refused."),
    }
}

fn decode(text: &str) -> Option<Key> {
    let text = text.trim();
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    let mut key = [0; 32];
    for (index, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(key)
}

/// The key filed under `name`, or `None` when there isn't one yet.
pub fn load(name: &str) -> Result<Option<Key>> {
    match entry(name)?.get_password() {
        Ok(text) => Ok(Some(decode(&text).ok_or_else(|| anyhow!("The key in the system keyring is damaged."))?)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => bail!("{}", describe(&error)),
    }
}

/// Makes a new random key and files it under `name`. It is read back before it is returned, so nothing
/// is ever encrypted with a key the store didn't keep.
pub fn create(name: &str) -> Result<Key> {
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|_| anyhow!("the system gave no random numbers to make a key from"))?;
    let text: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
    entry(name)?.set_password(&text).map_err(|error| anyhow!("{}", describe(&error)))?;
    ensure!(load(name)? == Some(key), "The system keyring didn't keep the new key.");
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_reads_back_from_its_text_and_anything_else_is_refused() {
        let text: String = (0..32).map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(decode(&text).unwrap()[31], 31);
        assert!(decode("abc").is_none());
        assert!(decode(&"zz".repeat(32)).is_none());
        assert!(decode(&"é".repeat(32)).is_none());
    }

    /// Writes to the real system keyring, so it only runs when asked for: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn the_system_keyring_keeps_a_key() {
        let name = "selftest";
        let key = create(name).unwrap();
        assert_eq!(load(name).unwrap(), Some(key));
        entry(name).unwrap().delete_credential().unwrap();
        assert_eq!(load(name).unwrap(), None);
    }
}
