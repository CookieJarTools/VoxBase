//! Runs language servers as child processes and relays their JSON-RPC messages to the window. The window
//! sends bare JSON; this side adds and strips the `Content-Length` framing LSP uses over stdio.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use serde::Serialize;

use super::system::resolve_command;
use crate::backend::Ctx;

struct Server {
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
pub struct Servers {
    running: Mutex<HashMap<u32, Server>>,
    next_id: AtomicU32,
}

#[derive(Serialize)]
struct LspMessage {
    id: u32,
    message: String,
}

#[derive(Serialize)]
struct LspExit {
    id: u32,
}

impl Servers {
    /// Starts a server in `root` and returns the id its messages carry.
    pub fn start(&self, ctx: &Arc<Ctx>, command: &str, args: &[String], root: &str) -> Result<u32> {
        let mut cmd = resolve_command(command, args)?;
        cmd.current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().with_context(|| format!("Couldn't start {command}"))?;

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let stdin = child.stdin.take().context("The language server has no input to write to")?;
        let stdout = child.stdout.take().context("The language server has no output to read")?;
        let stderr = child.stderr.take().context("The language server has no error output to read")?;

        let ctx = ctx.clone();
        std::thread::spawn(move || {
            read_messages(stdout, |message| ctx.emit("editor-lsp-message", LspMessage { id, message }));
            ctx.emit("editor-lsp-exit", LspExit { id });
        });
        // Servers log to stderr; it has to be drained or the pipe fills and the server stalls.
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("[lsp {id}] {line}");
            }
        });

        self.lock().insert(id, Server { child, stdin });
        Ok(id)
    }

    pub fn send(&self, id: u32, message: &str) -> Result<()> {
        let mut servers = self.lock();
        let server = servers.get_mut(&id).context("That language server isn't running")?;
        let framed = format!("Content-Length: {}\r\n\r\n{}", message.len(), message);
        server
            .stdin
            .write_all(framed.as_bytes())
            .and_then(|_| server.stdin.flush())
            .context("The language server stopped listening")
    }

    pub fn stop(&self, id: u32) {
        if let Some(mut server) = self.lock().remove(&id) {
            _ = server.child.kill();
            // Collected off this thread, so a server that is slow to die holds nothing up.
            std::thread::spawn(move || server.child.wait());
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Server>> {
        self.running.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Drop for Servers {
    fn drop(&mut self) {
        for (_, mut server) in self.lock().drain() {
            _ = server.child.kill();
        }
    }
}

fn read_messages(stdout: impl Read, mut emit: impl FnMut(String)) {
    let mut reader = BufReader::new(stdout);
    loop {
        let mut length: Option<usize> = None;
        loop {
            let mut header = String::new();
            match reader.read_line(&mut header) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let header = header.trim();
            if header.is_empty() {
                break;
            }
            if let Some(value) = header.strip_prefix("Content-Length:") {
                length = value.trim().parse().ok();
            }
        }
        let Some(length) = length else { continue };
        let mut body = vec![0u8; length];
        if reader.read_exact(&mut body).is_err() {
            return;
        }
        emit(String::from_utf8_lossy(&body).to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::read_messages;

    #[test]
    fn splits_framed_messages() {
        let stream = "Content-Length: 2\r\n\r\n{}Content-Type: x\r\nContent-Length: 7\r\n\r\n{\"a\":1}Content-Length: 99\r\n\r\n{";
        let mut messages = Vec::new();
        read_messages(stream.as_bytes(), |message| messages.push(message));
        assert_eq!(messages, ["{}", "{\"a\":1}"]);
    }
}
