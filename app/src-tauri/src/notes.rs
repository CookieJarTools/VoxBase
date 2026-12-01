//! The notes' commands; the work is in `voxbase_core::notes`.

use std::sync::Arc;

use anyhow::Result;
use serde::Deserialize;
use serde_json::Value;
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

pub fn dispatch(ctx: &Arc<Ctx>, command: &str, value: Value) -> Result<Value> {
    let db = &ctx.db;
    match command {
        "library" => reply(db.notes_library()?),
        "get" => reply(db.note(args::<Id>(value)?.id)?),
        "byTitle" => reply(db.note_by_title(&args::<Title>(value)?.title)?),
        "create" => {
            let note: NewNote = args(value)?;
            reply(db.create_note(&note.title, &note.folder, &note.body)?)
        }
        "update" => {
            let change: Change = args(value)?;
            reply(db.update_note(change.id, change.patch)?)
        }
        "delete" => {
            let id = args::<Id>(value)?.id;
            db.delete_note(id)?;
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
        "search" => reply(db.search_notes(&args::<Query>(value)?.query)?),
        "mentioning" => reply(db.notes_mentioning(&args::<Query>(value)?.query)?),
        _ => unknown("notes", command),
    }
}
