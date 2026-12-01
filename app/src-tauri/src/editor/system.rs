//! Finding and starting other programs: the PATH a language server is looked up on, the environment its
//! process gets, links and files opened in the desktop's own apps, and one-off command lines such as a
//! language server's install.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result, anyhow, bail};
use serde::Serialize;

use super::appimage;
use crate::backend::Ctx;

#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Builds a `Command` for a program found on PATH. Windows `.cmd`/`.bat` shims (how npm installs CLIs) can't
/// be spawned directly, so they go through `cmd /c`.
pub fn resolve_command(program: &str, args: &[String]) -> Result<Command> {
    let path = find_program(program).with_context(|| format!("{program} isn't installed or isn't on PATH"))?;
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut cmd = if ext == "cmd" || ext == "bat" {
        let mut shim = Command::new("cmd");
        shim.arg("/c").arg(&path);
        shim
    } else {
        Command::new(&path)
    };
    cmd.args(args);
    user_env(&mut cmd);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    Ok(cmd)
}

/// Where per-user tool installers put programs, in case they aren't on PATH yet.
fn tool_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home = PathBuf::from(home);
        for sub in [
            "go/bin",
            ".cargo/bin",
            ".dotnet/tools",
            ".local/bin",
            ".bun/bin",
            ".deno/bin",
            ".volta/bin",
            ".npm-global/bin",
            ".local/share/pnpm",
            ".whisk/debuggers/netcoredbg",
        ] {
            dirs.push(home.join(sub));
        }
        // Ruby keeps per-user gems in a folder for each Ruby version.
        for gems in [".local/share/gem/ruby", ".gem/ruby"] {
            if let Ok(versions) = std::fs::read_dir(home.join(gems)) {
                dirs.extend(versions.flatten().map(|version| version.path().join("bin")));
            }
        }
    }
    #[cfg(not(windows))]
    dirs.push(PathBuf::from("/usr/local/go/bin"));
    // LLVM's installer (for clangd and lldb-dap) doesn't always add itself to PATH.
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        dirs.push(PathBuf::from(program_files).join("LLVM").join("bin"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    dirs
}

/// Like `which`, but also looks in the usual per-user tool folders. Searches the user's own PATH, not the
/// one an AppImage starts VoxBase with.
pub fn find_program(program: &str) -> Option<PathBuf> {
    let path_var = appimage::user_path().unwrap_or_default();
    let cwd = std::env::current_dir().ok()?;
    if let Ok(path) = which::which_in(program, Some(&path_var), &cwd) {
        return Some(path);
    }
    let mut paths: Vec<PathBuf> = tool_dirs();
    paths.extend(std::env::split_paths(&path_var));
    let joined = std::env::join_paths(paths).ok()?;
    which::which_in(program, Some(joined), cwd).ok()
}

/// What to change in the environment of every program the editor starts: the user's own environment rather
/// than an AppImage's, and a PATH that also has the tool folders, so a command finds the same `rustup` or
/// `pyright` that the editor's checks found.
pub fn child_env() -> Vec<(String, Option<String>)> {
    let mut changes: Vec<(String, Option<String>)> =
        appimage::changes().iter().filter(|(key, _)| key != "PATH").cloned().collect();
    let mut paths: Vec<PathBuf> = std::env::split_paths(&appimage::user_path().unwrap_or_default()).collect();
    for dir in tool_dirs() {
        if dir.is_dir() && !paths.contains(&dir) {
            paths.push(dir);
        }
    }
    if let Ok(path) = std::env::join_paths(paths) {
        changes.push(("PATH".into(), Some(path.to_string_lossy().into_owned())));
    }
    changes
}

/// Gives a command the environment from `child_env`.
pub fn user_env(cmd: &mut Command) -> &mut Command {
    for (key, value) in child_env() {
        match value {
            Some(value) => cmd.env(key, value),
            None => cmd.env_remove(key),
        };
    }
    cmd
}

/// Re-reads PATH from the registry (user + machine), so tools an installer just added are found without
/// restarting VoxBase. Child processes inherit it too. Linux has nothing to re-read.
pub fn refresh_path() {
    #[cfg(windows)]
    {
        let read = |key: &str| -> Option<String> {
            let out = Command::new("reg")
                .args(["query", key, "/v", "Path"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .ok()?;
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            let line = text.lines().find(|line| line.trim_start().starts_with("Path"))?.to_string();
            let value = line.split_once("REG_")?.1.split_once(' ')?.1.trim().to_string();
            Some(expand_env(&value))
        };
        let machine = read(r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment");
        let user = read(r"HKCU\Environment");
        let current = std::env::var("PATH").unwrap_or_default();
        let mut seen = std::collections::HashSet::new();
        let merged: Vec<String> = [current, machine.unwrap_or_default(), user.unwrap_or_default()]
            .iter()
            .flat_map(|paths| paths.split(';').map(str::to_string).collect::<Vec<_>>())
            .filter(|path| !path.trim().is_empty() && seen.insert(path.to_lowercase()))
            .collect();
        // SAFETY: only this command changes the environment, and only after an install the user started.
        unsafe { std::env::set_var("PATH", merged.join(";")) };
    }
}

#[cfg(windows)]
fn expand_env(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let name = &after[..end];
                out.push_str(&std::env::var(name).unwrap_or_else(|_| format!("%{name}%")));
                rest = &after[end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Opens a link or a file in the desktop's default app, through xdg-open or whichever launcher is installed,
/// with the user's own environment: with an AppImage's, the browser or file manager may not start.
pub fn open_with_desktop(target: &str) -> Result<()> {
    for mut launcher in open::commands(target) {
        #[cfg(windows)]
        launcher.creation_flags(CREATE_NO_WINDOW);
        let started = user_env(&mut launcher).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        // The first launcher that exists does the opening; trying the next after a failure could open it twice.
        if let Ok(mut child) = started {
            std::thread::spawn(move || child.wait());
            return Ok(());
        }
    }
    bail!("Couldn't find an app to open {target}")
}

#[derive(Serialize)]
struct InstallOutput {
    id: u32,
    line: String,
}

#[derive(Serialize)]
struct InstallExit {
    id: u32,
    code: Option<i32>,
}

/// Streams a pipe line by line, keeping lines that aren't valid UTF-8 (some tools print in the console's
/// code page) rather than stopping at them.
fn stream_lines(pipe: impl std::io::Read, mut on_line: impl FnMut(String)) {
    use std::io::BufRead;
    let mut reader = std::io::BufReader::new(pipe);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf);
                on_line(line.trim_end_matches(['\r', '\n']).to_string());
            }
        }
    }
}

/// Command lines started by `run`, by the id the window gave them, with their process ids so they can be
/// stopped.
#[derive(Default)]
pub struct Commands {
    running: Arc<Mutex<HashMap<u32, u32>>>,
}

impl Commands {
    /// Runs a command line (an install such as `npm install --global pyright`) through the system shell in
    /// `cwd`, streaming its output as `editor-install-output` events and finishing with
    /// `editor-install-exit`. Only ever called from something the user did.
    pub fn run(&self, ctx: &Arc<Ctx>, id: u32, command_line: &str, cwd: Option<&str>) -> Result<()> {
        #[cfg(windows)]
        let mut cmd = {
            let mut shell = Command::new("cmd");
            // Verbatim: Rust's argument quoting escapes quotes as \", which cmd.exe doesn't understand.
            // With /s, cmd strips the outer quotes and runs the rest exactly as written.
            shell.arg("/d").arg("/s").arg("/c").raw_arg(format!("\"{command_line}\"")).creation_flags(CREATE_NO_WINDOW);
            shell
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut shell = Command::new("sh");
            // Its own process group, so stopping it stops everything it started too.
            shell.arg("-c").arg(command_line).process_group(0);
            shell
        };
        if let Some(dir) = cwd {
            cmd.current_dir(dir);
        }
        user_env(&mut cmd);
        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("Couldn't run {command_line}"))?;
        let stdout = child.stdout.take().context("The command has no output to read")?;
        let stderr = child.stderr.take().context("The command has no error output to read")?;
        lock(&self.running).insert(id, child.id());

        let errors = ctx.clone();
        let err_thread = std::thread::spawn(move || {
            stream_lines(stderr, |line| errors.emit("editor-install-output", InstallOutput { id, line }));
        });
        let ctx = ctx.clone();
        let running = self.running.clone();
        std::thread::spawn(move || {
            stream_lines(stdout, |line| ctx.emit("editor-install-output", InstallOutput { id, line }));
            _ = err_thread.join();
            let code = child.wait().ok().and_then(|status| status.code());
            lock(&running).remove(&id);
            ctx.emit("editor-install-exit", InstallExit { id, code });
        });
        Ok(())
    }

    /// Stops a command started by `run`, with everything it started.
    pub fn kill(&self, id: u32) -> Result<()> {
        let Some(pid) = lock(&self.running).get(&id).copied() else { return Ok(()) };
        #[cfg(windows)]
        let mut stop = {
            let mut taskkill = Command::new("taskkill");
            taskkill.args(["/PID", &pid.to_string(), "/T", "/F"]).creation_flags(CREATE_NO_WINDOW);
            taskkill
        };
        #[cfg(not(windows))]
        let mut stop = {
            let mut kill = Command::new("kill");
            kill.args(["-TERM", "--", &format!("-{pid}")]);
            kill
        };
        stop.output().map(|_| ()).map_err(|error| anyhow!("Couldn't stop the command: {error}"))
    }
}

fn lock(running: &Mutex<HashMap<u32, u32>>) -> std::sync::MutexGuard<'_, HashMap<u32, u32>> {
    running.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

const MAX_LOG_BYTES: u64 = 1_000_000;

/// Appends a line to `voxbase.log` in `dir` (`~/.whisk/logs`, beside Whisk's own log), starting afresh
/// (keeping the previous file as `voxbase.old.log`) once it passes 1 MB.
pub fn append_log(dir: &Path, line: &str) -> Result<()> {
    use std::io::Write;
    let path = dir.join("voxbase.log");
    if std::fs::metadata(&path).map(|meta| meta.len() > MAX_LOG_BYTES).unwrap_or(false) {
        _ = std::fs::rename(&path, dir.join("voxbase.old.log"));
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .with_context(|| format!("Can't open {}", path.display()))?;
    writeln!(file, "{line}").with_context(|| format!("Can't write to {}", path.display()))
}

/// Terminal apps to try on Linux, with the arguments that go before the program to run.
#[cfg(not(windows))]
const TERMINALS: &[(&str, &[&str])] = &[
    ("x-terminal-emulator", &["-e"]),
    ("kitty", &[]),
    ("ghostty", &["-e"]),
    ("alacritty", &["-e"]),
    ("foot", &[]),
    ("wezterm", &["start", "--"]),
    ("gnome-terminal", &["--"]),
    ("konsole", &["-e"]),
    ("xfce4-terminal", &["-x"]),
    ("xterm", &["-e"]),
];

/// $TERMINAL if it's set, else the first of the usual terminal apps that's installed.
#[cfg(not(windows))]
fn terminal_app() -> Option<(String, Vec<&'static str>)> {
    let before = |path: &str| {
        let name = Path::new(path).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        TERMINALS.iter().find(|(app, _)| *app == name).map(|(_, before)| before.to_vec()).unwrap_or_else(|| vec!["-e"])
    };
    if let Some(terminal) = std::env::var("TERMINAL").ok().filter(|terminal| !terminal.is_empty()) {
        let args = before(&terminal);
        return Some((terminal, args));
    }
    TERMINALS
        .iter()
        .find(|(app, _)| find_program(app).is_some())
        .map(|(app, before)| (app.to_string(), before.to_vec()))
}

/// Opens a new terminal window in `cwd` running `args` (program first). Prefers Windows Terminal, falling
/// back to a plain console. On Linux, $TERMINAL or the first terminal app found.
pub fn open_in_terminal(cwd: &str, args: &[String]) -> Result<()> {
    if args.is_empty() {
        bail!("There is nothing to run in the terminal");
    }
    #[cfg(windows)]
    {
        let mut cmd = if which::which("wt").is_ok() {
            let mut terminal = Command::new("wt");
            terminal.arg("-d").arg(cwd).args(args);
            terminal
        } else {
            let mut console = Command::new("cmd");
            console.args(["/c", "start", "", "/D"]).arg(cwd).args(["cmd", "/k"]).args(args);
            console
        };
        cmd.current_dir(cwd).creation_flags(CREATE_NO_WINDOW);
        cmd.spawn().map(|_| ()).context("Couldn't open a terminal window")
    }
    #[cfg(not(windows))]
    {
        let (terminal, before) =
            terminal_app().context("Couldn't find a terminal app. Set $TERMINAL to the one you use.")?;
        // Apps started from a launcher may not have the shell's PATH, so the terminal gets the full path.
        let program =
            find_program(&args[0]).map(|path| path.to_string_lossy().into_owned()).unwrap_or_else(|| args[0].clone());
        let mut cmd = Command::new(&terminal);
        user_env(&mut cmd)
            .args(before)
            .arg(program)
            .args(&args[1..])
            .current_dir(cwd)
            .spawn()
            .map(|_| ())
            .with_context(|| format!("Couldn't open {terminal}"))
    }
}

/// Writes a temporary file and returns where it is. Windows gives each user their own temp folder; Linux's
/// /tmp is shared by everyone on the machine, so there the files go in `~/.whisk/tmp` instead.
pub fn write_temp(name: &str, content: &str) -> Result<String> {
    let safe: String =
        name.chars().map(|c| if c.is_alphanumeric() || c == '.' || c == '-' { c } else { '_' }).collect();
    let dir = if cfg!(windows) { std::env::temp_dir().join("whisk") } else { super::whisk::home()?.join("tmp") };
    std::fs::create_dir_all(&dir).with_context(|| format!("Can't create {}", dir.display()))?;
    let path = dir.join(safe);
    std::fs::write(&path, content).with_context(|| format!("Can't write {}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Where a file that ships with VoxBase lives (the Unity package, the Unity debugger): the bundle's
/// `resources` folder, which sits beside the program on Windows and under `lib` in a Linux package or an
/// AppImage. A development build reads them from the source tree.
pub fn bundled_path(name: &str) -> Result<String> {
    let exe = std::env::current_exe().context("Can't tell where VoxBase is installed")?;
    let beside = exe.parent().context("Can't tell where VoxBase is installed")?;
    let mut places = vec![beside.join("resources")];
    if let Some(prefix) = beside.parent() {
        places.extend(["VoxBase", "voxbase"].map(|product| prefix.join("lib").join(product).join("resources")));
    }
    if cfg!(debug_assertions) {
        places.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"));
    }
    let found = places.iter().map(|place| place.join(name)).find(|path| path.exists());
    let path = found.unwrap_or_else(|| places[0].join(name));
    Ok(path.to_string_lossy().trim_start_matches(r"\\?\").to_string())
}

/// Deletes one file (not folders). A file that's already gone is fine.
pub fn remove_file(path: &str) -> Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(error).with_context(|| format!("Can't delete {path}"))
        }
        _ => Ok(()),
    }
}

/// Copies a folder and everything in it, replacing what's at `to`.
pub fn copy_dir(from: &str, to: &str) -> Result<()> {
    fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            let target = to.join(entry.file_name());
            if entry.file_type()?.is_dir() {
                copy(&entry.path(), &target)?;
            } else {
                std::fs::copy(entry.path(), target)?;
            }
        }
        Ok(())
    }
    copy(Path::new(from), Path::new(to)).with_context(|| format!("Can't copy {from} to {to}"))
}

/// Writes where this copy of VoxBase is to `~/.whisk/voxbase-install-path`, for a Unity package that knows
/// about VoxBase. Whisk's own `~/.whisk/install-path` is left alone, so the Whisk package keeps finding
/// Whisk. Development builds don't record themselves, and on Windows an installer's registry key does this.
pub fn record_install_path() {
    if cfg!(windows) || cfg!(debug_assertions) {
        return;
    }
    let exe = std::env::var_os("APPIMAGE").map(PathBuf::from).or_else(|| std::env::current_exe().ok());
    let (Some(exe), Ok(dir)) = (exe, super::whisk::home()) else { return };
    _ = std::fs::create_dir_all(&dir);
    _ = std::fs::write(dir.join("voxbase-install-path"), exe.to_string_lossy().as_bytes());
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FileArg {
    pub path: String,
    /// 1-based; 0 when not given.
    pub line: u32,
    pub col: u32,
}

/// What VoxBase was asked to open on its command line.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct OpenArgs {
    pub folder: Option<String>,
    pub files: Vec<FileArg>,
}

/// Splits `F:\Game\Player.cs:42:7` into the path and its line and column. Drive letters are colons too, so
/// only trailing numbers count.
fn split_position(arg: &str) -> (&str, u32, u32) {
    let mut rest = arg;
    let mut numbers = Vec::new();
    while numbers.len() < 2 {
        match rest.rsplit_once(':') {
            Some((head, tail)) if !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) && head.len() > 1 => {
                numbers.push(tail.parse().unwrap_or(0));
                rest = head;
            }
            _ => break,
        }
    }
    match numbers.as_slice() {
        [line] => (rest, *line, 0),
        [col, line] => (rest, *line, *col),
        _ => (arg, 0, 0),
    }
}

/// `voxbase <folder> [file[:line[:col]]…]` opens the folder, then the files, like `code .` does. Relative
/// paths are taken from `cwd`; options (`--bridge`) and anything that isn't there are skipped.
pub fn parse_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> OpenArgs {
    let mut folder = None;
    let mut files = Vec::new();
    for arg in args {
        if arg.starts_with("--") {
            continue;
        }
        let (raw, line, col) = split_position(&arg);
        let path = cwd.join(raw);
        let Ok(full) = std::fs::canonicalize(&path) else { continue };
        // canonicalize() returns Windows long-path form (`\\?\F:\…`); editors and language servers want `F:\…`.
        let full = full.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        if path.is_dir() && folder.is_none() {
            folder = Some(full);
        } else if path.is_file() {
            files.push(FileArg { path: full, line, col });
        }
    }
    OpenArgs { folder, files }
}

#[cfg(test)]
mod tests {
    use super::{FileArg, parse_args, split_position, stream_lines};

    #[test]
    fn keeps_lines_that_are_not_utf8() {
        let mut lines = Vec::new();
        stream_lines(&b"one\r\ntw\xffo\nthree"[..], |line| lines.push(line));
        assert_eq!(lines, ["one", "tw\u{fffd}o", "three"]);
    }

    #[test]
    fn reads_line_and_column_after_a_path() {
        assert_eq!(split_position(r"F:\Game\Player.cs:42:7"), (r"F:\Game\Player.cs", 42, 7));
        assert_eq!(split_position(r"F:\Game\Player.cs:42"), (r"F:\Game\Player.cs", 42, 0));
        assert_eq!(split_position(r"F:\Game\Player.cs"), (r"F:\Game\Player.cs", 0, 0));
        assert_eq!(split_position(r"F:\Game"), (r"F:\Game", 0, 0));
        assert_eq!(split_position("src/main.rs:3"), ("src/main.rs", 3, 0));
    }

    #[test]
    fn opens_a_folder_and_the_files_in_it() {
        let dir = std::env::temp_dir().join(format!("voxbase-editor-args-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src").join("main.rs"), "fn main() {}").unwrap();
        let real = std::fs::canonicalize(&dir).unwrap();
        let args = ["--bridge", ".", "src/main.rs:3:9", "missing.rs:1"].map(String::from);
        let parsed = parse_args(args, &dir);
        assert_eq!(parsed.folder.as_deref(), Some(real.to_string_lossy().trim_start_matches(r"\\?\")));
        let file = real.join("src").join("main.rs").to_string_lossy().trim_start_matches(r"\\?\").to_string();
        assert_eq!(parsed.files, [FileArg { path: file, line: 3, col: 9 }]);
        _ = std::fs::remove_dir_all(dir);
    }
}
