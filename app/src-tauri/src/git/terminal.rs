//! Opening a terminal window of the desktop's own, for the two things that need a person at a keyboard:
//! signing in to GitHub and installing its command-line program.

// Each system uses its own part of this file.
#![allow(dead_code, unused_imports, unreachable_code)]

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::{Result, bail};

/// Linux terminals, in the order they are looked for, with what each wants before the program to run.
/// Anything else (from `$TERMINAL`) gets `-e`, as xterm does.
const TERMINALS: &[(&str, &[&str])] = &[
    ("xdg-terminal-exec", &[]),
    ("x-terminal-emulator", &["-e"]),
    ("kitty", &[]),
    ("alacritty", &["-e"]),
    ("foot", &[]),
    ("ghostty", &["-e"]),
    ("wezterm", &["start", "--"]),
    ("konsole", &["-e"]),
    ("gnome-terminal", &["--"]),
    ("kgx", &["--"]),
    ("ptyxis", &["--"]),
    ("xfce4-terminal", &["-x"]),
    ("terminator", &["-x"]),
    ("xterm", &["-e"]),
];

/// The package managers that can install the GitHub CLI, with the command for each.
const LINUX_GH_INSTALL: &[(&str, &str)] = &[
    ("pacman", "sudo pacman -S --needed github-cli"),
    ("apt-get", "sudo apt-get install gh"),
    ("dnf", "sudo dnf install gh"),
    ("zypper", "sudo zypper install gh"),
];

const INSTALL_WAIT: Duration = Duration::from_secs(5 * 60);

/// The full path of a program on the PATH, or of a path that is one already.
pub fn on_path(name: &str) -> Option<PathBuf> {
    if name.contains(['/', '\\']) {
        return is_program(Path::new(name)).then(|| PathBuf::from(name));
    }
    let path = std::env::var_os("PATH")?;
    let names: Vec<String> = if cfg!(windows) { vec![format!("{name}.exe"), name.into()] } else { vec![name.into()] };
    std::env::split_paths(&path)
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|full| is_program(full))
}

fn is_program(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata().is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// The arguments that make the terminal `bin` run `script` in `sh` and stay open afterwards.
pub fn terminal_argv(bin: &Path, script: &str) -> Vec<String> {
    let name = bin.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    let flags = TERMINALS.iter().find(|(known, _)| *known == name).map_or(&["-e"][..], |(_, flags)| flags);
    let keep_open = format!("{script}; printf '\\nPress Enter to close this window.'; read _");
    let mut argv: Vec<String> = flags.iter().map(|flag| flag.to_string()).collect();
    argv.extend(["sh".to_string(), "-c".to_string(), keep_open]);
    argv
}

/// What `cmd.exe /c` is given to open a window that runs `script` and stays open. `start` takes its first
/// argument as the window's title only when it is quoted; unquoted, it would be run as the program.
pub fn windows_start_line(title: &str, script: &str) -> String {
    format!("start \"{}\" cmd /k {script}", title.replace('"', ""))
}

fn spawn_detached(mut command: Command) -> Result<()> {
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = command.spawn()?;
    // Nobody waits for the window to close, but a child that is never waited for stays as a zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Opens a terminal window running `script`, a command line without quotes of its own.
pub fn open_terminal(title: &str, script: &str) -> Result<()> {
    let _ = title;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("cmd.exe");
        // Given as written: the quotes around the title have to reach `start` untouched.
        command.raw_arg("/c").raw_arg(windows_start_line(title, script));
        spawn_detached(command)?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut command = Command::new("osascript");
        command.arg("-e").arg(format!("tell app \"Terminal\" to do script \"{script}\""));
        command.arg("-e").arg("tell app \"Terminal\" to activate");
        spawn_detached(command)?;
        return Ok(());
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let preferred = std::env::var("TERMINAL").ok().and_then(|name| on_path(name.trim()));
        let found = preferred.or_else(|| TERMINALS.iter().find_map(|(name, _)| on_path(name)));
        let Some(bin) = found else {
            bail!("No terminal program was found. Run `{script}` in a terminal yourself.");
        };
        let mut command = Command::new(&bin);
        crate::editor::system::user_env(&mut command);
        command.args(terminal_argv(&bin, script));
        if spawn_detached(command).is_err() {
            bail!("{} couldn't be started. Run `{script}` in a terminal yourself.", bin.display());
        }
        Ok(())
    }
}

/// Opens a terminal for `gh auth login`, which asks its questions there.
pub fn gh_login() -> Result<()> {
    open_terminal("GitHub sign-in", "gh auth login")
}

/// Installs the GitHub CLI and waits until `present` says it can be run. On Windows this is winget, and
/// the result is the PATH with what the installer added, since this process started before that. On
/// Linux and macOS a terminal opens with the package manager's command, for the password it will ask for.
pub fn gh_install(present: &dyn Fn(Option<&str>) -> bool) -> Result<Option<String>> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let run = Command::new("winget")
            .args(["install", "--id", "GitHub.cli", "-e", "--source", "winget"])
            .args(["--accept-package-agreements", "--accept-source-agreements"])
            .stdin(Stdio::null())
            .creation_flags(0x0800_0000)
            .output();
        let Ok(run) = run else {
            bail!(
                "winget isn't available on this computer. Install the GitHub CLI from https://cli.github.com instead."
            );
        };
        let path = windows_path();
        if present(path.as_deref()) {
            return Ok(path);
        }
        let said = format!("{}{}", String::from_utf8_lossy(&run.stdout), String::from_utf8_lossy(&run.stderr));
        let said = said.trim();
        if said.is_empty() {
            bail!("The GitHub CLI was installed but can't be found yet. Start VoxBase again, then re-check.");
        }
        let tail: String = said.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
        bail!("{tail}");
    }
    #[cfg(not(windows))]
    {
        let script = if cfg!(target_os = "macos") {
            if on_path("brew").is_none() {
                bail!("Install the GitHub CLI from https://cli.github.com, then re-check.");
            }
            "brew install gh"
        } else {
            let Some((_, script)) = LINUX_GH_INSTALL.iter().find(|(manager, _)| on_path(manager).is_some()) else {
                bail!("Install the GitHub CLI with your package manager, or from https://cli.github.com.");
            };
            script
        };
        open_terminal("Install the GitHub CLI", script)?;
        let started = Instant::now();
        while started.elapsed() < INSTALL_WAIT {
            if present(None) {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        bail!("The GitHub CLI doesn't seem to be installed yet. Finish the install in the terminal, then re-check.");
    }
}

/// This process's PATH followed by the machine's and the user's as the registry has them now.
#[cfg(windows)]
fn windows_path() -> Option<String> {
    use std::os::windows::process::CommandExt;
    let read = |key: &str| -> Option<String> {
        let output =
            Command::new("reg").args(["query", key, "/v", "Path"]).creation_flags(0x0800_0000).output().ok()?;
        registry_value(&String::from_utf8_lossy(&output.stdout))
    };
    let parts: Vec<String> = [
        std::env::var("PATH").ok(),
        read(r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        read(r"HKCU\Environment"),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!parts.is_empty()).then(|| parts.join(";"))
}

/// The value in a line of `reg query` output such as `    Path    REG_EXPAND_SZ    C:\one;C:\two`.
pub fn registry_value(output: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let (_, value) = line.split_once("REG_EXPAND_SZ").or_else(|| line.split_once("REG_SZ"))?;
        let value = value.trim();
        (!value.is_empty()).then(|| value.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminals_get_the_flag_they_want() {
        assert_eq!(terminal_argv(Path::new("/usr/bin/alacritty"), "gh auth login")[..3], ["-e", "sh", "-c"]);
        assert_eq!(terminal_argv(Path::new("/usr/bin/kitty"), "x")[0], "sh");
        assert_eq!(terminal_argv(Path::new("/usr/bin/foot"), "x")[0], "sh");
        assert_eq!(terminal_argv(Path::new("/usr/bin/gnome-terminal"), "x")[..2], ["--", "sh"]);
        assert_eq!(terminal_argv(Path::new("/usr/bin/wezterm"), "x")[..3], ["start", "--", "sh"]);
        assert_eq!(terminal_argv(Path::new("/opt/bin/someterm"), "x")[0], "-e");
    }

    #[test]
    fn the_window_stays_open_after_the_command() {
        let argv = terminal_argv(Path::new("/usr/bin/kitty"), "gh auth login");
        let script = argv.last().unwrap();
        assert!(script.starts_with("gh auth login;"));
        assert!(script.ends_with("read _"));
    }

    #[test]
    fn the_windows_title_is_quoted_and_comes_first() {
        let line = windows_start_line("GitHub sign-in", "gh auth login");
        assert_eq!(line, "start \"GitHub sign-in\" cmd /k gh auth login");
        assert_eq!(windows_start_line("a \"b\"", "x"), "start \"a b\" cmd /k x");
    }

    #[test]
    fn reads_a_path_from_the_registry() {
        let output =
            "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\one;%USERPROFILE%\\bin\r\n\r\n";
        assert_eq!(registry_value(output).as_deref(), Some("C:\\one;%USERPROFILE%\\bin"));
        assert_eq!(registry_value("    Path    REG_SZ    C:\\two\r\n").as_deref(), Some("C:\\two"));
        assert_eq!(registry_value("ERROR: The system was unable to find the specified registry key or value."), None);
    }

    #[test]
    fn finds_programs_on_the_path() {
        assert!(on_path("git").is_some());
        assert!(on_path("no-such-program-anywhere").is_none());
        assert!(on_path("/no/such/program").is_none());
    }
}
