//! The notes' commands; the work is in `voxbase_core::notes`.

use std::sync::Arc;

use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::Deserialize;
use serde_json::{Value, json};
use voxbase_auth::Method;
use voxbase_auth::vault;
use voxbase_core::Db;
use voxbase_core::notes::{Key, NotePatch};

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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewImage {
    note_id: i64,
    mime: String,
    /// The picture's bytes, in base64.
    data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CopyImages {
    note_id: i64,
    ids: Vec<i64>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Unlock {
    /// The account's password, where VoxBase is the one asking for it.
    password: Option<String>,
}

/// What the locked notes' key is filed under in the system keyring.
const KEY_NAME: &str = "notes-key";

/// The key the locked notes are encrypted with, made the first time one is needed. A key is only ever
/// made while nothing is encrypted yet: a missing key is never papered over with a new one that can't
/// open what the old one locked.
fn notes_key(db: &Db) -> Result<Key> {
    match vault::load(KEY_NAME)? {
        Some(key) => {
            ensure!(
                db.notes_key_fits(&key)?,
                "Your locked notes were encrypted with a different key from the one in the system keyring, so they can't be opened on this computer."
            );
            Ok(key)
        }
        None => {
            ensure!(
                !db.has_sealed_notes()?,
                "The key for your locked notes is missing from the system keyring, so they can't be opened. Restoring the keyring brings them back."
            );
            vault::create(KEY_NAME)
        }
    }
}

pub fn dispatch(ctx: &Arc<Ctx>, command: &str, value: Value) -> Result<Value> {
    let db = &ctx.db;
    // The locked notes' key while they are open. The core leaves their text out of every answer without it.
    let key = ctx.notes_key();
    let key = key.as_ref();
    match command {
        "library" => reply(db.notes_library(key)?),
        "get" => reply(db.note(args::<Id>(value)?.id, key)?),
        "byTitle" => reply(db.note_by_title(&args::<Title>(value)?.title, key)?),
        "lockState" => reply(json!({ "open": key.is_some(), "method": voxbase_auth::method().map(Method::as_str) })),
        // Asks the system whether the person here is the one signed in, and opens the locked notes if so.
        "unlock" => {
            let passed = match voxbase_auth::method() {
                Some(Method::Prompt) => voxbase_auth::confirm("Unlock your locked notes in VoxBase", ctx.window())?,
                Some(Method::Password) => voxbase_auth::check_password(&args::<Unlock>(value)?.password.unwrap_or_default())?,
                None => bail!("VoxBase can't check the system password on this system, so notes can't be locked here"),
            };
            if passed {
                let key = notes_key(db)?;
                // Notes locked before locked notes were encrypted are encrypted now.
                db.seal_locked_notes(&key)?;
                // Their pictures that were taken out while they were last open go now; see `prune_note_images`.
                db.prune_note_images(Some(&key))?;
                ctx.set_notes_key(Some(key));
            }
            reply(passed)
        }
        "lock" => {
            ctx.set_notes_key(None);
            done()
        }
        "create" => {
            let note: NewNote = args(value)?;
            reply(db.create_note(&note.title, &note.folder, &note.body)?)
        }
        "update" => {
            let change: Change = args(value)?;
            reply(db.update_note(change.id, change.patch, key)?)
        }
        "delete" => {
            let id = args::<Id>(value)?.id;
            db.delete_note(id, key.is_some())?;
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
        "addImage" => {
            let image: NewImage = args(value)?;
            let data = BASE64.decode(image.data).context("that picture didn't arrive whole")?;
            reply(db.add_note_image(image.note_id, &image.mime, &data, key)?)
        }
        "image" => {
            let image = db.note_image(args::<Id>(value)?.id, key)?;
            reply(json!({ "mime": image.mime, "data": BASE64.encode(image.data) }))
        }
        "copyImages" => {
            let copy: CopyImages = args(value)?;
            reply(db.copy_note_images(copy.note_id, &copy.ids, key)?)
        }
        "search" => reply(db.search_notes(&args::<Query>(value)?.query, key)?),
        "mentioning" => reply(db.notes_mentioning(&args::<Query>(value)?.query, key)?),
        _ => unknown("notes", command),
    }
}
