//! The notes: Markdown pages in folders, joined by `[[links]]` and `#tags`, with full-text search.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use anyhow::{Context, Result, anyhow, ensure};
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use regex::{Captures, Regex};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::db::{Db, now};
use crate::note_images;

pub(crate) const SCHEMA: &str = "
CREATE TABLE notes (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    folder TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
);
-- A link names a note by its title alone, so titles are unique across folders.
CREATE UNIQUE INDEX notes_by_title ON notes(title COLLATE NOCASE);
CREATE TABLE note_folders (
    path TEXT PRIMARY KEY
);
CREATE TABLE note_links (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    target TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (note_id, target)
);
CREATE TABLE note_tags (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (note_id, tag)
);
CREATE VIRTUAL TABLE note_search USING fts5(title, body, content='notes', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER notes_search_insert AFTER INSERT ON notes BEGIN
    INSERT INTO note_search (rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER notes_search_delete AFTER DELETE ON notes BEGIN
    INSERT INTO note_search (note_search, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER notes_search_update AFTER UPDATE OF title, body ON notes BEGIN
    INSERT INTO note_search (note_search, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO note_search (rowid, title, body) VALUES (new.id, new.title, new.body);
END;
";

pub(crate) const SCHEMA_2: &str = "
-- A locked note opens only once the system has confirmed who is there. That is a lock on the door, not
-- encryption: the text is still in this file.
ALTER TABLE notes ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
";

pub(crate) const SCHEMA_3: &str = "
-- A locked note's text, encrypted with a key that is kept outside this file. While this is set `body` is
-- empty, and the note has no rows in note_links, note_tags or the search index: all of those come from
-- the text.
ALTER TABLE notes ADD COLUMN sealed BLOB;
";

/// The key locked notes are encrypted with. It is kept in the system keyring, never in the database.
pub type Key = [u8; 32];

/// The first byte of a sealed text, so the way it is encrypted can change later.
const SEALED_V1: u8 = 1;
const NONCE_LEN: usize = 24;
const WRONG_KEY: &str =
    "This note was locked with a different key from the one in your system keyring, so it can't be opened here.";

/// Encrypts a note's text. The note's id is bound in, so one note's text can't be passed off as another's.
fn seal(key: &Key, id: i64, body: &str) -> Result<Vec<u8>> {
    seal_bytes(key, &id.to_le_bytes(), body.as_bytes())
}

fn unseal(key: &Key, id: i64, sealed: &[u8]) -> Result<String> {
    String::from_utf8(unseal_bytes(key, &id.to_le_bytes(), sealed)?).map_err(|_| anyhow!(WRONG_KEY))
}

/// Encrypts `bytes`, binding in `bound` so what is sealed for one row can't be passed off as another's.
pub(crate) fn seal_bytes(key: &Key, bound: &[u8], bytes: &[u8]) -> Result<Vec<u8>> {
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let text = XChaCha20Poly1305::new(key.into())
        .encrypt(&nonce, Payload { msg: bytes, aad: bound })
        .map_err(|_| anyhow!("the note couldn't be encrypted"))?;
    Ok([&[SEALED_V1][..], nonce.as_slice(), &text].concat())
}

pub(crate) fn unseal_bytes(key: &Key, bound: &[u8], sealed: &[u8]) -> Result<Vec<u8>> {
    ensure!(sealed.len() > NONCE_LEN && sealed[0] == SEALED_V1, "this note was locked by a newer VoxBase");
    let (nonce, text) = sealed[1..].split_at(NONCE_LEN);
    XChaCha20Poly1305::new(key.into())
        .decrypt(XNonce::from_slice(nonce), Payload { msg: text, aad: bound })
        .map_err(|_| anyhow!(WRONG_KEY))
}

/// Every sealed note, opened, as `(id, title, text)`. One that won't open is left out.
fn unsealed(connection: &Connection, key: &Key) -> Result<Vec<(i64, String, String)>> {
    let sealed: Vec<(i64, String, Vec<u8>)> = connection
        .prepare("SELECT id, title, sealed FROM notes WHERE sealed IS NOT NULL ORDER BY updated DESC")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(sealed.into_iter().filter_map(|(id, title, sealed)| Some((id, title, unseal(key, id, &sealed).ok()?))).collect())
}

/// Clears what the text of a note that has just been sealed left behind: the search index is built again
/// without it, and the write-ahead log, which still holds the old pages, is emptied. Freed pages are
/// already zeroed, because the database is opened with `secure_delete`.
pub(crate) fn scrub(connection: &Connection) -> Result<()> {
    connection.execute("INSERT INTO note_search (note_search) VALUES ('rebuild')", [])?;
    connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    Ok(())
}

pub(crate) const LOCKED: &str = "This note is locked. Unlock your notes to open it.";

/// `[[Title]]`, `[[Title#heading]]` and `[[Title|shown text]]`.
static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\]\[|#\n]+)(#[^\]\[|\n]*)?(\|[^\]\[\n]*)?\]\]").expect("a valid pattern"));
static TAG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)(?:^|[\s(])#(\p{L}[\p{L}\p{N}_/-]*)").expect("a valid pattern"));
static CODE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)```.*?(?:```|\z)|`[^`\n]*`").expect("a valid pattern"));

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    pub id: i64,
    pub title: String,
    /// Folder path with `/` between levels; empty for the top level.
    pub folder: String,
    pub pinned: bool,
    /// The note opens only while the locked notes are unlocked. Until then its excerpt, tags and links
    /// are left empty.
    pub locked: bool,
    pub created: i64,
    pub updated: i64,
    pub tags: Vec<String>,
    /// The titles this note links to, whether or not a note by that name exists yet.
    pub links: Vec<String>,
    pub excerpt: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    #[serde(flatten)]
    pub meta: NoteMeta,
    pub body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub notes: Vec<NoteMeta>,
    /// Every folder, including empty ones and the parents of nested ones.
    pub folders: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub id: i64,
    pub title: String,
    /// The matching text, with the match between `\u{1}` and `\u{2}`.
    pub snippet: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotePatch {
    pub title: Option<String>,
    pub body: Option<String>,
    pub folder: Option<String>,
    pub pinned: Option<bool>,
    pub locked: Option<bool>,
}

/// What a body links to and how it is tagged. Code is skipped, as in the rendered page.
fn references(body: &str) -> (BTreeSet<String>, BTreeSet<String>) {
    let prose = CODE.replace_all(body, " ");
    let links =
        LINK.captures_iter(&prose).map(|found| found[1].trim().to_owned()).filter(|title| !title.is_empty()).collect();
    let tags = TAG.captures_iter(&prose).map(|found| found[1].trim_end_matches(['/', '-']).to_lowercase()).collect();
    (links, tags)
}

fn excerpt(body: &str) -> String {
    let mut text = String::new();
    // A note that is only pictures says how many it has.
    let pictures = note_images::IMAGE.find_iter(body).count();
    let words = note_images::IMAGE.replace_all(body, "");
    for line in words.lines() {
        let line = line.trim().trim_start_matches(['#', '>', '-', '*', ' ']);
        if line.is_empty() || line.starts_with("```") {
            continue;
        }
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(line);
        if text.chars().count() >= 160 {
            break;
        }
    }
    match (text.is_empty(), pictures) {
        (true, 1) => "1 image".to_owned(),
        (true, 2..) => format!("{pictures} images"),
        _ => text.chars().take(160).collect(),
    }
}

/// Trims a folder path and drops empty levels: ` a//b/ ` becomes `a/b`.
fn clean_folder(path: &str) -> String {
    path.split('/').map(str::trim).filter(|level| !level.is_empty()).collect::<Vec<_>>().join("/")
}

fn clean_title(title: &str) -> Result<String> {
    let title = title.trim();
    ensure!(!title.is_empty(), "a note needs a title");
    // These would break a `[[link]]` to the note.
    ensure!(!title.contains(['[', ']', '|', '#', '\n']), "a title can't contain [ ] | or #");
    Ok(title.to_owned())
}

fn title_taken(connection: &Connection, title: &str, except: Option<i64>) -> Result<bool> {
    let owner: Option<i64> = connection
        .query_row("SELECT id FROM notes WHERE title = ?1 COLLATE NOCASE", [title], |row| row.get(0))
        .optional()?;
    Ok(owner.is_some_and(|owner| Some(owner) != except))
}

/// `Untitled`, then `Untitled 2`, and so on.
fn free_title(connection: &Connection, base: &str) -> Result<String> {
    if !title_taken(connection, base, None)? {
        return Ok(base.to_owned());
    }
    let mut number = 2;
    loop {
        let title = format!("{base} {number}");
        if !title_taken(connection, &title, None)? {
            return Ok(title);
        }
        number += 1;
    }
}

fn index(connection: &Connection, id: i64, body: &str) -> Result<()> {
    let (links, tags) = references(body);
    connection.execute("DELETE FROM note_links WHERE note_id = ?1", [id])?;
    connection.execute("DELETE FROM note_tags WHERE note_id = ?1", [id])?;
    for link in links {
        connection.execute("INSERT OR IGNORE INTO note_links (note_id, target) VALUES (?1, ?2)", params![id, link])?;
    }
    for tag in tags {
        connection.execute("INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?1, ?2)", params![id, tag])?;
    }
    Ok(())
}

fn add_folder(connection: &Connection, path: &str) -> Result<()> {
    if !path.is_empty() {
        connection.execute("INSERT OR IGNORE INTO note_folders (path) VALUES (?1)", [path])?;
    }
    Ok(())
}

/// Reads a note. Without the key a locked note comes back with only what the list needs: no text,
/// excerpt, tags or links.
pub(crate) fn load(connection: &Connection, id: i64, key: Option<&Key>) -> Result<Note> {
    let (mut meta, mut body, sealed) = connection
        .query_row(
            "SELECT id, title, folder, pinned, created, updated, body, locked, sealed FROM notes WHERE id = ?1",
            [id],
            |row| {
                let meta = NoteMeta {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    folder: row.get(2)?,
                    pinned: row.get(3)?,
                    locked: row.get(7)?,
                    created: row.get(4)?,
                    updated: row.get(5)?,
                    tags: Vec::new(),
                    links: Vec::new(),
                    excerpt: String::new(),
                };
                Ok((meta, row.get::<_, String>(6)?, row.get::<_, Option<Vec<u8>>>(8)?))
            },
        )
        .optional()?
        .context("that note no longer exists")?;
    if meta.locked && key.is_none() {
        return Ok(Note { meta, body: String::new() });
    }
    if let (Some(sealed), Some(key)) = (&sealed, key) {
        body = unseal(key, id, sealed)?;
        // A sealed note's links and tags are nowhere on disk; they are read from its text each time.
        let (links, tags) = references(&body);
        meta.links = links.into_iter().collect();
        meta.tags = tags.into_iter().collect();
    } else {
        meta.links = connection
            .prepare("SELECT target FROM note_links WHERE note_id = ?1 ORDER BY target")?
            .query_map([id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        meta.tags = connection
            .prepare("SELECT tag FROM note_tags WHERE note_id = ?1 ORDER BY tag")?
            .query_map([id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    }
    meta.excerpt = excerpt(&body);
    Ok(Note { meta, body })
}

/// `body` with every `[[old]]` link pointed at `new`, keeping headings and shown text.
fn relink(body: &str, old: &str, new: &str) -> String {
    LINK.replace_all(body, |found: &Captures| {
        if !found[1].trim().eq_ignore_ascii_case(old) {
            return found[0].to_owned();
        }
        let heading = found.get(2).map_or("", |part| part.as_str());
        let shown = found.get(3).map_or("", |part| part.as_str());
        format!("[[{new}{heading}{shown}]]")
    })
    .into_owned()
}

/// Points every `[[old]]` link in other notes at `new`. Sealed notes are only reached with the key; a
/// rename made while they are closed leaves their links as they were.
fn retarget_links(connection: &Connection, old: &str, new: &str, key: Option<&Key>) -> Result<()> {
    let linking: Vec<(i64, String)> = connection
        .prepare(
            "SELECT n.id, n.body FROM notes n JOIN note_links l ON l.note_id = n.id WHERE l.target = ?1 COLLATE NOCASE",
        )?
        .query_map([old], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, body) in linking {
        let rewritten = relink(&body, old, new);
        connection.execute("UPDATE notes SET body = ?2 WHERE id = ?1", params![id, rewritten])?;
        index(connection, id, &rewritten)?;
    }
    let Some(key) = key else { return Ok(()) };
    for (id, _, body) in unsealed(connection, key)? {
        let rewritten = relink(&body, old, new);
        if rewritten != body {
            connection
                .execute("UPDATE notes SET sealed = ?2 WHERE id = ?1", params![id, seal(key, id, &rewritten)?])?;
        }
    }
    Ok(())
}

/// The words of a search, as typed.
fn search_words(text: &str) -> Vec<&str> {
    text.split(|c: char| !c.is_alphanumeric() && c != '_').filter(|word| !word.is_empty()).collect()
}

/// Where `words` turn up in an opened sealed note, as a search hit; `None` unless every word is there.
fn hit_in(id: i64, title: &str, body: &str, words: &[&str]) -> Option<Hit> {
    let patterns: Vec<Regex> =
        words.iter().filter_map(|word| Regex::new(&format!("(?i){}", regex::escape(word))).ok()).collect();
    if patterns.is_empty() || !patterns.iter().all(|pattern| pattern.is_match(title) || pattern.is_match(body)) {
        return None;
    }
    let snippet = match patterns.iter().find_map(|pattern| pattern.find(body)) {
        Some(found) => {
            let mut before: Vec<char> = body[..found.start()].chars().rev().take(40).collect();
            before.reverse();
            let before: String = before.into_iter().collect();
            let after: String = body[found.end()..].chars().take(80).collect();
            format!("{before}\u{1}{}\u{2}{after}", found.as_str()).replace('\n', " ")
        }
        None => excerpt(body),
    };
    Some(Hit { id, title: title.to_owned(), snippet })
}

/// Turns typed words into a query where each must appear, the last one as a prefix.
fn search_query(text: &str) -> Option<String> {
    let words: Vec<String> = search_words(text).into_iter().map(|word| format!("\"{word}\"")).collect();
    (!words.is_empty()).then(|| format!("{}*", words.join(" ")))
}

impl Db {
    /// Everything for the list. Here and below, `key` is the locked notes' key while they are unlocked.
    pub fn notes_library(&self, key: Option<&Key>) -> Result<Library> {
        let connection = self.lock();
        let ids: Vec<i64> = connection
            .prepare("SELECT id FROM notes ORDER BY title COLLATE NOCASE")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut notes = Vec::with_capacity(ids.len());
        for id in ids {
            // A note that won't open with this key still shows, closed.
            let note = load(&connection, id, key).or_else(|_| load(&connection, id, None))?;
            notes.push(note.meta);
        }
        let mut folders: BTreeSet<String> = connection
            .prepare("SELECT path FROM note_folders")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        folders.extend(notes.iter().map(|note| note.folder.clone()).filter(|folder| !folder.is_empty()));
        // A nested folder implies its parents.
        for folder in folders.clone() {
            let mut path = folder.as_str();
            while let Some((parent, _)) = path.rsplit_once('/') {
                folders.insert(parent.to_owned());
                path = parent;
            }
        }
        Ok(Library { notes, folders: folders.into_iter().collect() })
    }

    pub fn note(&self, id: i64, key: Option<&Key>) -> Result<Note> {
        let note = load(&self.lock(), id, key)?;
        ensure!(key.is_some() || !note.meta.locked, LOCKED);
        Ok(note)
    }

    /// The note with this title, if there is one; this is how a `[[link]]` is followed.
    pub fn note_by_title(&self, title: &str, key: Option<&Key>) -> Result<Option<Note>> {
        let connection = self.lock();
        let id: Option<i64> = connection
            .query_row("SELECT id FROM notes WHERE title = ?1 COLLATE NOCASE", [title.trim()], |row| row.get(0))
            .optional()?;
        let note = id.map(|id| load(&connection, id, key)).transpose()?;
        ensure!(key.is_some() || !note.as_ref().is_some_and(|note| note.meta.locked), LOCKED);
        Ok(note)
    }

    /// Creates a note. An empty title becomes `Untitled`, numbered if that is taken.
    pub fn create_note(&self, title: &str, folder: &str, body: &str) -> Result<Note> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let title = if title.trim().is_empty() {
            free_title(&transaction, "Untitled")?
        } else {
            let title = clean_title(title)?;
            ensure!(!title_taken(&transaction, &title, None)?, "there is already a note called {title}");
            title
        };
        let folder = clean_folder(folder);
        let time = now();
        transaction.execute(
            "INSERT INTO notes (title, folder, body, created, updated) VALUES (?1, ?2, ?3, ?4, ?4)",
            params![title, folder, body, time],
        )?;
        let id = transaction.last_insert_rowid();
        index(&transaction, id, body)?;
        add_folder(&transaction, &folder)?;
        let note = load(&transaction, id, None)?;
        transaction.commit()?;
        Ok(note)
    }

    /// Changes a note. Renaming it rewrites the links other notes have to it. A locked note can be renamed,
    /// moved and pinned while closed, but its text and its lock only change with the key. Locking a note
    /// encrypts its text; unlocking it puts the text back in the open.
    pub fn update_note(&self, id: i64, patch: NotePatch, key: Option<&Key>) -> Result<Note> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let before = load(&transaction, id, key)?;
        ensure!(key.is_some() || !before.meta.locked || (patch.body.is_none() && patch.locked.is_none()), LOCKED);
        ensure!(key.is_some() || patch.locked != Some(true), "Unlock your notes before locking one.");
        let mut changed = false;
        if let Some(title) = &patch.title {
            let title = clean_title(title)?;
            if title != before.meta.title {
                ensure!(!title_taken(&transaction, &title, Some(id))?, "there is already a note called {title}");
                transaction.execute("UPDATE notes SET title = ?2 WHERE id = ?1", params![id, title])?;
                retarget_links(&transaction, &before.meta.title, &title, key)?;
                changed = true;
            }
        }
        let locked = patch.locked.unwrap_or(before.meta.locked);
        let body = patch.body.as_ref().filter(|body| **body != before.body);
        let sealing = locked && !before.meta.locked;
        if body.is_some() || locked != before.meta.locked {
            // A rename just above may have rewritten this note's own links, so the text is read again.
            let current = load(&transaction, id, key)?.body;
            let text = body.unwrap_or(&current);
            if locked {
                let key = key.context(LOCKED)?;
                transaction.execute(
                    "UPDATE notes SET body = '', sealed = ?2, locked = 1 WHERE id = ?1",
                    params![id, seal(key, id, text)?],
                )?;
                index(&transaction, id, "")?;
            } else {
                transaction.execute(
                    "UPDATE notes SET body = ?2, sealed = NULL, locked = 0 WHERE id = ?1",
                    params![id, text],
                )?;
                index(&transaction, id, text)?;
            }
            if locked != before.meta.locked {
                note_images::reseal(&transaction, id, key.context(LOCKED)?, locked)?;
            }
            changed |= body.is_some();
        }
        if let Some(folder) = &patch.folder {
            let folder = clean_folder(folder);
            transaction.execute("UPDATE notes SET folder = ?2 WHERE id = ?1", params![id, folder])?;
            add_folder(&transaction, &folder)?;
        }
        if let Some(pinned) = patch.pinned {
            transaction.execute("UPDATE notes SET pinned = ?2 WHERE id = ?1", params![id, pinned])?;
        }
        // Moving, pinning or locking a note isn't an edit, so it keeps its place in "recently edited".
        if changed {
            transaction.execute("UPDATE notes SET updated = ?2 WHERE id = ?1", [id, now()])?;
        }
        let note = load(&transaction, id, key)?;
        transaction.commit()?;
        if sealing {
            scrub(&connection)?;
        }
        Ok(note)
    }

    /// Encrypts the text of every note that was locked before locked notes were encrypted. Returns how many.
    pub fn seal_locked_notes(&self, key: &Key) -> Result<usize> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let waiting: Vec<(i64, String)> = transaction
            .prepare("SELECT id, body FROM notes WHERE locked AND sealed IS NULL")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (id, body) in &waiting {
            transaction
                .execute("UPDATE notes SET body = '', sealed = ?2 WHERE id = ?1", params![id, seal(key, *id, body)?])?;
            index(&transaction, *id, "")?;
            note_images::reseal(&transaction, *id, key, true)?;
        }
        transaction.commit()?;
        if !waiting.is_empty() {
            scrub(&connection)?;
        }
        Ok(waiting.len())
    }

    /// Whether any note is encrypted, which is when losing the key loses something.
    pub fn has_sealed_notes(&self) -> Result<bool> {
        Ok(self
            .lock()
            .query_row("SELECT EXISTS (SELECT 1 FROM notes WHERE sealed IS NOT NULL)", [], |row| row.get(0))?)
    }

    /// Whether `key` opens the encrypted notes. True when there are none.
    pub fn notes_key_fits(&self, key: &Key) -> Result<bool> {
        let connection = self.lock();
        let one: Option<(i64, Vec<u8>)> = connection
            .query_row("SELECT id, sealed FROM notes WHERE sealed IS NOT NULL LIMIT 1", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        Ok(one.is_none_or(|(id, sealed)| unseal(key, id, &sealed).is_ok()))
    }

    pub fn delete_note(&self, id: i64, open: bool) -> Result<()> {
        let connection = self.lock();
        let locked: Option<bool> =
            connection.query_row("SELECT locked FROM notes WHERE id = ?1", [id], |row| row.get(0)).optional()?;
        ensure!(open || locked != Some(true), "This note is locked. Unlock your notes to delete it.");
        connection.execute("DELETE FROM notes WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn create_note_folder(&self, path: &str) -> Result<String> {
        let path = clean_folder(path);
        ensure!(!path.is_empty(), "a folder needs a name");
        add_folder(&self.lock(), &path)?;
        Ok(path)
    }

    /// Renames or moves a folder, taking its notes and the folders inside it along.
    pub fn rename_note_folder(&self, from: &str, to: &str) -> Result<String> {
        let from = clean_folder(from);
        let to = clean_folder(to);
        ensure!(!from.is_empty() && !to.is_empty(), "a folder needs a name");
        ensure!(to != from && !to.starts_with(&format!("{from}/")), "a folder can't be moved into itself");
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        // substr is 1-based: everything after `from` is kept and put behind `to`.
        let tail = from.chars().count() as i64 + 1;
        let inside = format!("{}/%", from.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        transaction.execute(
            "UPDATE notes SET folder = ?2 || substr(folder, ?3) WHERE folder = ?1 OR folder LIKE ?4 ESCAPE '\\'",
            params![from, to, tail, inside],
        )?;
        transaction.execute(
            "UPDATE OR REPLACE note_folders SET path = ?2 || substr(path, ?3) WHERE path = ?1 OR path LIKE ?4 ESCAPE '\\'",
            params![from, to, tail, inside],
        )?;
        add_folder(&transaction, &to)?;
        transaction.commit()?;
        Ok(to)
    }

    /// Removes a folder and the folders inside it. Their notes are kept and move up to the parent folder.
    pub fn delete_note_folder(&self, path: &str) -> Result<()> {
        let path = clean_folder(path);
        ensure!(!path.is_empty(), "a folder needs a name");
        let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
        let inside = format!("{}/%", path.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        transaction.execute(
            "UPDATE notes SET folder = ?2 WHERE folder = ?1 OR folder LIKE ?3 ESCAPE '\\'",
            params![path, parent, inside],
        )?;
        transaction
            .execute("DELETE FROM note_folders WHERE path = ?1 OR path LIKE ?2 ESCAPE '\\'", params![path, inside])?;
        transaction.commit()?;
        Ok(())
    }

    /// The notes whose text contains `text` as a whole word, such as an issue key. Most recently edited first.
    pub fn notes_mentioning(&self, text: &str, key: Option<&Key>) -> Result<Vec<NoteMeta>> {
        if text.trim().is_empty() {
            return Ok(Vec::new());
        }
        let connection = self.lock();
        let mut candidates: Vec<(i64, String)> = connection
            .prepare(
                "SELECT id, body FROM notes WHERE instr(body, ?1) > 0 AND (?2 OR NOT locked) ORDER BY updated DESC",
            )?
            .query_map(params![text, key.is_some()], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        if let Some(key) = key {
            candidates.extend(unsealed(&connection, key)?.into_iter().map(|(id, _, body)| (id, body)));
        }
        // `VOX-12` must not count as a mention inside `VOX-120` or `XVOX-12`.
        let whole = |body: &str| {
            body.match_indices(text).any(|(at, _)| {
                let before = body[..at].chars().next_back();
                let after = body[at + text.len()..].chars().next();
                !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
            })
        };
        candidates
            .into_iter()
            .filter(|(_, body)| whole(body))
            .take(50)
            .map(|(id, _)| Ok(load(&connection, id, key)?.meta))
            .collect()
    }

    /// Full-text search over titles and bodies, best match first. Locked notes are only searched while open.
    pub fn search_notes(&self, text: &str, key: Option<&Key>) -> Result<Vec<Hit>> {
        let Some(query) = search_query(text) else { return Ok(Vec::new()) };
        let connection = self.lock();
        let hits = connection
            .prepare(
                "SELECT rowid, title, snippet(note_search, 1, char(1), char(2), '…', 14) FROM note_search \
                 WHERE note_search MATCH ?1 AND (?2 OR rowid NOT IN (SELECT id FROM notes WHERE locked)) \
                 ORDER BY bm25(note_search, 8.0, 1.0) LIMIT 50",
            )?
            .query_map(params![query, key.is_some()], |row| {
                Ok(Hit { id: row.get(0)?, title: row.get(1)?, snippet: row.get(2)? })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let Some(key) = key else { return Ok(hits) };
        // The index knows a sealed note by its title alone, so their text is searched here, opened.
        let words = search_words(text);
        let opened = unsealed(&connection, key)?;
        let mut hits: Vec<Hit> = hits.into_iter().filter(|hit| !opened.iter().any(|(id, ..)| *id == hit.id)).collect();
        hits.extend(opened.iter().filter_map(|(id, title, body)| hit_in(*id, title, body, &words)));
        Ok(hits)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: Key = [7; 32];

    fn body(text: &str) -> NotePatch {
        NotePatch { body: Some(text.to_owned()), ..NotePatch::default() }
    }

    #[test]
    fn links_and_tags_are_read_from_the_body_but_not_from_code() {
        let db = Db::in_memory().unwrap();
        let text = "See [[Roadmap]] and [[Design Notes#Colour|the colours]]. #Planning #area/ui\n\n```\n[[Hidden]] #nope\n```\nand `[[Also hidden]]`";
        let note = db.create_note("Home", "", text).unwrap();
        assert_eq!(note.meta.links, ["Design Notes", "Roadmap"]);
        assert_eq!(note.meta.tags, ["area/ui", "planning"]);
    }

    #[test]
    fn a_heading_is_not_a_tag() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("Home", "", "# Heading\n\nfoo#bar and a #real one").unwrap();
        assert_eq!(note.meta.tags, ["real"]);
    }

    #[test]
    fn renaming_a_note_rewrites_links_to_it() {
        let db = Db::in_memory().unwrap();
        let target = db.create_note("Roadmap", "", "").unwrap();
        let linking = db.create_note("Home", "", "[[roadmap]], [[Roadmap#Q1|first quarter]] and [[Other]]").unwrap();

        db.update_note(target.meta.id, NotePatch { title: Some("Plan".to_owned()), ..NotePatch::default() }, None)
            .unwrap();

        let after = db.note(linking.meta.id, None).unwrap();
        assert_eq!(after.body, "[[Plan]], [[Plan#Q1|first quarter]] and [[Other]]");
        assert_eq!(after.meta.links, ["Other", "Plan"]);
    }

    #[test]
    fn titles_are_unique_whatever_the_case() {
        let db = Db::in_memory().unwrap();
        let first = db.create_note("Roadmap", "", "").unwrap();
        assert!(db.create_note("roadmap", "elsewhere", "").is_err());
        let second = db.create_note("Other", "", "").unwrap();
        assert!(
            db.update_note(
                second.meta.id,
                NotePatch { title: Some("ROADMAP".to_owned()), ..NotePatch::default() },
                None
            )
            .is_err()
        );
        // A note may change the case of its own title.
        assert!(
            db.update_note(
                first.meta.id,
                NotePatch { title: Some("ROADMAP".to_owned()), ..NotePatch::default() },
                None
            )
            .is_ok()
        );
    }

    #[test]
    fn untitled_notes_are_numbered() {
        let db = Db::in_memory().unwrap();
        assert_eq!(db.create_note("", "", "").unwrap().meta.title, "Untitled");
        assert_eq!(db.create_note("  ", "", "").unwrap().meta.title, "Untitled 2");
        assert_eq!(db.create_note("", "", "").unwrap().meta.title, "Untitled 3");
    }

    #[test]
    fn search_finds_words_in_titles_and_bodies_and_follows_edits() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("Shader ideas", "", "Try a dithered outline pass").unwrap();
        db.create_note("Groceries", "", "milk, eggs").unwrap();

        assert_eq!(db.search_notes("dither", None).unwrap().len(), 1);
        assert_eq!(db.search_notes("shader", None).unwrap()[0].id, note.meta.id);
        assert!(db.search_notes("outline pass", None).unwrap()[0].snippet.contains('\u{1}'));
        assert!(db.search_notes("\"(", None).unwrap().is_empty());

        db.update_note(note.meta.id, body("Nothing here now"), None).unwrap();
        assert!(db.search_notes("dither", None).unwrap().is_empty());
        db.delete_note(note.meta.id, true).unwrap();
        assert!(db.search_notes("shader", None).unwrap().is_empty());
    }

    #[test]
    fn a_mention_is_a_whole_word() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("Plan", "", "Blocked on VOX-12 for now").unwrap();
        db.create_note("Other", "", "VOX-1 and VOX-120 are different issues").unwrap();
        let found: Vec<i64> = db.notes_mentioning("VOX-12", None).unwrap().into_iter().map(|note| note.id).collect();
        assert_eq!(found, [note.meta.id]);
        assert!(db.notes_mentioning("", None).unwrap().is_empty());
    }

    #[test]
    fn folders_include_empty_ones_and_parents() {
        let db = Db::in_memory().unwrap();
        db.create_note("Deep", " projects//voxbase/ ", "").unwrap();
        db.create_note_folder("archive").unwrap();
        assert_eq!(db.notes_library(None).unwrap().folders, ["archive", "projects", "projects/voxbase"]);
    }

    #[test]
    fn renaming_a_folder_takes_what_is_inside_but_not_its_namesakes() {
        let db = Db::in_memory().unwrap();
        let inside = db.create_note("A", "work", "").unwrap();
        let nested = db.create_note("B", "work/deep", "").unwrap();
        let namesake = db.create_note("C", "workshop", "").unwrap();

        db.rename_note_folder("work", "job").unwrap();

        assert_eq!(db.note(inside.meta.id, None).unwrap().meta.folder, "job");
        assert_eq!(db.note(nested.meta.id, None).unwrap().meta.folder, "job/deep");
        assert_eq!(db.note(namesake.meta.id, None).unwrap().meta.folder, "workshop");
        assert_eq!(db.notes_library(None).unwrap().folders, ["job", "job/deep", "workshop"]);
        assert!(db.rename_note_folder("job", "job/inner").is_err());
    }

    #[test]
    fn deleting_a_folder_keeps_its_notes() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("A", "work/deep", "").unwrap();
        db.delete_note_folder("work/deep").unwrap();
        assert_eq!(db.note(note.meta.id, None).unwrap().meta.folder, "work");
        assert_eq!(db.notes_library(None).unwrap().folders, ["work"]);
    }

    #[test]
    fn moving_a_note_does_not_count_as_an_edit() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("A", "", "text").unwrap();
        let moved = db
            .update_note(note.meta.id, NotePatch { folder: Some("work".to_owned()), ..NotePatch::default() }, None)
            .unwrap();
        assert_eq!(moved.meta.updated, note.meta.updated);
    }

    #[test]
    fn a_locked_note_gives_nothing_away_until_it_is_open() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("Secrets", "", "The code is VOX-12 #private [[Vault]]").unwrap();
        let lock = || NotePatch { locked: Some(true), ..NotePatch::default() };
        // Locking needs the key: a note is never sealed with nothing to open it again.
        assert!(db.update_note(note.meta.id, lock(), None).is_err());
        let locked = db.update_note(note.meta.id, lock(), Some(&KEY)).unwrap();
        assert!(locked.meta.locked && locked.body.contains("VOX-12"));
        assert_eq!(locked.meta.updated, note.meta.updated);

        let listed = &db.notes_library(None).unwrap().notes[0];
        assert_eq!(listed.title, "Secrets");
        assert!(listed.excerpt.is_empty() && listed.tags.is_empty() && listed.links.is_empty());
        assert!(db.note(note.meta.id, None).is_err());
        assert!(db.note_by_title("secrets", None).is_err());
        assert!(db.search_notes("code", None).unwrap().is_empty());
        assert!(db.search_notes("secrets", None).unwrap().is_empty());
        assert!(db.notes_mentioning("VOX-12", None).unwrap().is_empty());

        let listed = &db.notes_library(Some(&KEY)).unwrap().notes[0];
        assert_eq!(listed.tags, ["private"]);
        assert_eq!(listed.links, ["Vault"]);
        assert_eq!(db.note(note.meta.id, Some(&KEY)).unwrap().body, "The code is VOX-12 #private [[Vault]]");
        let hits = db.search_notes("the code", Some(&KEY)).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].snippet, "\u{1}The\u{2} code is VOX-12 #private [[Vault]]");
        assert_eq!(db.search_notes("secrets", Some(&KEY)).unwrap().len(), 1);
        assert!(db.search_notes("absent", Some(&KEY)).unwrap().is_empty());
        assert_eq!(db.notes_mentioning("VOX-12", Some(&KEY)).unwrap().len(), 1);
    }

    #[test]
    fn a_closed_locked_note_can_be_moved_but_not_edited_unlocked_or_deleted() {
        let db = Db::in_memory().unwrap();
        let note = db.create_note("Secrets", "", "text").unwrap();
        let id = note.meta.id;
        db.update_note(id, NotePatch { locked: Some(true), ..NotePatch::default() }, Some(&KEY)).unwrap();

        assert!(db.update_note(id, body("replaced"), None).is_err());
        assert!(db.update_note(id, NotePatch { locked: Some(false), ..NotePatch::default() }, None).is_err());
        assert!(db.delete_note(id, false).is_err());
        let moved = db
            .update_note(
                id,
                NotePatch { folder: Some("safe".to_owned()), pinned: Some(true), ..NotePatch::default() },
                None,
            )
            .unwrap();
        assert!(moved.meta.folder == "safe" && moved.meta.pinned && moved.body.is_empty());

        assert_eq!(db.update_note(id, body("replaced"), Some(&KEY)).unwrap().body, "replaced");
        assert_eq!(db.note(id, Some(&KEY)).unwrap().body, "replaced");
        let unlocked =
            db.update_note(id, NotePatch { locked: Some(false), ..NotePatch::default() }, Some(&KEY)).unwrap();
        assert!(!unlocked.meta.locked);
        // Unlocked, it is an ordinary note again: readable and searchable with no key.
        assert_eq!(db.note(id, None).unwrap().body, "replaced");
        assert_eq!(db.search_notes("replaced", None).unwrap().len(), 1);
        db.delete_note(id, false).unwrap();
    }

    #[test]
    fn a_locked_note_is_not_in_the_file_and_the_wrong_key_does_not_open_it() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(&folder.path().join("voxbase.db")).unwrap();
        let note = db.create_note("Diary", "", "the zanzibar plan, tagged #clandestine, see [[Hideout]]").unwrap();
        db.create_note("Plain", "", "an ordinary note about marmalade").unwrap();
        db.update_note(note.meta.id, NotePatch { locked: Some(true), ..NotePatch::default() }, Some(&KEY)).unwrap();
        db.update_note(note.meta.id, body("now about the quokka plan"), Some(&KEY)).unwrap();

        // The database, its write-ahead log and anything else SQLite keeps beside it.
        let on_disk = |word: &str| {
            std::fs::read_dir(folder.path()).unwrap().any(|entry| {
                let bytes = std::fs::read(entry.unwrap().path()).unwrap();
                bytes.windows(word.len()).any(|window| window.eq_ignore_ascii_case(word.as_bytes()))
            })
        };
        for word in ["zanzibar", "clandestine", "hideout", "quokka"] {
            assert!(!on_disk(word), "`{word}` is still in the file");
        }
        assert!(on_disk("marmalade"));

        assert!(db.notes_key_fits(&KEY).unwrap() && !db.notes_key_fits(&[8; 32]).unwrap());
        assert!(db.note(note.meta.id, Some(&[8; 32])).is_err());
        // With the wrong key the note still lists, closed, rather than taking the whole list down.
        let listed = db.notes_library(Some(&[8; 32])).unwrap().notes;
        assert!(listed.iter().any(|note| note.title == "Diary" && note.excerpt.is_empty()));
    }

    #[test]
    fn notes_locked_before_encryption_are_sealed_and_renames_reach_sealed_notes() {
        let db = Db::in_memory().unwrap();
        let old = db.create_note("Old", "", "from before, see [[Target]]").unwrap();
        let target = db.create_note("Target", "", "").unwrap();
        db.lock().execute("UPDATE notes SET locked = 1 WHERE id = ?1", [old.meta.id]).unwrap();
        assert!(!db.has_sealed_notes().unwrap());
        assert!(db.note(old.meta.id, None).is_err());

        assert_eq!(db.seal_locked_notes(&KEY).unwrap(), 1);
        assert_eq!(db.seal_locked_notes(&KEY).unwrap(), 0);
        assert!(db.has_sealed_notes().unwrap());

        let renamed = NotePatch { title: Some("Goal".to_owned()), ..NotePatch::default() };
        db.update_note(target.meta.id, renamed, Some(&KEY)).unwrap();
        let after = db.note(old.meta.id, Some(&KEY)).unwrap();
        assert_eq!(after.body, "from before, see [[Goal]]");
        assert_eq!(after.meta.links, ["Goal"]);
    }
}
