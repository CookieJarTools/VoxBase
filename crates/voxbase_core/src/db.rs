use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use rusqlite::Connection;

/// One SQLite file holding the issues and the notes.
pub struct Db {
    connection: Mutex<Connection>,
}

/// Each entry runs once, in order; `user_version` records how many have run.
const MIGRATIONS: &[&str] = &[
    crate::issues::SCHEMA,
    crate::notes::SCHEMA,
    crate::links::SCHEMA,
    crate::issues::SCHEMA_2,
    crate::notes::SCHEMA_2,
    crate::notes::SCHEMA_3,
    crate::note_images::SCHEMA,
];

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder).with_context(|| format!("couldn't create {}", folder.display()))?;
        }
        let connection = Connection::open(path).with_context(|| format!("couldn't open {}", path.display()))?;
        Self::prepare(connection)
    }

    pub fn in_memory() -> Result<Self> {
        Self::prepare(Connection::open_in_memory()?)
    }

    fn prepare(mut connection: Connection) -> Result<Self> {
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "foreign_keys", true)?;
        // Freed space is zeroed, so the text of a note that has since been locked doesn't linger in the file.
        connection.pragma_update(None, "secure_delete", true)?;
        let done: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        for (index, migration) in MIGRATIONS.iter().enumerate().skip(done as usize) {
            let transaction = connection.transaction()?;
            transaction.execute_batch(migration)?;
            transaction.pragma_update(None, "user_version", index as i64 + 1)?;
            transaction.commit()?;
        }
        Ok(Self { connection: Mutex::new(connection) })
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic while holding the lock leaves the connection usable: every write is its own transaction.
        self.connection.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Milliseconds since 1970, which is what the window's `Date` takes.
pub(crate) fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_millis() as i64).unwrap_or(0)
}
