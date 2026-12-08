//! Pictures pasted into notes. Each belongs to one note, whose text shows it as `![](image:12)`, and a
//! locked note's pictures are encrypted along with its text.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use anyhow::{Context, Result, ensure};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};

use crate::db::{Db, now};
use crate::notes::{Key, LOCKED, load, scrub, seal_bytes, unseal_bytes};

pub(crate) const SCHEMA: &str = "
-- A picture pasted into a note. While the note is locked `data` is encrypted with the notes' key and
-- `sealed` is set.
CREATE TABLE note_images (
    id INTEGER PRIMARY KEY,
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    sealed INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL
);
CREATE INDEX note_images_by_note ON note_images(note_id);
";

/// The largest picture a note takes.
pub const MAX_BYTES: usize = 25 * 1024 * 1024;

/// The kinds of picture the window shows.
const KINDS: &[&str] =
    &["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/svg+xml"];

const MISSING: &str = "That picture is no longer in VoxBase.";

/// `![shown text](image:12)`.
pub(crate) static IMAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"!\[[^\]\n]*\]\(image:(\d+)\)").expect("a valid pattern"));

pub struct Image {
    pub mime: String,
    pub data: Vec<u8>,
}

/// The pictures a note's text shows.
fn shown(body: &str) -> BTreeSet<i64> {
    IMAGE.captures_iter(body).filter_map(|found| found[1].parse().ok()).collect()
}

/// What a picture's encryption binds in: its id, marked so it can't be confused with a note's.
fn bound(id: i64) -> Vec<u8> {
    [b"image:".as_slice(), &id.to_le_bytes()].concat()
}

fn note_locked(connection: &Connection, note: i64) -> Result<bool> {
    connection
        .query_row("SELECT locked FROM notes WHERE id = ?1", [note], |row| row.get(0))
        .optional()?
        .context("that note no longer exists")
}

/// Stores a picture for `note`, encrypted if the note is locked. The row is made empty first: its id is
/// bound into the encryption, and the picture itself never touches the file in the clear.
fn insert(connection: &Connection, note: i64, mime: &str, data: &[u8], key: Option<&Key>) -> Result<i64> {
    let locked = note_locked(connection, note)?;
    ensure!(!locked || key.is_some(), LOCKED);
    connection.execute(
        "INSERT INTO note_images (note_id, mime, data, sealed, created) VALUES (?1, ?2, x'', ?3, ?4)",
        params![note, mime, locked, now()],
    )?;
    let id = connection.last_insert_rowid();
    let data = match key.filter(|_| locked) {
        Some(key) => seal_bytes(key, &bound(id), data)?,
        None => data.to_vec(),
    };
    connection.execute("UPDATE note_images SET data = ?2 WHERE id = ?1", params![id, data])?;
    Ok(id)
}

fn read(connection: &Connection, id: i64, key: Option<&Key>) -> Result<(i64, Image)> {
    let (note, mime, data, sealed): (i64, String, Vec<u8>, bool) = connection
        .query_row("SELECT note_id, mime, data, sealed FROM note_images WHERE id = ?1", [id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .optional()?
        .context(MISSING)?;
    let data = if sealed { unseal_bytes(key.context(LOCKED)?, &bound(id), &data)? } else { data };
    Ok((note, Image { mime, data }))
}

/// Encrypts a note's pictures as it is locked (`seal`), or opens them again as it is unlocked.
pub(crate) fn reseal(connection: &Connection, note: i64, key: &Key, seal: bool) -> Result<()> {
    let waiting: Vec<(i64, Vec<u8>)> = connection
        .prepare("SELECT id, data FROM note_images WHERE note_id = ?1 AND sealed = ?2")?
        .query_map(params![note, !seal], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, data) in waiting {
        let data = if seal { seal_bytes(key, &bound(id), &data)? } else { unseal_bytes(key, &bound(id), &data)? };
        connection.execute("UPDATE note_images SET data = ?2, sealed = ?3 WHERE id = ?1", params![id, data, seal])?;
    }
    Ok(())
}

impl Db {
    /// Keeps a picture for `note` and returns the id its text shows it by.
    pub fn add_note_image(&self, note: i64, mime: &str, data: &[u8], key: Option<&Key>) -> Result<i64> {
        ensure!(KINDS.contains(&mime), "VoxBase can't show that kind of picture ({mime}).");
        ensure!(!data.is_empty(), "That picture is empty.");
        ensure!(data.len() <= MAX_BYTES, "That picture is over {} MB, too big for a note.", MAX_BYTES / 1024 / 1024);
        insert(&self.lock(), note, mime, data, key)
    }

    /// A picture, opened if its note is locked.
    pub fn note_image(&self, id: i64, key: Option<&Key>) -> Result<Image> {
        Ok(read(&self.lock(), id, key)?.1)
    }

    /// Gives `note` its own copy of each of these pictures that belongs to another note, as when text with
    /// pictures is pasted from one note into another. Returns `(old id, new id)` for each copy made; a
    /// picture that is gone, or locked away, is left as it is.
    pub fn copy_note_images(&self, note: i64, ids: &[i64], key: Option<&Key>) -> Result<Vec<(i64, i64)>> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let mut copies = Vec::new();
        for &id in ids {
            let Ok((owner, image)) = read(&transaction, id, key) else { continue };
            if owner != note {
                copies.push((id, insert(&transaction, note, &image.mime, &image.data, key)?));
            }
        }
        transaction.commit()?;
        Ok(copies)
    }

    /// Lets go of the pictures no note shows any more. Without the key this tidies the open notes, which
    /// VoxBase does as it starts, before an edit could be undone into them; with it, the locked notes, as
    /// they are unlocked. Returns how many went.
    pub fn prune_note_images(&self, key: Option<&Key>) -> Result<usize> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let notes: Vec<i64> = transaction
            .prepare("SELECT DISTINCT note_id FROM note_images JOIN notes ON notes.id = note_id WHERE locked = ?1")?
            .query_map([key.is_some()], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut gone = 0;
        for note in notes {
            // A note that won't open with this key keeps everything.
            let Ok(opened) = load(&transaction, note, key) else { continue };
            let keep = shown(&opened.body);
            let ids: Vec<i64> = transaction
                .prepare("SELECT id FROM note_images WHERE note_id = ?1")?
                .query_map([note], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            for id in ids.into_iter().filter(|id| !keep.contains(id)) {
                gone += transaction.execute("DELETE FROM note_images WHERE id = ?1", [id])?;
            }
        }
        transaction.commit()?;
        if gone > 0 && key.is_some() {
            scrub(&connection)?;
        }
        Ok(gone)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::NotePatch;

    const KEY: Key = [7; 32];

    fn body(text: String) -> NotePatch {
        NotePatch { body: Some(text), ..NotePatch::default() }
    }

    #[test]
    fn a_picture_is_kept_while_its_note_shows_it() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("Board", "", "").unwrap().meta.id;
        let first = db.add_note_image(note, "image/png", b"first", None).unwrap();
        let second = db.add_note_image(note, "image/png", b"second", None).unwrap();
        db.update_note(note, body(format!("![](image:{first}) ![](image:{second})")), None).unwrap();
        assert_eq!(db.note(note, None).unwrap().meta.excerpt, "2 images");

        db.update_note(note, body(format!("just the one ![a cat](image:{second})")), None).unwrap();
        assert_eq!(db.prune_note_images(None).unwrap(), 1);
        assert!(db.note_image(first, None).is_err());
        assert_eq!(db.note_image(second, None).unwrap().data, b"second");
    }

    #[test]
    fn only_pictures_are_taken() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("Board", "", "").unwrap().meta.id;
        assert!(db.add_note_image(note, "text/html", b"<script>", None).is_err());
        assert!(db.add_note_image(note, "image/png", &vec![0; MAX_BYTES + 1], None).is_err());
        assert!(db.add_note_image(note + 1, "image/png", b"x", None).is_err());
    }

    #[test]
    fn pasting_into_another_note_copies_the_picture_and_deleting_a_note_takes_its_pictures() {
        let db = Db::in_memory().unwrap();
        let from = db.create_note("From", "", "").unwrap().meta.id;
        let to = db.create_note("To", "", "").unwrap().meta.id;
        let image = db.add_note_image(from, "image/jpeg", b"photo", None).unwrap();

        assert!(db.copy_note_images(from, &[image], None).unwrap().is_empty());
        let copies = db.copy_note_images(to, &[image, 999], None).unwrap();
        assert_eq!(copies.len(), 1);
        let (old, new) = copies[0];
        assert_eq!(old, image);
        assert_eq!(db.note_image(new, None).unwrap().mime, "image/jpeg");

        db.delete_note(from, false).unwrap();
        assert!(db.note_image(image, None).is_err());
        assert_eq!(db.note_image(new, None).unwrap().data, b"photo");
    }

    #[test]
    fn a_locked_notes_pictures_are_not_in_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(&folder.path().join("voxbase.db")).unwrap();
        let note = db.create_note("Secret", "", "").unwrap().meta.id;
        let before = db.add_note_image(note, "image/png", b"zanzibar-picture", None).unwrap();
        db.update_note(note, body(format!("![](image:{before})")), None).unwrap();
        db.update_note(note, NotePatch { locked: Some(true), ..NotePatch::default() }, Some(&KEY)).unwrap();
        let after = db.add_note_image(note, "image/png", b"quokka-picture", Some(&KEY)).unwrap();

        let on_disk = |word: &str| {
            std::fs::read_dir(folder.path()).unwrap().any(|entry| {
                let bytes = std::fs::read(entry.unwrap().path()).unwrap();
                bytes.windows(word.len()).any(|window| window == word.as_bytes())
            })
        };
        assert!(!on_disk("zanzibar-picture") && !on_disk("quokka-picture"));
        assert!(db.note_image(before, None).is_err());
        assert!(db.add_note_image(note, "image/png", b"more", None).is_err());
        assert_eq!(db.note_image(after, Some(&KEY)).unwrap().data, b"quokka-picture");

        // Without the key a locked note keeps its pictures; with it, the ones its text doesn't show go.
        assert_eq!(db.prune_note_images(None).unwrap(), 0);
        assert_eq!(db.prune_note_images(Some(&KEY)).unwrap(), 1);

        db.update_note(note, NotePatch { locked: Some(false), ..NotePatch::default() }, Some(&KEY)).unwrap();
        assert_eq!(db.note_image(before, None).unwrap().data, b"zanzibar-picture");
    }
}
