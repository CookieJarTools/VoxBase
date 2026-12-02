//! The notes' commands; the work is in `voxbase_core::notes`.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use anyhow::{Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use voxbase_auth::Method;
use voxbase_core::notes::NotePatch;

use crate::backend::{Ctx, args, done, reply, unknown};

#[derive(Deserialize)]
struct Id {
    id: i64,
}

#[derive(Deserialize)]
#[serde(default)]
#[derive(Default)]
struct NewNote {
    title: String,
    folder: String,
    body: String,
}

#[derive(Deserialize)]
struct Change {
    id: i64,
    patch: NotePatch,
}

#[derive(Deserialize)]
struct Title {
    title: String,
}

#[derive(Deserialize)]
struct Path {
    path: String,
}

#[derive(Deserialize)]
struct Rename {
    from: String,
    to: String,
}

#[derive(Deserialize)]
struct Query {
    query: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Unlock {
    /// The account's password, where VoxBase is the one asking for it.
    password: Option<String>,
}

pub fn dispatch(ctx: &Arc<Ctx>, command: &str, value: Value) -> Result<Value> {
    let db = &ctx.db;
    // Whether the locked notes are open. The core leaves their text out of every answer until they are.
    let open = ctx.notes_open.load(Ordering::Relaxed);
    match command {
        "library" => reply(db.notes_library(open)?),
        "get" => reply(db.note(args::<Id>(value)?.id, open)?),
        "byTitle" => reply(db.note_by_title(&args::<Title>(value)?.title, open)?),
        "lockState" => reply(json!({ "open": open, "method": voxbase_auth::method().map(Method::as_str) })),
        // Asks the system whether the person here is the one signed in, and opens the locked notes if so.
        "unlock" => {
            let passed = match voxbase_auth::method() {
                Some(Method::Prompt) => voxbase_auth::confirm("Unlock your locked notes in VoxBase", ctx.window())?,
                Some(Method::Password) => voxbase_auth::check_password(&args::<Unlock>(value)?.password.unwrap_or_default())?,
                None => bail!("VoxBase can't check the system password on this system, so notes can't be locked here"),
            };
            if passed {
                ctx.notes_open.store(true, Ordering::Relaxed);
            }
            reply(passed)
        }
        "lock" => {
            ctx.notes_open.store(false, Ordering::Relaxed);
            done()
        }
        "create" => {
            let note: NewNote = args(value)?;
            reply(db.create_note(&note.title, &note.folder, &note.body)?)
        }
        "update" => {
            let change: Change = args(value)?;
            reply(db.update_note(change.id, change.patch, open)?)
        }
        "delete" => {
            let id = args::<Id>(value)?.id;
            db.delete_note(id, open)?;
            db.forget_links(&format!("note:{id}"))?;
            done()
        }
        "createFolder" => reply(db.create_note_folder(&args::<Path>(value)?.path)?),
        "renameFolder" => {
            let rename: Rename = args(value)?;
            reply(db.rename_note_folder(&rename.from, &rename.to)?)
        }
        "deleteFolder" => {
            db.delete_note_folder(&args::<Path>(value)?.path)?;
            done()
        }
        "search" => reply(db.search_notes(&args::<Query>(value)?.query, open)?),
        "mentioning" => reply(db.notes_mentioning(&args::<Query>(value)?.query, open)?),
        _ => unknown("notes", command),
    }
}
