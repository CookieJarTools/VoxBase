//! Terminals: each is a real pseudo-terminal (ConPTY on Windows) running a shell or a program, streamed to
//! xterm.js in the window.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result, anyhow};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};

use super::system::{child_env, find_program};
use crate::backend::Ctx;

struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals {
    next_id: AtomicU32,
    ptys: Arc<Mutex<HashMap<u32, Pty>>>,
}

#[derive(Serialize)]
struct PtyOutput {
    id: u32,
    data: String,
}

#[derive(Serialize)]
struct PtyExit {
    id: u32,
    code: Option<u32>,
}

/// What a terminal runs: an interactive shell, a program, or a command line for the shell.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    pub cwd: String,
    #[serde(default)]
    pub program: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub command_line: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    pub cols: u16,
    pub rows: u16,
}

/// PowerShell 7 if it's installed, else Windows PowerShell; $SHELL elsewhere.
fn default_shell() -> String {
    #[cfg(windows)]
    {
        if find_program("pwsh").is_some() {
            return "pwsh.exe".into();
        }
        "powershell.exe".into()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into())
    }
}

fn shell_args(line: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        vec!["-NoLogo".into(), "-NoProfile".into(), "-Command".into(), line.into()]
    }
    #[cfg(not(windows))]
    {
        vec!["-lc".into(), line.into()]
    }
}

/// The longest prefix of `bytes` that is whole UTF-8; the rest waits for the next read.
fn split_utf8(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        Err(_) => bytes.len(),
    }
}

/// Starts a pseudo-terminal. Output goes to `on_output` as it arrives, and `on_exit` gets the exit code once
/// the program has ended.
fn start(
    launch: Launch,
    mut on_output: impl FnMut(String) + Send + 'static,
    on_exit: impl FnOnce(Option<u32>) + Send + 'static,
) -> Result<Pty> {
    let size = PtySize { rows: launch.rows.max(2), cols: launch.cols.max(10), pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).map_err(|error| anyhow!("Couldn't open a terminal: {error}"))?;
    // A command line runs through the shell, so it's written the way you'd type it there.
    let (program, args) = match (launch.program, launch.command_line) {
        (_, Some(line)) => (default_shell(), shell_args(&line)),
        (Some(program), None) => (program, launch.args),
        (None, None) => (default_shell(), launch.args),
    };
    let resolved = find_program(&program).map(|path| path.to_string_lossy().into_owned()).unwrap_or(program.clone());
    let mut cmd = CommandBuilder::new(resolved);
    cmd.args(&args);
    cmd.cwd(&launch.cwd);
    for (key, value) in child_env() {
        match value {
            Some(value) => cmd.env(key, value),
            None => cmd.env_remove(key),
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    for (key, value) in launch.env.unwrap_or_default() {
        cmd.env(key, value);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|error| anyhow!("Couldn't start {program}: {error}"))?;
    drop(pair.slave);

    let mut reader =
        pair.master.try_clone_reader().map_err(|error| anyhow!("Couldn't read from the terminal: {error}"))?;
    let writer = pair.master.take_writer().map_err(|error| anyhow!("Couldn't write to the terminal: {error}"))?;
    let killer = child.clone_killer();

    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    let whole = split_utf8(&pending);
                    if whole == 0 {
                        continue;
                    }
                    on_output(String::from_utf8_lossy(&pending[..whole]).into_owned());
                    pending.drain(..whole);
                }
            }
        }
    });

    // ConPTY doesn't end the output stream when the program exits, so wait on the process itself.
    std::thread::spawn(move || {
        let code = child.wait().ok().map(|status| status.exit_code());
        // Give the reader a moment to pass on the last of the output.
        std::thread::sleep(std::time::Duration::from_millis(120));
        on_exit(code);
    });

    Ok(Pty { master: pair.master, writer, killer })
}

impl Terminals {
    pub fn spawn(&self, ctx: &Arc<Ctx>, launch: Launch) -> Result<u32> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let output = ctx.clone();
        let exit = ctx.clone();
        let ptys = self.ptys.clone();
        let pty = start(
            launch,
            move |data| output.emit("editor-pty-output", PtyOutput { id, data }),
            move |code| {
                // Dropping the terminal closes its pipes.
                ptys.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&id);
                exit.emit("editor-pty-exit", PtyExit { id, code });
            },
        )?;
        self.lock().insert(id, pty);
        Ok(id)
    }

    pub fn write(&self, id: u32, data: &str) -> Result<()> {
        let mut ptys = self.lock();
        let pty = ptys.get_mut(&id).context("That terminal has closed")?;
        pty.writer.write_all(data.as_bytes()).and_then(|_| pty.writer.flush()).context("Couldn't write to the terminal")
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<()> {
        let ptys = self.lock();
        let pty = ptys.get(&id).context("That terminal has closed")?;
        pty.master
            .resize(PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 })
            .map_err(|error| anyhow!("Couldn't resize the terminal: {error}"))
    }

    pub fn kill(&self, id: u32) {
        if let Some(mut pty) = self.lock().remove(&id) {
            _ = pty.killer.kill();
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Pty>> {
        self.ptys.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Drop for Terminals {
    fn drop(&mut self) {
        for (_, mut pty) in self.lock().drain() {
            _ = pty.killer.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Launch, split_utf8, start};
    use std::sync::mpsc;
    use std::time::Duration;

    fn launch(program: Option<&str>, args: &[&str], command_line: Option<&str>) -> Launch {
        Launch {
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
            program: program.map(str::to_string),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            command_line: command_line.map(str::to_string),
            env: None,
            cols: 80,
            rows: 24,
        }
    }

    #[test]
    fn runs_a_command_line_through_the_shell_and_reports_its_exit() {
        let (out_tx, out_rx) = mpsc::channel::<String>();
        let (exit_tx, exit_rx) = mpsc::channel::<Option<u32>>();
        // Means the same in PowerShell and in sh-like shells.
        let launch = launch(None, &[], Some("echo voxbase-pty-ok; exit 3"));
        let mut pty = start(
            launch,
            move |data| drop(out_tx.send(data)),
            move |code| {
                _ = exit_tx.send(code);
            },
        )
        .expect("terminal starts");
        // ConPTY asks where the cursor is before running anything; xterm.js answers in the app.
        let mut output = String::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        let code = loop {
            if let Ok(data) = out_rx.recv_timeout(Duration::from_millis(50)) {
                if data.contains("\x1b[6n") {
                    use std::io::Write;
                    pty.writer.write_all(b"\x1b[1;1R").unwrap();
                }
                output.push_str(&data);
            }
            if let Ok(code) = exit_rx.try_recv() {
                break code;
            }
            assert!(std::time::Instant::now() < deadline, "program didn't exit; output so far: {output:?}");
        };
        output.extend(out_rx.try_iter());
        drop(pty);
        assert!(output.contains("voxbase-pty-ok"), "output was: {output:?}");
        assert_eq!(code, Some(3));
    }

    /// On Linux the program leads its own session, so when it ends the kernel hangs up on everything in its
    /// foreground group too: the vite that `npm run dev` started doesn't outlive Stop.
    #[cfg(unix)]
    #[test]
    fn stopping_ends_what_the_program_started_too() {
        // Anchored, so it matches the sleep itself and not a shell whose command line mentions it.
        let running = || {
            std::process::Command::new("pgrep")
                .args(["-f", "^sleep 9173$"])
                .stdout(std::process::Stdio::null())
                .status()
                .map(|status| status.success())
                .unwrap_or(false)
        };
        let launch = launch(Some("sh"), &["-c", "sleep 9173 & sleep 9183"], None);
        let mut pty = start(launch, |_| {}, |_| {}).expect("terminal starts");
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !running() {
            assert!(std::time::Instant::now() < deadline, "the background sleep never started");
            std::thread::sleep(Duration::from_millis(50));
        }
        _ = pty.killer.kill();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while running() {
            assert!(std::time::Instant::now() < deadline, "the background sleep outlived stop()");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn keeps_a_split_character_for_the_next_read() {
        let pound = "£".as_bytes();
        let mut bytes = b"ab".to_vec();
        bytes.push(pound[0]);
        assert_eq!(split_utf8(&bytes), 2);
        bytes.push(pound[1]);
        assert_eq!(split_utf8(&bytes), 4);
    }
}
