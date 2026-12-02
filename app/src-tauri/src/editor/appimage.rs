//! Programs the editor starts get the environment the user started VoxBase with. An AppImage's
//! launcher points LD_LIBRARY_PATH, PYTHONHOME, PATH and GTK's settings at the libraries
//! bundled inside it. VoxBase needs those, but other programs break on them: the system's
//! node picks up the AppImage's older libffi and won't start, Python can't find its
//! standard library, and login shells print library errors.

use std::ffi::OsString;
use std::sync::OnceLock;

/// Set by the AppImage runtime for the program inside it, and by nothing else.
const BOOKKEEPING: &[&str] = &["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

/// How the AppImage runtime names the folder it mounts a running AppImage on.
const MOUNT: &str = ".mount_";

/// What to change in the environment of every program the editor starts: a variable with the
/// AppImage's parts taken out, or `None` to remove it. Empty outside an AppImage.
pub fn changes() -> &'static [(String, Option<String>)] {
    static CHANGES: OnceLock<Vec<(String, Option<String>)>> = OnceLock::new();
    CHANGES.get_or_init(|| match std::env::var("APPDIR") {
        Ok(appdir) => changes_for(
            &appdir,
            std::env::vars_os().filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?))),
        ),
        Err(_) => Vec::new(),
    })
}

fn changes_for(appdir: &str, vars: impl Iterator<Item = (String, String)>) -> Vec<(String, Option<String>)> {
    let appdir = appdir.trim_end_matches('/');
    // After VoxBase restarts itself, for an update, the new copy is mounted somewhere else and inherits what
    // the old one's launcher added, so every mount beside this one is taken out too.
    let mounts = match appdir.rsplit_once('/') {
        Some((parent, name)) if name.starts_with(MOUNT) => format!("{parent}/{MOUNT}"),
        _ => appdir.to_owned(),
    };
    vars.filter_map(|(key, value)| {
        if BOOKKEEPING.contains(&key.as_str()) || is_forced_theme(&key, &value) {
            return Some((key, None));
        }
        if !value.contains(&mounts) {
            return None;
        }
        let kept: Vec<&str> = value.split(':').filter(|part| !part.is_empty() && !part.starts_with(&mounts)).collect();
        Some((key, (!kept.is_empty()).then(|| kept.join(":"))))
    })
    .collect()
}

/// The AppImage's GTK hook sets GTK_THEME to Adwaita whatever was there before, so there's
/// nothing to put back; left in, it would force Adwaita on any GTK app the editor opens.
fn is_forced_theme(key: &str, value: &str) -> bool {
    key == "GTK_THEME" && value.starts_with("Adwaita:")
}

/// The user's own PATH, for finding programs.
pub fn user_path() -> Option<OsString> {
    match changes().iter().find(|(key, _)| key == "PATH") {
        Some((_, value)) => value.as_ref().map(OsString::from),
        None => std::env::var_os("PATH"),
    }
}

#[cfg(test)]
mod tests {
    use super::changes_for;

    #[test]
    fn takes_the_appimage_out_and_leaves_the_rest() {
        let appdir = "/tmp/.mount_VoxBaAb12";
        let vars = [
            ("PATH", "/tmp/.mount_VoxBaAb12/usr/bin/:/tmp/.mount_VoxBaAb12/bin/:/home/me/.local/bin:/usr/bin"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_VoxBaAb12/usr/lib/:/tmp/.mount_VoxBaAb12/lib/"),
            ("PYTHONHOME", "/tmp/.mount_VoxBaAb12/usr/"),
            ("PYTHONPATH", "/tmp/.mount_VoxBaAb12/usr/share/pyshared/:"),
            ("XDG_DATA_DIRS", "/tmp/.mount_VoxBaAb12/usr/share:/usr/share:/usr/local/share"),
            ("GDK_PIXBUF_MODULE_FILE", "/tmp/.mount_VoxBaAb12//usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache"),
            ("GTK_THEME", "Adwaita:dark"),
            ("APPIMAGE", "/home/me/Applications/VoxBase.AppImage"),
            ("OWD", "/home/me"),
            ("HOME", "/home/me"),
            ("PYTHONDONTWRITEBYTECODE", "1"),
        ];
        let mut changes = changes_for(appdir, vars.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        changes.sort();
        let expected: Vec<(String, Option<String>)> = vec![
            ("APPIMAGE", None),
            ("GDK_PIXBUF_MODULE_FILE", None),
            ("GTK_THEME", None),
            ("LD_LIBRARY_PATH", None),
            ("OWD", None),
            ("PATH", Some("/home/me/.local/bin:/usr/bin")),
            ("PYTHONHOME", None),
            ("PYTHONPATH", None),
            ("XDG_DATA_DIRS", Some("/usr/share:/usr/local/share")),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.map(str::to_string)))
        .collect();
        assert_eq!(changes, expected);
    }

    #[test]
    fn takes_out_the_mount_of_the_copy_that_restarted_into_this_one() {
        let vars = [
            ("LD_LIBRARY_PATH", "/tmp/.mount_voxbasNew/usr/lib/:/tmp/.mount_voxbasOld/usr/lib/:"),
            ("XDG_DATA_DIRS", "/tmp/.mount_voxbasNew/usr/share:/usr/share:/tmp/.mount_voxbasOld/usr/share:/usr/share"),
        ];
        let mut changes =
            changes_for("/tmp/.mount_voxbasNew", vars.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        changes.sort();
        assert_eq!(
            changes,
            [("LD_LIBRARY_PATH".to_owned(), None), ("XDG_DATA_DIRS".to_owned(), Some("/usr/share:/usr/share".to_owned()))]
        );
    }

    #[test]
    fn changes_nothing_else() {
        let vars = [("PATH", "/usr/bin"), ("GTK_THEME", "Breeze")];
        assert!(changes_for("/tmp/.mount_X", vars.iter().map(|(k, v)| (k.to_string(), v.to_string()))).is_empty());
    }
}
