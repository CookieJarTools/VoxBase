//! What every part of VoxBase shares, and the one door the window calls through.
//!
//! The window asks for `issues.create`, `git.status` and so on: the part before the first dot picks a module,
//! and the module's `dispatch` handles the rest. Anything that happens later (output from a terminal, new
//! mail) goes back as an event through [`Ctx::emit`].

use std::path::PathBuf;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use voxbase_core::Db;
use voxbase_core::notes::Key;

type Sink = Box<dyn Fn(&str, &Value) + Send + Sync>;

/// Shared by every module.
pub struct Ctx {
    /// The issues and the notes.
    pub db: Db,
    /// VoxBase's own folder; a module keeps its files in a folder of its own inside it.
    pub home: PathBuf,
    /// The locked notes' key while they are open. They start closed each time VoxBase starts.
    notes_key: Mutex<Option<Key>>,
    /// The window's handle where the system needs one to show a prompt over; 0 for none.
    window: AtomicIsize,
    sinks: Mutex<Vec<Sink>>,
}

impl Ctx {
    /// Sends an event to the window. Safe to call from any thread.
    pub fn emit(&self, event: &str, payload: impl Serialize) {
        let Ok(payload) = serde_json::to_value(payload) else { return };
        for sink in self.sinks.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).iter() {
            sink(event, &payload);
        }
    }

    pub fn notes_key(&self) -> Option<Key> {
        *self.notes_key.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Opens the locked notes with their key, or closes them again with `None`.
    pub fn set_notes_key(&self, key: Option<Key>) {
        let mut held = self.notes_key.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(old) = held.as_mut() {
            old.fill(0);
        }
        *held = key;
    }

    pub fn window(&self) -> Option<isize> {
        Some(self.window.load(Ordering::Relaxed)).filter(|handle| *handle != 0)
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn set_window(&self, handle: isize) {
        self.window.store(handle, Ordering::Relaxed);
    }

    pub fn add_sink(&self, sink: impl Fn(&str, &Value) + Send + Sync + 'static) {
        self.sinks.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(Box::new(sink));
    }
}

pub struct Backend {
    pub ctx: Arc<Ctx>,
    launcher: crate::launcher::State,
    git: crate::git::State,
    editor: crate::editor::State,
    mail: crate::mail::State,
}

impl Backend {
    pub fn new() -> Result<Self> {
        let home = voxbase_core::paths::home()?;
        let db = Db::open(&home.join("voxbase.db"))?;
        // Pictures taken out of notes are kept until now, so undoing the edit could bring them back.
        if let Err(error) = db.prune_note_images(None) {
            eprintln!("notes: couldn't tidy away unused pictures: {error:#}");
        }
        let ctx = Arc::new(Ctx { db, home, notes_key: Mutex::new(None), window: AtomicIsize::new(0), sinks: Mutex::new(Vec::new()) });
        Ok(Self {
            launcher: crate::launcher::State::new(&ctx)?,
            git: crate::git::State::new(&ctx)?,
            editor: crate::editor::State::new(&ctx)?,
            mail: crate::mail::State::new(&ctx)?,
            ctx,
        })
    }

    /// Runs one command. This blocks, so the window calls it off its own thread.
    pub fn dispatch(&self, command: &str, args: Value) -> Result<Value> {
        let (module, name) = command.split_once('.').with_context(|| format!("`{command}` names no module"))?;
        match module {
            "issues" => crate::issues::dispatch(&self.ctx, name, args),
            "notes" => crate::notes::dispatch(&self.ctx, name, args),
            "links" => crate::links::dispatch(&self.ctx, name, args),
            "launcher" => crate::launcher::dispatch(&self.ctx, &self.launcher, name, args),
            "git" => crate::git::dispatch(&self.ctx, &self.git, name, args),
            "editor" => crate::editor::dispatch(&self.ctx, &self.editor, name, args),
            "mail" => crate::mail::dispatch(&self.ctx, &self.mail, name, args),
            _ => bail!("there is no `{module}` module"),
        }
    }
}

/// Reads a command's arguments into the struct it expects.
pub fn args<T: DeserializeOwned>(args: Value) -> Result<T> {
    serde_json::from_value(args).context("the arguments don't fit this command")
}

/// Turns a command's result into what goes back to the window.
pub fn reply(value: impl Serialize) -> Result<Value> {
    Ok(serde_json::to_value(value)?)
}

/// For a command that has nothing to return.
pub fn done() -> Result<Value> {
    Ok(Value::Null)
}

/// The reply to a command no module knows.
pub fn unknown(module: &str, command: &str) -> Result<Value> {
    bail!("`{module}` has no `{command}` command")
}
