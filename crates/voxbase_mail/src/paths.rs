//! Where the mail module keeps its files. Everything lives under one folder handed in by the app.

use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Paths {
    root: PathBuf,
    /// Postie's settings folder, when its settings and saved sign-ins are used in place of our own.
    shared: Option<PathBuf>,
    /// The control socket of Postie's background service, to tell it when the shared settings change.
    postie_socket: Option<PathBuf>,
}

impl Paths {
    /// Everything under `root`, sharing nothing.
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into(), shared: None, postie_socket: None }
    }

    /// The mail store under `root`, with settings and sign-ins in Postie's folder `postie`.
    pub fn shared_with(root: impl Into<PathBuf>, postie: impl Into<PathBuf>) -> Self {
        Self { root: root.into(), shared: Some(postie.into()), postie_socket: None }
    }

    /// Shares with Postie when it is set up on this computer, so both apps show the same accounts.
    pub fn detect(root: impl Into<PathBuf>) -> Self {
        match postie_config_dir().filter(|dir| dir.is_dir()) {
            Some(postie) => Self { postie_socket: postie_socket(), ..Self::shared_with(root, postie) },
            None => Self::new(root),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Postie's settings folder, when it is the one in use.
    pub fn shared(&self) -> Option<&Path> {
        self.shared.as_deref()
    }

    /// Only set for the real Postie found by [`Paths::detect`], never for a folder handed in.
    pub fn postie_socket(&self) -> Option<&Path> {
        self.postie_socket.as_deref()
    }

    pub fn settings_file(&self) -> PathBuf {
        self.shared.as_deref().unwrap_or(&self.root).join("settings.json")
    }

    /// Postie's own file when sharing with it. Otherwise only written on Linux, when there is no Secret
    /// Service to keep secrets in.
    pub fn credentials_file(&self) -> PathBuf {
        self.shared.as_deref().unwrap_or(&self.root).join("credentials.json")
    }

    pub fn database(&self) -> PathBuf {
        self.root.join("mail.db")
    }

    /// Copies of a forwarded message's attachments, kept until the forward is sent or dropped.
    pub fn forwarded_dir(&self) -> PathBuf {
        self.root.join("forwarded")
    }

    /// Attachments and pages written out to be opened in another program.
    pub fn temp_dir(&self) -> PathBuf {
        std::env::temp_dir().join("voxbase-mail")
    }
}

pub fn postie_config_dir() -> Option<PathBuf> {
    Some(dirs::config_dir()?.join("postie"))
}

/// Postie's mail store, which ours is copied from the first time.
pub fn postie_database() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("postie").join("mail.db"))
}

/// Where Postie's background service listens. It only has one on Unix.
fn postie_socket() -> Option<PathBuf> {
    cfg!(unix).then(|| dirs::runtime_dir().unwrap_or_else(std::env::temp_dir).join("postie.sock"))
}

/// Where a saved attachment goes when there is no dialog to ask.
pub fn downloads_dir() -> Option<PathBuf> {
    dirs::download_dir().or_else(dirs::home_dir)
}

/// Replaces `path` whole: a temporary file beside it, then a rename, so a crash never leaves half a file.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(tmp, path)
}

/// Like [`write_atomic`], readable only by the user. Windows has no file modes; a file in the user's own
/// profile is already theirs alone there.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;

    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    // A leftover temporary file keeps the mode it was made with, so set it again.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_files_are_owner_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("secret.json");
        write_private(&path, b"{}").unwrap();
        write_private(&path, b"{\"a\":1}").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\":1}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }
}
