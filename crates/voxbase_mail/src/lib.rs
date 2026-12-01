//! VoxBase's mail client with no window attached, ported from Postie: IMAP sync into a local SQLite store,
//! sending over SMTP, an offline queue of changes, and Microsoft sign-in. The app's mail module drives it
//! through [`hub::Hub`] and reads the store directly.

pub mod config;
pub mod credentials;
pub mod html;
pub mod hub;
pub mod mail;
pub mod notify;
pub mod paths;
pub mod preview;
pub mod store;

pub use rusqlite;

/// Opens a file, folder or web address in whatever the system uses for it.
pub fn open_in_system(target: impl AsRef<std::ffi::OsStr>) -> std::io::Result<()> {
    open::that_detached(target)
}
