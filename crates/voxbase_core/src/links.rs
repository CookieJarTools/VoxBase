//! Links between things in different modules: an issue and a note, a commit and an issue, an email and
//! either. Each end is a reference such as `issue:12`, `note:5` or `commit:/repo@1a2b3c`; this module only
//! stores pairs and leaves what a reference means to the module that owns it.

use anyhow::{Result, ensure};
use rusqlite::params;

use crate::db::{Db, now};

pub(crate) const SCHEMA: &str = "
-- A link has no direction, so each pair is stored once, with the smaller reference first.
CREATE TABLE links (
    a TEXT NOT NULL,
    b TEXT NOT NULL,
    created INTEGER NOT NULL,
    PRIMARY KEY (a, b)
);
CREATE INDEX links_by_b ON links(b);
";

fn check(reference: &str) -> Result<()> {
    let shaped = reference.split_once(':').is_some_and(|(kind, id)| !kind.is_empty() && !id.is_empty());
    ensure!(shaped, "`{reference}` isn't a reference like issue:12");
    Ok(())
}

fn ordered<'a>(first: &'a str, second: &'a str) -> (&'a str, &'a str) {
    if first <= second { (first, second) } else { (second, first) }
}

impl Db {
    pub fn add_link(&self, first: &str, second: &str) -> Result<()> {
        check(first)?;
        check(second)?;
        ensure!(first != second, "a thing can't be linked to itself");
        let (a, b) = ordered(first, second);
        self.lock().execute("INSERT OR IGNORE INTO links (a, b, created) VALUES (?1, ?2, ?3)", params![a, b, now()])?;
        Ok(())
    }

    pub fn remove_link(&self, first: &str, second: &str) -> Result<()> {
        let (a, b) = ordered(first, second);
        self.lock().execute("DELETE FROM links WHERE a = ?1 AND b = ?2", [a, b])?;
        Ok(())
    }

    /// What a reference is linked to, oldest link first.
    pub fn links_of(&self, reference: &str) -> Result<Vec<String>> {
        let connection = self.lock();
        let links = connection
            .prepare(
                "SELECT CASE WHEN a = ?1 THEN b ELSE a END FROM links WHERE a = ?1 OR b = ?1 ORDER BY created, rowid",
            )?
            .query_map([reference], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(links)
    }

    /// Drops every link to something that has been deleted.
    pub fn forget_links(&self, reference: &str) -> Result<()> {
        self.lock().execute("DELETE FROM links WHERE a = ?1 OR b = ?1", [reference])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_shows_from_both_ends_and_is_stored_once() {
        let db = Db::in_memory().unwrap();
        db.add_link("note:5", "issue:12").unwrap();
        db.add_link("issue:12", "note:5").unwrap();
        db.add_link("issue:12", "commit:/repo@1a2b3c").unwrap();
        assert_eq!(db.links_of("issue:12").unwrap(), ["note:5", "commit:/repo@1a2b3c"]);
        assert_eq!(db.links_of("note:5").unwrap(), ["issue:12"]);
    }

    #[test]
    fn links_can_be_removed_from_either_end_and_forgotten() {
        let db = Db::in_memory().unwrap();
        db.add_link("note:5", "issue:12").unwrap();
        db.add_link("mail:9", "issue:12").unwrap();
        db.remove_link("issue:12", "note:5").unwrap();
        assert_eq!(db.links_of("issue:12").unwrap(), ["mail:9"]);
        db.forget_links("issue:12").unwrap();
        assert!(db.links_of("mail:9").unwrap().is_empty());
    }

    #[test]
    fn malformed_and_self_links_are_refused() {
        let db = Db::in_memory().unwrap();
        assert!(db.add_link("issue", "note:5").is_err());
        assert!(db.add_link("issue:", "note:5").is_err());
        assert!(db.add_link("note:5", "note:5").is_err());
    }
}
