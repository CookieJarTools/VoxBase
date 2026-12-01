//! Reading and changing the files of the open folder.

use std::path::Path;

use anyhow::{Context, Result, anyhow, bail};
use regex::Regex;
use serde::Serialize;

use super::walk::{is_ignored_dir, walk_files};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize)]
pub struct TypeLocation {
    name: String,
    path: String,
    line: usize,
}

const MAX_SEARCH_FILE_BYTES: u64 = 1_000_000;

pub fn list_dir(path: &str) -> Result<Vec<DirEntry>> {
    let entries = std::fs::read_dir(path).with_context(|| format!("Can't read {path}"))?;
    let mut out: Vec<DirEntry> = entries
        .flatten()
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            // A link to a folder opens like a folder.
            let is_dir = file_type.is_dir() || (file_type.is_symlink() && entry.path().is_dir());
            let name = entry.file_name().to_string_lossy().to_string();
            if is_dir && is_ignored_dir(&name) {
                return None;
            }
            Some(DirEntry { path: entry.path().to_string_lossy().to_string(), name, is_dir })
        })
        .collect();
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

pub fn read_text(path: &str) -> Result<String> {
    let bytes = std::fs::read(path).with_context(|| format!("Can't open {path}"))?;
    // Without its UTF-8 byte order mark, which would show up as a stray character in the editor.
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    String::from_utf8(body.to_vec()).map_err(|_| anyhow!("{path} isn't a UTF-8 text file"))
}

pub fn write_text(path: &str, content: &str) -> Result<()> {
    if let Some(parent) = Path::new(path).parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("Can't create {}", parent.display()))?;
    }
    std::fs::write(path, content).with_context(|| format!("Can't save {path}"))
}

/// A new, empty file. Refuses to replace one that's already there.
pub fn create_file(path: &str) -> Result<()> {
    if let Some(parent) = Path::new(path).parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("Can't create {}", parent.display()))?;
    }
    match std::fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => bail!("{path} already exists"),
        Err(error) => Err(error).with_context(|| format!("Can't create {path}")),
    }
}

pub fn create_dir(path: &str) -> Result<()> {
    std::fs::create_dir_all(path).with_context(|| format!("Can't create {path}"))
}

/// Renames or moves a file or a folder. Refuses to replace what's already at `to`.
pub fn rename(from: &str, to: &str) -> Result<()> {
    // On Windows and macOS a change of letter case names the same file, which is a fine thing to rename to.
    let same_file = from.to_lowercase() == to.to_lowercase();
    if Path::new(to).exists() && !same_file {
        bail!("{to} already exists");
    }
    std::fs::rename(from, to).with_context(|| format!("Can't rename {from}"))
}

/// Deletes a file, or a folder with everything in it. There is no way back.
pub fn remove(path: &str) -> Result<()> {
    let target = Path::new(path);
    let is_link = target.symlink_metadata().map(|meta| meta.file_type().is_symlink()).unwrap_or(false);
    // A link to a folder is removed as the link it is, leaving the folder it points at alone.
    let outcome =
        if target.is_dir() && !is_link { std::fs::remove_dir_all(target) } else { std::fs::remove_file(target) };
    match outcome {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(error).with_context(|| format!("Can't delete {path}"))
        }
        _ => Ok(()),
    }
}

pub fn list_files(root: &str) -> Vec<String> {
    let mut files = Vec::new();
    walk_files(Path::new(root), 50_000, |path| files.push(path.to_string_lossy().to_string()));
    files
}

/// Finds where the named types are declared, by scanning source files for
/// `class Name`, `struct Name` and friends. Used when no language server is running.
pub fn find_type_definitions(root: &str, names: Vec<String>, extensions: &[String]) -> Result<Vec<TypeLocation>> {
    let names: Vec<String> =
        names.into_iter().filter(|name| name.chars().all(|c| c.is_alphanumeric() || c == '_')).collect();
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let pattern = format!(r"\b(?:class|struct|interface|enum|record|trait|type)\s+({})\b", names.join("|"));
    let re = Regex::new(&pattern)?;
    let mut found = Vec::new();
    walk_files(Path::new(root), 100_000, |path| {
        let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !extensions.contains(&ext) {
            return;
        }
        if std::fs::metadata(path).map(|meta| meta.len() > MAX_SEARCH_FILE_BYTES).unwrap_or(true) {
            return;
        }
        let Ok(text) = std::fs::read_to_string(path) else { return };
        for (index, line) in text.lines().enumerate() {
            if let Some(caps) = re.captures(line) {
                found.push(TypeLocation {
                    name: caps[1].to_string(),
                    path: path.to_string_lossy().to_string(),
                    line: index + 1,
                });
            }
        }
    });
    Ok(found)
}

/// `missing`, `empty` (an empty folder), or `used` (a file, or a folder with something in it).
pub fn path_state(path: &str) -> &'static str {
    let target = Path::new(path);
    if !target.exists() {
        "missing"
    } else if target.is_dir() && std::fs::read_dir(target).map(|mut dir| dir.next().is_none()).unwrap_or(false) {
        "empty"
    } else {
        "used"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_renames_and_removes_without_replacing_anything() {
        let dir = std::env::temp_dir().join(format!("voxbase-editor-files-{}", std::process::id()));
        _ = std::fs::remove_dir_all(&dir);
        let at = |name: &str| dir.join(name).to_string_lossy().into_owned();

        create_file(&at("sub/a.txt")).unwrap();
        assert!(create_file(&at("sub/a.txt")).is_err(), "an existing file is never replaced");
        write_text(&at("sub/a.txt"), "\u{feff}hello").unwrap();
        assert_eq!(read_text(&at("sub/a.txt")).unwrap(), "hello");

        create_file(&at("sub/b.txt")).unwrap();
        assert!(rename(&at("sub/a.txt"), &at("sub/b.txt")).is_err());
        rename(&at("sub/a.txt"), &at("sub/c.txt")).unwrap();
        let names: Vec<String> = list_dir(&at("sub")).unwrap().into_iter().map(|entry| entry.name).collect();
        assert_eq!(names, ["b.txt", "c.txt"]);

        assert_eq!(path_state(&at("sub")), "used");
        remove(&at("sub")).unwrap();
        assert_eq!(path_state(&at("sub")), "missing");
        remove(&at("sub")).unwrap();
        assert_eq!(path_state(&dir.to_string_lossy()), "empty");
        _ = std::fs::remove_dir_all(&dir);
    }
}
