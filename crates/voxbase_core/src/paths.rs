use std::path::PathBuf;

use anyhow::{Context, Result};

/// Where VoxBase keeps its files: `~/.local/share/voxbase` on Linux, `%LOCALAPPDATA%\VoxBase` on Windows.
/// `VOXBASE_HOME` moves it, which the tests and a portable install both use.
pub fn home() -> Result<PathBuf> {
    if let Some(home) = std::env::var_os("VOXBASE_HOME").filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(home));
    }
    let base = dirs::data_local_dir().context("this system has no folder for app data")?;
    Ok(base.join(if cfg!(windows) { "VoxBase" } else { "voxbase" }))
}
