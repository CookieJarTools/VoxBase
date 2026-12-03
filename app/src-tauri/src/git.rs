//! The git module's back end. It runs the system `git` (and `gh`) for the window, keeps a log of what it ran,
//! and stores the module's settings. The git logic itself (parsers, the graph layout, what to run when) is in
//! the front end under `app/src/modules/git`, so this file stays small.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::backend::{Ctx, args, done, reply, unknown};

mod settings;
mod terminal;

/// How many commands the log remembers.
const MAX_LOG: usize = 500;
const MAX_RECENT: usize = 12;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ExecArgs {
    /// The folder to run in. Empty means VoxBase's own working folder.
    #[serde(default)]
    cwd: String,
    args: Vec<String>,
    /// Written to the command's standard input, which is then closed.
    #[serde(default)]
    input: Option<String>,
    #[serde(default)]
    env: Option<HashMap<String, String>>,
    /// A probe whose failure means nothing to the user: keep it out of the log.
    #[serde(default)]
    silent: bool,
    /// `git` (the default) or `gh`.
    #[serde(default)]
    program: Option<String>,
}

#[derive(Serialize, Debug)]
struct Output {
    code: i32,
    stdout: String,
    stderr: String,
}

#[derive(Serialize, Clone, Debug)]
struct OpLogEntry {
    id: u64,
    command: String,
    cwd: String,
    code: i32,
    ok: bool,
    ms: u64,
    /// When it finished, in milliseconds since 1970.
    at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    stderr: Option<String>,
}

/// One update from a command run with `--progress`, such as `Receiving objects:  45% (1234/2741), 1.2 MiB`.
#[derive(Serialize, Debug, PartialEq)]
struct Progress {
    phase: String,
    percent: u32,
    current: u64,
    total: u64,
    /// What follows the counts, such as the transfer rate.
    detail: Option<String>,
    done: bool,
}

#[derive(Deserialize)]
struct FileArgs {
    /// The folder the file is in: a repository, or its `.git` folder.
    repo: String,
    /// The path inside it.
    file: String,
    #[serde(default)]
    content: String,
}

#[derive(Deserialize)]
struct Paths {
    paths: Vec<String>,
}

#[derive(Deserialize)]
struct Patch {
    patch: Map<String, Value>,
}

#[derive(Deserialize)]
struct Recent {
    path: String,
    name: String,
}

#[derive(Deserialize)]
struct RebaseArgs {
    cwd: String,
    /// The commit the replayed ones sit on. Without it the rebase starts at the root commit.
    #[serde(default)]
    base: Option<String>,
    /// The todo list git would otherwise open an editor on.
    todo: String,
}

#[derive(Deserialize)]
struct OnePath {
    path: String,
}

type Emit<'a> = dyn Fn(&str, Value) + 'a;

/// Runs commands and remembers them.
#[derive(Default)]
struct Runner {
    log: Mutex<VecDeque<OpLogEntry>>,
    next_id: AtomicU64,
    /// A PATH to run commands with, once an installer has added to the system's after VoxBase started.
    path: Mutex<Option<String>>,
}

/// What the module keeps between commands.
pub struct State {
    runner: Runner,
    settings: settings::Store,
    /// Where the module keeps its own files.
    folder: PathBuf,
}

impl State {
    pub fn new(ctx: &Arc<Ctx>) -> Result<Self> {
        let folder = ctx.home.join("git");
        Ok(Self { runner: Runner::default(), settings: settings::Store::new(&folder), folder })
    }
}

pub fn dispatch(ctx: &Arc<Ctx>, state: &State, command: &str, value: Value) -> Result<Value> {
    let emit = |event: &str, payload: Value| ctx.emit(event, payload);
    match command {
        "available" => {
            let request = ExecArgs { args: vec!["--version".into()], silent: true, ..Default::default() };
            let output = state.runner.exec(&request, &emit)?;
            if output.code != 0 {
                bail!("Git isn't installed, or isn't on the PATH. Install it and start VoxBase again.");
            }
            let version = output.stdout.trim().trim_start_matches("git version ").to_string();
            reply(json!({ "version": version }))
        }
        "exec" => reply(state.runner.exec(&args(value)?, &emit)?),
        "stream" => reply(state.runner.stream(&args(value)?, &emit)?),
        "oplog" => reply(state.runner.entries()),
        "exists" => {
            let request: Paths = args(value)?;
            reply(request.paths.iter().map(|path| Path::new(path).exists()).collect::<Vec<_>>())
        }
        "readFile" => {
            let request: FileArgs = args(value)?;
            // A file that isn't there reads as nothing, which is what its callers want to know.
            reply(fs::read(inside(&request.repo, &request.file)?).ok().map(|bytes| lossy(&bytes)))
        }
        "writeFile" => {
            let request: FileArgs = args(value)?;
            let path = inside(&request.repo, &request.file)?;
            fs::write(&path, request.content).with_context(|| format!("{} couldn't be written", path.display()))?;
            done()
        }
        "dirState" => {
            let request: OnePath = args(value)?;
            let path = Path::new(&request.path);
            let empty = fs::read_dir(path).map(|mut entries| entries.next().is_none()).unwrap_or(true);
            reply(json!({ "exists": path.exists(), "empty": empty }))
        }
        "rebase" => {
            let request: RebaseArgs = args(value)?;
            reply(state.runner.rebase(&state.folder, &request, &emit)?)
        }
        "ghLogin" => {
            terminal::gh_login()?;
            reply(true)
        }
        "ghInstall" => {
            let present = |path: Option<&str>| state.runner.has_gh(path);
            if let Some(path) = terminal::gh_install(&present)? {
                *state.runner.path.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(path);
            }
            reply(true)
        }
        "settingsGet" => {
            let (settings, store) = state.settings.load();
            reply(json!({ "settings": settings, "store": store }))
        }
        "settingsInfo" => reply(state.settings.info()),
        "settingsSet" => {
            let request: Patch = args(value)?;
            reply(state.settings.update(|settings| settings.extend(request.patch))?)
        }
        "addRecent" => {
            let request: Recent = args(value)?;
            let mut recent = Value::Null;
            let store = state.settings.update(|settings| {
                recent = add_recent(settings.get("recentRepos"), &request.path, &request.name);
                settings.insert("recentRepos".into(), recent.clone());
                settings.insert("lastRepo".into(), Value::String(request.path.clone()));
            })?;
            reply(json!({ "recent": recent, "store": store }))
        }
        _ => unknown("git", command),
    }
}

impl Runner {
    /// Runs a command to its end. A command that fails is still an answer: only a request this module
    /// refuses to run is an error.
    fn exec(&self, request: &ExecArgs, emit: &Emit) -> Result<Output> {
        let started = Instant::now();
        let mut command = self.command_for(request)?;
        command.stdin(if request.input.is_some() { Stdio::piped() } else { Stdio::null() });
        let output = match command.spawn() {
            Err(error) => not_started(request, &error),
            Ok(mut child) => {
                let stdin = child.stdin.take();
                // Feed the input from another thread, so a command that fills its output pipe before it
                // has read everything can't leave both sides waiting.
                let finished = std::thread::scope(|scope| {
                    if let (Some(mut stdin), Some(input)) = (stdin, request.input.as_deref()) {
                        scope.spawn(move || {
                            let _ = stdin.write_all(input.as_bytes());
                        });
                    }
                    child.wait_with_output()
                });
                match finished {
                    Ok(output) => Output {
                        code: output.status.code().unwrap_or(1),
                        stdout: lossy(&output.stdout),
                        stderr: lossy(&output.stderr),
                    },
                    Err(error) => not_started(request, &error),
                }
            }
        };
        if !request.silent {
            self.record(request, &output, started, emit);
        }
        Ok(output)
    }

    /// Like [`Runner::exec`], for commands run with `--progress`: each new phase or percentage goes out
    /// as a `git-progress` event while the command runs, and `null` follows once it has ended.
    fn stream(&self, request: &ExecArgs, emit: &Emit) -> Result<Output> {
        let started = Instant::now();
        let mut command = self.command_for(request)?;
        command.stdin(Stdio::null());
        let title = title_of(request);
        let output = match command.spawn() {
            Err(error) => not_started(request, &error),
            Ok(mut child) => {
                let mut stdout = child.stdout.take();
                let stderr = child.stderr.take();
                let (stdout, stderr) = std::thread::scope(|scope| {
                    let reader = scope.spawn(|| {
                        let mut bytes = Vec::new();
                        if let Some(pipe) = stdout.as_mut() {
                            let _ = pipe.read_to_end(&mut bytes);
                        }
                        bytes
                    });
                    let mut last = None;
                    let stderr = stderr.map_or_else(Vec::new, |pipe| {
                        pump_progress(pipe, |progress| {
                            // Git repaints a line many times a second; one event per visible change is enough.
                            let key = (progress.phase.clone(), progress.percent);
                            if last.as_ref() != Some(&key) {
                                last = Some(key);
                                let mut payload = serde_json::to_value(&progress).unwrap_or_default();
                                payload["command"] = Value::String(title.clone());
                                emit("git-progress", payload);
                            }
                        })
                    });
                    (reader.join().unwrap_or_default(), stderr)
                });
                let code = child.wait().ok().and_then(|status| status.code()).unwrap_or(1);
                Output { code, stdout: lossy(&stdout), stderr: lossy(&stderr) }
            }
        };
        emit("git-progress", Value::Null);
        self.record(request, &output, started, emit);
        Ok(output)
    }

    fn record(&self, request: &ExecArgs, output: &Output, started: Instant, emit: &Emit) {
        let stderr = output.stderr.trim();
        let entry = OpLogEntry {
            id: self.next_id.fetch_add(1, Ordering::Relaxed) + 1,
            command: title_of(request),
            cwd: request.cwd.clone(),
            code: output.code,
            ok: output.code == 0,
            ms: started.elapsed().as_millis() as u64,
            at: SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64),
            stderr: (!stderr.is_empty()).then(|| stderr.to_string()),
        };
        {
            let mut log = self.log.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            log.push_back(entry.clone());
            while log.len() > MAX_LOG {
                log.pop_front();
            }
        }
        emit("git-oplog", serde_json::to_value(entry).unwrap_or_default());
    }

    fn entries(&self) -> Vec<OpLogEntry> {
        self.log.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).iter().cloned().collect()
    }

    fn command_for(&self, request: &ExecArgs) -> Result<Command> {
        let mut command = command_for(request)?;
        if let Some(path) = self.path.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_deref() {
            command.env("PATH", path);
        }
        Ok(command)
    }

    /// Runs `git rebase -i` with a todo list made beforehand. Git asks its "sequence editor" to edit the
    /// list it wrote; the editor here copies ours over it, so no window opens. `core.editor=true` does the
    /// same for the messages of squashed commits.
    fn rebase(&self, folder: &Path, request: &RebaseArgs, emit: &Emit) -> Result<Output> {
        fs::create_dir_all(folder).with_context(|| format!("the folder {} couldn't be created", folder.display()))?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let todo = folder.join(format!("rebase-todo-{}-{id}.txt", std::process::id()));
        fs::write(&todo, &request.todo).context("the rebase plan couldn't be written")?;
        let mut args: Vec<String> = ["-c", "core.editor=true", "rebase", "-i"].map(String::from).into();
        args.push(request.base.clone().unwrap_or_else(|| "--root".into()));
        let exec = ExecArgs {
            cwd: request.cwd.clone(),
            args,
            env: Some(HashMap::from([("GIT_SEQUENCE_EDITOR".to_string(), sequence_editor(&todo))])),
            ..Default::default()
        };
        let output = self.exec(&exec, emit);
        let _ = fs::remove_file(&todo);
        output
    }

    /// Whether the GitHub CLI can be run, optionally with another PATH than this process's.
    fn has_gh(&self, path: Option<&str>) -> bool {
        let Ok(mut command) = self.command_for(&ExecArgs { program: Some("gh".into()), ..Default::default() }) else {
            return false;
        };
        if let Some(path) = path {
            command.env("PATH", path);
        }
        command.arg("--version").stdin(Stdio::null()).output().is_ok_and(|output| output.status.success())
    }
}

/// The command git runs as `<command> <its todo file>` to "edit" the list: copy `todo` over it. Git starts
/// editors through `sh` on every system (on Windows, the one that comes with Git, which has `cp`), so the
/// path is quoted for a POSIX shell and given forward slashes, which Windows accepts too.
fn sequence_editor(todo: &Path) -> String {
    let path = todo.to_string_lossy().replace('\\', "/");
    format!("cp '{}'", path.replace('\'', "'\\''"))
}

fn program_of(request: &ExecArgs) -> Result<&'static str> {
    match request.program.as_deref() {
        None | Some("git") => Ok("git"),
        Some("gh") => Ok("gh"),
        Some(other) => bail!("The git module runs `git` and `gh`, not `{other}`."),
    }
}

fn title_of(request: &ExecArgs) -> String {
    let program = request.program.as_deref().unwrap_or("git");
    format!("{program} {}", request.args.join(" "))
}

/// The command, given its arguments one by one: no shell reads them.
fn command_for(request: &ExecArgs) -> Result<Command> {
    let mut command = Command::new(program_of(request)?);
    crate::editor::system::user_env(&mut command);
    command.args(&request.args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if !request.cwd.is_empty() {
        command.current_dir(&request.cwd);
    }
    // There is no terminal to ask for a password in: fail instead of waiting for ever. Credential helpers
    // and askpass programs still work. The front end reads git's messages, so they have to be in English.
    command.env("GIT_TERMINAL_PROMPT", "0").env("LANGUAGE", "en");
    if let Some(env) = &request.env {
        command.envs(env);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: without it every call flashes a console.
        command.creation_flags(0x0800_0000);
    }
    Ok(command)
}

/// The result for a command that never ran, worded for the person reading it.
fn not_started(request: &ExecArgs, error: &std::io::Error) -> Output {
    let program = request.program.as_deref().unwrap_or("git");
    let stderr = if !request.cwd.is_empty() && !Path::new(&request.cwd).is_dir() {
        format!("The folder {} doesn't exist.", request.cwd)
    } else if error.kind() == ErrorKind::NotFound {
        format!("`{program}` isn't installed, or isn't on the PATH.")
    } else {
        format!("`{program}` couldn't be started: {error}")
    };
    Output { code: 127, stdout: String::new(), stderr }
}

fn lossy(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// Reads a command's error output to its end and returns all of it, handing each progress update to
/// `on_progress` as it arrives. Git separates updates with carriage returns, so both those and newlines
/// end a line.
fn pump_progress(mut pipe: impl Read, mut on_progress: impl FnMut(Progress)) -> Vec<u8> {
    let mut all = Vec::new();
    let mut pending: Vec<u8> = Vec::new();
    let mut buffer = [0u8; 4096];
    loop {
        let count = match pipe.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        all.extend_from_slice(&buffer[..count]);
        pending.extend_from_slice(&buffer[..count]);
        while let Some(end) = pending.iter().position(|byte| matches!(byte, b'\r' | b'\n')) {
            let line: Vec<u8> = pending.drain(..=end).collect();
            if let Some(progress) = parse_progress(&String::from_utf8_lossy(&line)) {
                on_progress(progress);
            }
        }
    }
    if let Some(progress) = parse_progress(&String::from_utf8_lossy(&pending)) {
        on_progress(progress);
    }
    all
}

/// Reads one line of `--progress` output, or returns `None` when the line is something else.
fn parse_progress(raw: &str) -> Option<Progress> {
    let line = raw.trim();
    let unprefixed = line.strip_prefix("remote:").map(str::trim_start);
    unprefixed.and_then(progress_of).or_else(|| progress_of(line))
}

/// `<phase>: <percent>% (<current>/<total>)[, <detail>]`
fn progress_of(line: &str) -> Option<Progress> {
    let (phase, rest) = line.split_once(':')?;
    if !phase.starts_with(|c: char| c.is_ascii_alphabetic())
        || !phase.chars().all(|c| c.is_ascii_alphabetic() || c == ' ')
    {
        return None;
    }
    let (percent, rest) = number(after_space(rest)?)?;
    let rest = after_space(rest.strip_prefix('%')?)?.strip_prefix('(')?;
    let (current, rest) = number(rest)?;
    let (total, rest) = number(rest.strip_prefix('/')?)?;
    let rest = rest.strip_prefix(')')?.trim();
    let mut detail = match rest.strip_prefix(',') {
        Some(detail) => detail.trim(),
        None if rest.is_empty() => "",
        None => return None,
    };
    let finished = detail.strip_suffix("done.").or_else(|| detail.strip_suffix("done")).map(str::trim_end);
    let done = match finished {
        Some(before) if before.is_empty() || before.ends_with(',') => {
            detail = before.trim_end_matches(',').trim_end();
            true
        }
        _ => false,
    };
    Some(Progress {
        phase: phase.trim().to_string(),
        percent: u32::try_from(percent).ok()?,
        current,
        total,
        detail: (!detail.is_empty()).then(|| detail.to_string()),
        done,
    })
}

/// The text after at least one space.
fn after_space(text: &str) -> Option<&str> {
    let trimmed = text.trim_start();
    (trimmed.len() < text.len()).then_some(trimmed)
}

/// The digits `text` starts with, and what follows them.
fn number(text: &str) -> Option<(u64, &str)> {
    let end = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
    Some((text[..end].parse().ok()?, &text[end..]))
}

/// A path inside a folder. The file name comes from the window, so it may not climb out of the folder.
fn inside(folder: &str, file: &str) -> Result<PathBuf> {
    let relative = Path::new(file);
    let stays = relative.components().all(|part| matches!(part, Component::Normal(_) | Component::CurDir));
    if file.is_empty() || !stays {
        bail!("`{file}` isn't a path inside {folder}");
    }
    Ok(Path::new(folder).join(relative))
}

/// The recent repositories with this one moved to the front.
fn add_recent(current: Option<&Value>, path: &str, name: &str) -> Value {
    let opened_at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64);
    let mut recent = vec![json!({ "path": path, "name": name, "openedAt": opened_at })];
    let others = current.and_then(Value::as_array).into_iter().flatten();
    recent.extend(others.filter(|repo| repo["path"] != path).take(MAX_RECENT - 1).cloned());
    Value::Array(recent)
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::io::Cursor;

    use super::*;

    /// A folder under the system's temporary one, removed when the test ends.
    pub(super) struct TempDir(pub PathBuf);

    impl TempDir {
        pub fn new(name: &str) -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let unique = format!("voxbase-git-{name}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
            let path = std::env::temp_dir().join(unique);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn request(cwd: &str, args: &[&str]) -> ExecArgs {
        ExecArgs { cwd: cwd.into(), args: args.iter().map(|arg| arg.to_string()).collect(), ..Default::default() }
    }

    fn quiet(_: &str, _: Value) {}

    /// A repository with one commit.
    fn repo_with_commit(runner: &Runner, name: &str) -> TempDir {
        let dir = TempDir::new(name);
        let cwd = dir.path();
        assert_eq!(runner.exec(&request(&cwd, &["init", "-q", "-b", "main"]), &quiet).unwrap().code, 0);
        fs::write(dir.0.join("a.txt"), "one\n").unwrap();
        assert_eq!(runner.exec(&request(&cwd, &["add", "-A"]), &quiet).unwrap().code, 0);
        let identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
        let commit =
            runner.exec(&request(&cwd, &[&identity[..], &["commit", "-qm", "first"]].concat()), &quiet).unwrap();
        assert_eq!(commit.code, 0, "{}", commit.stderr);
        dir
    }

    fn progress(phase: &str, percent: u32, current: u64, total: u64, detail: Option<&str>, done: bool) -> Progress {
        Progress { phase: phase.into(), percent, current, total, detail: detail.map(str::to_string), done }
    }

    #[test]
    fn parses_progress_lines() {
        assert_eq!(
            parse_progress("Updating files:  52% (451/867)"),
            Some(progress("Updating files", 52, 451, 867, None, false))
        );
        assert_eq!(
            parse_progress("Receiving objects:  45% (1234/2741), 1.20 MiB | 500.00 KiB/s"),
            Some(progress("Receiving objects", 45, 1234, 2741, Some("1.20 MiB | 500.00 KiB/s"), false))
        );
        assert_eq!(
            parse_progress("Receiving objects: 100% (2741/2741), 5.32 MiB | 2.11 MiB/s, done."),
            Some(progress("Receiving objects", 100, 2741, 2741, Some("5.32 MiB | 2.11 MiB/s"), true))
        );
        assert_eq!(
            parse_progress("Resolving deltas: 100% (123/123), done."),
            Some(progress("Resolving deltas", 100, 123, 123, None, true))
        );
        assert_eq!(
            parse_progress("remote: Counting objects:  50% (5/10)\r"),
            Some(progress("Counting objects", 50, 5, 10, None, false))
        );
        assert_eq!(
            parse_progress("Filtering content:  62% (10/16), 10.04 MiB | 227.00 KiB/s"),
            Some(progress("Filtering content", 62, 10, 16, Some("10.04 MiB | 227.00 KiB/s"), false))
        );
    }

    #[test]
    fn ignores_lines_that_are_not_progress() {
        for line in [
            "",
            "fatal: repository not found",
            "Enumerating objects: 50, done.",
            "To github.com:me/repo.git",
            "Receiving objects:45% (1/2)",
            "Receiving objects: 45% (1/2) and more",
            "2 files: 45% (1/2)",
        ] {
            assert_eq!(parse_progress(line), None, "{line}");
        }
    }

    #[test]
    fn pumps_progress_split_by_carriage_returns() {
        // The reader hands the text over a few bytes at a time, as a pipe would.
        struct Trickle(Cursor<Vec<u8>>);
        impl Read for Trickle {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                let size = buffer.len().min(7);
                self.0.read(&mut buffer[..size])
            }
        }
        let text = "remote: Counting objects:  50% (5/10)\rremote: Counting objects: 100% (10/10), done.\nFrom origin\nReceiving objects:  10% (1/10)";
        let mut seen = Vec::new();
        let all = pump_progress(Trickle(Cursor::new(text.as_bytes().to_vec())), |progress| seen.push(progress));
        assert_eq!(all, text.as_bytes());
        assert_eq!(seen.iter().map(|progress| progress.percent).collect::<Vec<_>>(), [50, 100, 10]);
        assert_eq!(seen[2].phase, "Receiving objects");
    }

    #[test]
    fn a_failing_command_is_a_result_not_an_error() {
        let runner = Runner::default();
        let repo = repo_with_commit(&runner, "fail");
        let output = runner.exec(&request(&repo.path(), &["rev-parse", "--verify", "no-such-branch"]), &quiet).unwrap();
        assert_ne!(output.code, 0);
        assert!(output.stderr.contains("fatal"), "{}", output.stderr);

        let log = runner.entries();
        let last = log.last().unwrap();
        assert_eq!(last.command, "git rev-parse --verify no-such-branch");
        assert!(!last.ok);
        assert!(last.stderr.as_deref().unwrap_or_default().contains("fatal"));
    }

    #[test]
    fn passes_standard_input_and_environment() {
        let runner = Runner::default();
        let repo = repo_with_commit(&runner, "stdin");
        let mut hash = request(&repo.path(), &["hash-object", "--stdin"]);
        hash.input = Some("one\n".into());
        let hashed = runner.exec(&hash, &quiet).unwrap();
        let committed = runner.exec(&request(&repo.path(), &["rev-parse", "HEAD:a.txt"]), &quiet).unwrap();
        assert_eq!(hashed.code, 0);
        assert_eq!(hashed.stdout, committed.stdout);

        let mut ident = request(&repo.path(), &["var", "GIT_AUTHOR_IDENT"]);
        ident.env = Some(HashMap::from([
            ("GIT_AUTHOR_NAME".to_string(), "Ada Lovelace".to_string()),
            ("GIT_AUTHOR_EMAIL".to_string(), "ada@example.com".to_string()),
        ]));
        let output = runner.exec(&ident, &quiet).unwrap();
        assert!(output.stdout.starts_with("Ada Lovelace <ada@example.com>"), "{}", output.stdout);
    }

    #[test]
    fn a_missing_folder_and_another_program_are_reported() {
        let runner = Runner::default();
        let output = runner.exec(&request("/no/such/folder/anywhere", &["status"]), &quiet).unwrap();
        assert_eq!(output.code, 127);
        assert!(output.stderr.contains("doesn't exist"), "{}", output.stderr);

        let mut other = request("", &["-c", "true"]);
        other.program = Some("sh".into());
        assert!(runner.exec(&other, &quiet).is_err());
    }

    #[test]
    fn the_log_is_capped_and_sent_as_events() {
        let runner = Runner::default();
        let events = RefCell::new(Vec::new());
        let emit = |event: &str, payload: Value| events.borrow_mut().push((event.to_string(), payload));
        let mut silent = request("", &["--version"]);
        silent.silent = true;
        runner.exec(&silent, &emit).unwrap();
        assert!(runner.entries().is_empty());
        assert!(events.borrow().is_empty());

        for _ in 0..MAX_LOG + 5 {
            let output = Output { code: 0, stdout: String::new(), stderr: String::new() };
            runner.record(&request("", &["--version"]), &output, Instant::now(), &emit);
        }
        let log = runner.entries();
        assert_eq!(log.len(), MAX_LOG);
        assert_eq!(log[0].id, 6);
        assert_eq!(events.borrow().len(), MAX_LOG + 5);
        assert_eq!(events.borrow()[0].0, "git-oplog");
        assert_eq!(events.borrow()[0].1["command"], "git --version");
    }

    #[test]
    fn streaming_ends_with_an_empty_progress_event() {
        let runner = Runner::default();
        let origin = repo_with_commit(&runner, "origin");
        let target = TempDir::new("clone");
        let events = RefCell::new(Vec::new());
        let emit = |event: &str, payload: Value| events.borrow_mut().push((event.to_string(), payload));

        let clone = request(&target.path(), &["clone", "--progress", &origin.path(), "copy"]);
        let output = runner.stream(&clone, &emit).unwrap();
        assert_eq!(output.code, 0, "{}", output.stderr);
        assert!(target.0.join("copy").join("a.txt").exists());

        let events = events.borrow();
        let progress: Vec<_> = events.iter().filter(|(event, _)| event == "git-progress").collect();
        assert_eq!(progress.last().unwrap().1, Value::Null);
        for (_, payload) in &progress[..progress.len() - 1] {
            assert!(payload["command"].as_str().unwrap().starts_with("git clone --progress"));
            assert!(payload["percent"].as_u64().unwrap() <= 100);
        }
        assert_eq!(events.last().unwrap().0, "git-oplog");
    }

    #[test]
    fn files_stay_inside_their_folder() {
        assert_eq!(inside("/repo", "src/main.rs").unwrap(), Path::new("/repo").join("src/main.rs"));
        assert!(inside("/repo", "../outside").is_err());
        assert!(inside("/repo", "/etc/passwd").is_err());
        assert!(inside("/repo", "").is_err());
    }

    #[test]
    fn recent_repositories_are_capped_and_not_repeated() {
        let mut recent = Value::Null;
        for index in 0..MAX_RECENT + 3 {
            recent = add_recent(Some(&recent), &format!("/repo/{index}"), "repo");
        }
        recent = add_recent(Some(&recent), "/repo/5", "repo");
        let list = recent.as_array().unwrap();
        assert_eq!(list.len(), MAX_RECENT);
        assert_eq!(list[0]["path"], "/repo/5");
        assert_eq!(list.iter().filter(|repo| repo["path"] == "/repo/5").count(), 1);
    }

    #[test]
    fn the_sequence_editor_is_quoted_for_a_shell() {
        assert_eq!(sequence_editor(Path::new("/home/me/.voxbase/git/todo.txt")), "cp '/home/me/.voxbase/git/todo.txt'");
        assert_eq!(sequence_editor(Path::new(r"C:\Users\Me\todo.txt")), "cp 'C:/Users/Me/todo.txt'");
        assert_eq!(sequence_editor(Path::new("/tmp/it's here/todo")), r"cp '/tmp/it'\''s here/todo'");
    }

    #[test]
    fn a_rebase_follows_the_todo_it_is_given() {
        let runner = Runner::default();
        let repo = repo_with_commit(&runner, "rebase");
        // A folder with a space and a quote in its name, as a home folder may have.
        let home = TempDir::new("rebase home's");
        let cwd = repo.path();
        let identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
        for name in ["b", "c"] {
            fs::write(repo.0.join(format!("{name}.txt")), name).unwrap();
            assert_eq!(runner.exec(&request(&cwd, &["add", "-A"]), &quiet).unwrap().code, 0);
            let commit =
                runner.exec(&request(&cwd, &[&identity[..], &["commit", "-qm", name]].concat()), &quiet).unwrap();
            assert_eq!(commit.code, 0, "{}", commit.stderr);
        }
        let hash =
            |rev: &str| runner.exec(&request(&cwd, &["rev-parse", rev]), &quiet).unwrap().stdout.trim().to_string();
        let (base, b, c) = (hash("HEAD~2"), hash("HEAD~1"), hash("HEAD"));

        // Swap the last two commits.
        let plan = RebaseArgs { cwd: cwd.clone(), base: Some(base), todo: format!("pick {c}\npick {b}\n") };
        for (key, value) in [("user.name", "Test"), ("user.email", "test@example.com"), ("commit.gpgsign", "false")] {
            assert_eq!(runner.exec(&request(&cwd, &["config", key, value]), &quiet).unwrap().code, 0);
        }
        let output = runner.rebase(&home.0, &plan, &quiet).unwrap();
        assert_eq!(output.code, 0, "{}", output.stderr);
        let log = runner.exec(&request(&cwd, &["log", "--format=%s"]), &quiet).unwrap().stdout;
        assert_eq!(log.lines().collect::<Vec<_>>(), ["b", "c", "first"]);
        assert_eq!(fs::read_dir(&home.0).unwrap().count(), 0, "the todo file is removed afterwards");
    }
}
