//! The issue tracker: projects, issues, labels, cycles, comments, and a record of what changed.

use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::db::{Db, now};

pub(crate) const SCHEMA: &str = "
CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    next_number INTEGER NOT NULL DEFAULT 1,
    created INTEGER NOT NULL
);
CREATE TABLE labels (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL
);
CREATE TABLE cycles (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    starts TEXT NOT NULL,
    ends TEXT NOT NULL
);
CREATE TABLE issues (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    estimate INTEGER,
    due TEXT,
    cycle_id INTEGER REFERENCES cycles(id) ON DELETE SET NULL,
    parent_id INTEGER REFERENCES issues(id) ON DELETE SET NULL,
    sort REAL NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    completed INTEGER,
    UNIQUE (project_id, number)
);
CREATE INDEX issues_by_project ON issues(project_id);
CREATE TABLE issue_labels (
    issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (issue_id, label_id)
);
CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    field TEXT NOT NULL,
    old TEXT,
    new TEXT,
    created INTEGER NOT NULL
);
";

/// The workflow, in board order. `done` and `cancelled` close an issue.
pub const STATUSES: [&str; 6] = ["backlog", "todo", "in_progress", "in_review", "done", "cancelled"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: i64,
    pub key: String,
    pub name: String,
    pub color: String,
    pub description: String,
    pub created: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub id: i64,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cycle {
    pub id: i64,
    pub project_id: i64,
    pub number: i64,
    pub name: String,
    /// `YYYY-MM-DD`, as are `ends` and an issue's `due`.
    pub starts: String,
    pub ends: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub id: i64,
    pub project_id: i64,
    pub number: i64,
    /// The project key and number, such as `VOX-12`.
    pub key: String,
    pub title: String,
    pub description: String,
    pub status: String,
    /// 0 none, 1 urgent, 2 high, 3 medium, 4 low.
    pub priority: i64,
    pub estimate: Option<i64>,
    pub due: Option<String>,
    pub cycle_id: Option<i64>,
    pub parent_id: Option<i64>,
    pub labels: Vec<i64>,
    /// Position within a board column; lower is higher up.
    pub sort: f64,
    pub created: i64,
    pub updated: i64,
    pub completed: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub projects: Vec<Project>,
    pub labels: Vec<Label>,
    pub cycles: Vec<Cycle>,
    pub issues: Vec<Issue>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: i64,
    pub issue_id: i64,
    pub body: String,
    pub created: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub id: i64,
    pub field: String,
    pub old: Option<String>,
    pub new: Option<String>,
    pub created: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub comments: Vec<Comment>,
    pub activity: Vec<Activity>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewIssue {
    pub project_id: i64,
    pub title: String,
    pub description: String,
    pub status: Option<String>,
    pub priority: i64,
    pub estimate: Option<i64>,
    pub due: Option<String>,
    pub cycle_id: Option<i64>,
    pub parent_id: Option<i64>,
    pub labels: Vec<i64>,
}

const ISSUE_COLUMNS: &str = "i.id, i.project_id, i.number, p.key, i.title, i.description, i.status, i.priority, \
     i.estimate, i.due, i.cycle_id, i.parent_id, i.sort, i.created, i.updated, i.completed";

fn issue_from(row: &Row) -> rusqlite::Result<Issue> {
    let number: i64 = row.get(2)?;
    let key: String = row.get(3)?;
    Ok(Issue {
        id: row.get(0)?,
        project_id: row.get(1)?,
        number,
        key: format!("{key}-{number}"),
        title: row.get(4)?,
        description: row.get(5)?,
        status: row.get(6)?,
        priority: row.get(7)?,
        estimate: row.get(8)?,
        due: row.get(9)?,
        cycle_id: row.get(10)?,
        parent_id: row.get(11)?,
        labels: Vec::new(),
        sort: row.get(12)?,
        created: row.get(13)?,
        updated: row.get(14)?,
        completed: row.get(15)?,
    })
}

fn project_from(row: &Row) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        key: row.get(1)?,
        name: row.get(2)?,
        color: row.get(3)?,
        description: row.get(4)?,
        created: row.get(5)?,
    })
}

fn cycle_from(row: &Row) -> rusqlite::Result<Cycle> {
    Ok(Cycle {
        id: row.get(0)?,
        project_id: row.get(1)?,
        number: row.get(2)?,
        name: row.get(3)?,
        starts: row.get(4)?,
        ends: row.get(5)?,
    })
}

fn check_status(status: &str) -> Result<()> {
    ensure!(STATUSES.contains(&status), "`{status}` isn't a status");
    Ok(())
}

fn check_date(date: &str) -> Result<()> {
    let bytes = date.as_bytes();
    let shaped = bytes.len() == 10
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| if index == 4 || index == 7 { *byte == b'-' } else { byte.is_ascii_digit() });
    ensure!(shaped, "`{date}` isn't a date like 2026-01-31");
    Ok(())
}

fn closes(status: &str) -> bool {
    status == "done" || status == "cancelled"
}

/// A project key is what issue numbers hang off: two to six capital letters or digits, starting with a letter.
fn clean_key(key: &str) -> Result<String> {
    let key = key.trim().to_ascii_uppercase();
    let valid = (2..=6).contains(&key.len())
        && key.chars().all(|c| c.is_ascii_alphanumeric())
        && key.starts_with(|c: char| c.is_ascii_alphabetic());
    ensure!(valid, "a project key is 2 to 6 letters or digits and starts with a letter");
    Ok(key)
}

fn load_issue(connection: &Connection, id: i64) -> Result<Issue> {
    let mut issue = connection
        .query_row(
            &format!("SELECT {ISSUE_COLUMNS} FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?1"),
            [id],
            issue_from,
        )
        .optional()?
        .context("that issue no longer exists")?;
    let mut statement =
        connection.prepare("SELECT label_id FROM issue_labels WHERE issue_id = ?1 ORDER BY label_id")?;
    issue.labels = statement.query_map([id], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(issue)
}

fn set_labels(connection: &Connection, issue: i64, labels: &[i64]) -> Result<()> {
    connection.execute("DELETE FROM issue_labels WHERE issue_id = ?1", [issue])?;
    for label in labels {
        connection
            .execute("INSERT OR IGNORE INTO issue_labels (issue_id, label_id) VALUES (?1, ?2)", [issue, *label])?;
    }
    Ok(())
}

fn record(connection: &Connection, issue: i64, field: &str, old: Option<String>, new: Option<String>) -> Result<()> {
    connection.execute(
        "INSERT INTO activity (issue_id, field, old, new, created) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![issue, field, old, new, now()],
    )?;
    Ok(())
}

/// Takes the next number in a project.
fn take_number(connection: &Connection, project: i64) -> Result<i64> {
    let number: i64 = connection
        .query_row("SELECT next_number FROM projects WHERE id = ?1", [project], |row| row.get(0))
        .optional()?
        .context("that project no longer exists")?;
    connection.execute("UPDATE projects SET next_number = ?2 WHERE id = ?1", [project, number + 1])?;
    Ok(number)
}

impl Db {
    /// Everything the issue views show. A local tracker is small enough to load whole.
    pub fn issues_snapshot(&self) -> Result<Snapshot> {
        let connection = self.lock();
        let projects = connection
            .prepare("SELECT id, key, name, color, description, created FROM projects ORDER BY name COLLATE NOCASE")?
            .query_map([], project_from)?
            .collect::<rusqlite::Result<_>>()?;
        let labels = connection
            .prepare("SELECT id, name, color FROM labels ORDER BY name COLLATE NOCASE")?
            .query_map([], |row| Ok(Label { id: row.get(0)?, name: row.get(1)?, color: row.get(2)? }))?
            .collect::<rusqlite::Result<_>>()?;
        let cycles = connection
            .prepare("SELECT id, project_id, number, name, starts, ends FROM cycles ORDER BY starts")?
            .query_map([], cycle_from)?
            .collect::<rusqlite::Result<_>>()?;
        let mut issues: Vec<Issue> = connection
            .prepare(&format!(
                "SELECT {ISSUE_COLUMNS} FROM issues i JOIN projects p ON p.id = i.project_id ORDER BY i.sort"
            ))?
            .query_map([], issue_from)?
            .collect::<rusqlite::Result<_>>()?;
        let pairs: Vec<(i64, i64)> = connection
            .prepare("SELECT issue_id, label_id FROM issue_labels ORDER BY label_id")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let index: std::collections::HashMap<i64, usize> =
            issues.iter().enumerate().map(|(at, issue)| (issue.id, at)).collect();
        for (issue, label) in pairs {
            if let Some(at) = index.get(&issue) {
                issues[*at].labels.push(label);
            }
        }
        Ok(Snapshot { projects, labels, cycles, issues })
    }

    pub fn create_project(&self, name: &str, key: &str, color: &str) -> Result<Project> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a project needs a name");
        let key = clean_key(key)?;
        let connection = self.lock();
        let taken: bool =
            connection.query_row("SELECT EXISTS (SELECT 1 FROM projects WHERE key = ?1)", [&key], |row| row.get(0))?;
        ensure!(!taken, "another project already uses the key {key}");
        connection.execute(
            "INSERT INTO projects (key, name, color, created) VALUES (?1, ?2, ?3, ?4)",
            params![key, name, color, now()],
        )?;
        let id = connection.last_insert_rowid();
        Ok(connection.query_row(
            "SELECT id, key, name, color, description, created FROM projects WHERE id = ?1",
            [id],
            project_from,
        )?)
    }

    /// Changes a project's name, colour or description. The key stays, since issue numbers are quoted elsewhere.
    pub fn update_project(&self, id: i64, name: &str, color: &str, description: &str) -> Result<Project> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a project needs a name");
        let connection = self.lock();
        connection.execute(
            "UPDATE projects SET name = ?2, color = ?3, description = ?4 WHERE id = ?1",
            params![id, name, color, description],
        )?;
        connection
            .query_row(
                "SELECT id, key, name, color, description, created FROM projects WHERE id = ?1",
                [id],
                project_from,
            )
            .optional()?
            .context("that project no longer exists")
    }

    /// Deletes a project with its issues and cycles.
    pub fn delete_project(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM projects WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn create_label(&self, name: &str, color: &str) -> Result<Label> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a label needs a name");
        let connection = self.lock();
        let taken: bool = connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM labels WHERE name = ?1 COLLATE NOCASE)",
            [name],
            |row| row.get(0),
        )?;
        ensure!(!taken, "there is already a label called {name}");
        connection.execute("INSERT INTO labels (name, color) VALUES (?1, ?2)", [name, color])?;
        Ok(Label { id: connection.last_insert_rowid(), name: name.to_owned(), color: color.to_owned() })
    }

    pub fn update_label(&self, id: i64, name: &str, color: &str) -> Result<Label> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a label needs a name");
        self.lock().execute("UPDATE labels SET name = ?2, color = ?3 WHERE id = ?1", params![id, name, color])?;
        Ok(Label { id, name: name.to_owned(), color: color.to_owned() })
    }

    pub fn delete_label(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM labels WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn create_cycle(&self, project: i64, name: &str, starts: &str, ends: &str) -> Result<Cycle> {
        check_date(starts)?;
        check_date(ends)?;
        ensure!(starts <= ends, "a cycle can't end before it starts");
        let connection = self.lock();
        let number: i64 = connection.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM cycles WHERE project_id = ?1",
            [project],
            |row| row.get(0),
        )?;
        connection.execute(
            "INSERT INTO cycles (project_id, number, name, starts, ends) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![project, number, name.trim(), starts, ends],
        )?;
        let id = connection.last_insert_rowid();
        Ok(connection.query_row(
            "SELECT id, project_id, number, name, starts, ends FROM cycles WHERE id = ?1",
            [id],
            cycle_from,
        )?)
    }

    pub fn update_cycle(&self, id: i64, name: &str, starts: &str, ends: &str) -> Result<Cycle> {
        check_date(starts)?;
        check_date(ends)?;
        ensure!(starts <= ends, "a cycle can't end before it starts");
        let connection = self.lock();
        connection.execute(
            "UPDATE cycles SET name = ?2, starts = ?3, ends = ?4 WHERE id = ?1",
            params![id, name.trim(), starts, ends],
        )?;
        connection
            .query_row("SELECT id, project_id, number, name, starts, ends FROM cycles WHERE id = ?1", [id], cycle_from)
            .optional()?
            .context("that cycle no longer exists")
    }

    /// Deletes a cycle. Its issues stay, with no cycle.
    pub fn delete_cycle(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM cycles WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn create_issue(&self, new: NewIssue) -> Result<Issue> {
        let title = new.title.trim();
        ensure!(!title.is_empty(), "an issue needs a title");
        let status = new.status.as_deref().unwrap_or("backlog");
        check_status(status)?;
        ensure!((0..=4).contains(&new.priority), "priority runs from 0 to 4");
        if let Some(due) = &new.due {
            check_date(due)?;
        }
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let number = take_number(&transaction, new.project_id)?;
        let time = now();
        // New issues go to the top of their column.
        let sort: f64 = transaction.query_row("SELECT COALESCE(MIN(sort), 0) - 1 FROM issues", [], |row| row.get(0))?;
        transaction.execute(
            "INSERT INTO issues (project_id, number, title, description, status, priority, estimate, due, cycle_id, parent_id, \
             sort, created, updated, completed) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13)",
            params![
                new.project_id,
                number,
                title,
                new.description,
                status,
                new.priority,
                new.estimate,
                new.due,
                new.cycle_id,
                new.parent_id,
                sort,
                time,
                closes(status).then_some(time),
            ],
        )?;
        let id = transaction.last_insert_rowid();
        set_labels(&transaction, id, &new.labels)?;
        let issue = load_issue(&transaction, id)?;
        transaction.commit()?;
        Ok(issue)
    }

    /// Changes the fields named in `patch`, which uses the same names as [`Issue`]. A `null` clears an
    /// optional field. Moving an issue to another project gives it a new number there.
    pub fn update_issue(&self, id: i64, patch: &Map<String, Value>) -> Result<Issue> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let before = load_issue(&transaction, id)?;
        for (field, value) in patch {
            match field.as_str() {
                "title" => {
                    let title = value
                        .as_str()
                        .map(str::trim)
                        .filter(|title| !title.is_empty())
                        .context("an issue needs a title")?;
                    if title != before.title {
                        transaction.execute("UPDATE issues SET title = ?2 WHERE id = ?1", params![id, title])?;
                        record(&transaction, id, "title", Some(before.title.clone()), Some(title.to_owned()))?;
                    }
                }
                "description" => {
                    let description = value.as_str().context("a description is text")?;
                    transaction
                        .execute("UPDATE issues SET description = ?2 WHERE id = ?1", params![id, description])?;
                }
                "status" => {
                    let status = value.as_str().context("a status is text")?;
                    check_status(status)?;
                    if status != before.status {
                        let completed = if closes(status) { before.completed.or(Some(now())) } else { None };
                        transaction.execute(
                            "UPDATE issues SET status = ?2, completed = ?3 WHERE id = ?1",
                            params![id, status, completed],
                        )?;
                        record(&transaction, id, "status", Some(before.status.clone()), Some(status.to_owned()))?;
                    }
                }
                "priority" => {
                    let priority = value
                        .as_i64()
                        .filter(|priority| (0..=4).contains(priority))
                        .context("priority runs from 0 to 4")?;
                    if priority != before.priority {
                        transaction.execute("UPDATE issues SET priority = ?2 WHERE id = ?1", [id, priority])?;
                        record(
                            &transaction,
                            id,
                            "priority",
                            Some(before.priority.to_string()),
                            Some(priority.to_string()),
                        )?;
                    }
                }
                "estimate" => {
                    transaction
                        .execute("UPDATE issues SET estimate = ?2 WHERE id = ?1", params![id, value.as_i64()])?;
                }
                "due" => {
                    let due = value.as_str();
                    if let Some(due) = due {
                        check_date(due)?;
                    }
                    if due != before.due.as_deref() {
                        transaction.execute("UPDATE issues SET due = ?2 WHERE id = ?1", params![id, due])?;
                        record(&transaction, id, "due", before.due.clone(), due.map(str::to_owned))?;
                    }
                }
                "cycleId" => {
                    let cycle = value.as_i64();
                    if cycle != before.cycle_id {
                        transaction.execute("UPDATE issues SET cycle_id = ?2 WHERE id = ?1", params![id, cycle])?;
                        let name = |cycle: Option<i64>| cycle.map(|cycle| cycle.to_string());
                        record(&transaction, id, "cycle", name(before.cycle_id), name(cycle))?;
                    }
                }
                "parentId" => {
                    let parent = value.as_i64();
                    ensure!(parent != Some(id), "an issue can't be its own parent");
                    transaction.execute("UPDATE issues SET parent_id = ?2 WHERE id = ?1", params![id, parent])?;
                }
                "projectId" => {
                    let project = value.as_i64().context("a project id is a number")?;
                    if project != before.project_id {
                        let number = take_number(&transaction, project)?;
                        // A cycle belongs to one project, so it can't follow the issue.
                        transaction.execute(
                            "UPDATE issues SET project_id = ?2, number = ?3, cycle_id = NULL WHERE id = ?1",
                            [id, project, number],
                        )?;
                        record(&transaction, id, "project", Some(before.key.clone()), None)?;
                    }
                }
                "labels" => {
                    let labels: Vec<i64> =
                        value.as_array().context("labels is a list")?.iter().filter_map(Value::as_i64).collect();
                    set_labels(&transaction, id, &labels)?;
                }
                "sort" => {
                    let sort = value.as_f64().context("sort is a number")?;
                    transaction.execute("UPDATE issues SET sort = ?2 WHERE id = ?1", params![id, sort])?;
                }
                other => bail!("an issue has no `{other}` to change"),
            }
        }
        transaction.execute("UPDATE issues SET updated = ?2 WHERE id = ?1", [id, now()])?;
        let issue = load_issue(&transaction, id)?;
        transaction.commit()?;
        Ok(issue)
    }

    pub fn delete_issue(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM issues WHERE id = ?1", [id])?;
        Ok(())
    }

    /// An issue's comments and its history, each oldest first.
    pub fn issue_detail(&self, id: i64) -> Result<Detail> {
        let connection = self.lock();
        let comments = connection
            .prepare("SELECT id, issue_id, body, created FROM comments WHERE issue_id = ?1 ORDER BY created, id")?
            .query_map([id], |row| {
                Ok(Comment { id: row.get(0)?, issue_id: row.get(1)?, body: row.get(2)?, created: row.get(3)? })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let activity = connection
            .prepare("SELECT id, field, old, new, created FROM activity WHERE issue_id = ?1 ORDER BY created, id")?
            .query_map([id], |row| {
                Ok(Activity {
                    id: row.get(0)?,
                    field: row.get(1)?,
                    old: row.get(2)?,
                    new: row.get(3)?,
                    created: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Detail { comments, activity })
    }

    pub fn add_comment(&self, issue: i64, body: &str) -> Result<Comment> {
        let body = body.trim();
        ensure!(!body.is_empty(), "a comment needs some text");
        let connection = self.lock();
        let created = now();
        connection.execute(
            "INSERT INTO comments (issue_id, body, created) VALUES (?1, ?2, ?3)",
            params![issue, body, created],
        )?;
        Ok(Comment { id: connection.last_insert_rowid(), issue_id: issue, body: body.to_owned(), created })
    }

    pub fn delete_comment(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM comments WHERE id = ?1", [id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn patch(value: Value) -> Map<String, Value> {
        value.as_object().expect("an object").clone()
    }

    fn new_issue(project: i64, title: &str) -> NewIssue {
        NewIssue { project_id: project, title: title.to_owned(), ..NewIssue::default() }
    }

    #[test]
    fn issues_are_numbered_within_their_project() {
        let db = Db::in_memory().unwrap();
        let first = db.create_project("VoxBase", "vox", "#5e6ad2").unwrap();
        let second = db.create_project("Engine", "ENG", "#4cb782").unwrap();
        assert_eq!(db.create_issue(new_issue(first.id, "One")).unwrap().key, "VOX-1");
        assert_eq!(db.create_issue(new_issue(first.id, "Two")).unwrap().key, "VOX-2");
        assert_eq!(db.create_issue(new_issue(second.id, "Three")).unwrap().key, "ENG-1");
    }

    #[test]
    fn project_keys_are_checked_and_unique() {
        let db = Db::in_memory().unwrap();
        db.create_project("VoxBase", "VOX", "#fff").unwrap();
        assert!(db.create_project("Other", "vox", "#fff").is_err());
        assert!(db.create_project("Other", "1AB", "#fff").is_err());
        assert!(db.create_project("Other", "TOOLONGKEY", "#fff").is_err());
    }

    #[test]
    fn closing_an_issue_stamps_it_and_reopening_clears_the_stamp() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let issue = db.create_issue(new_issue(project.id, "Ship it")).unwrap();
        assert_eq!(issue.completed, None);

        let done = db.update_issue(issue.id, &patch(json!({ "status": "done" }))).unwrap();
        assert!(done.completed.is_some());
        let reopened = db.update_issue(issue.id, &patch(json!({ "status": "todo" }))).unwrap();
        assert_eq!(reopened.completed, None);

        let fields: Vec<String> =
            db.issue_detail(issue.id).unwrap().activity.into_iter().map(|entry| entry.field).collect();
        assert_eq!(fields, ["status", "status"]);
    }

    #[test]
    fn a_patch_sets_and_clears_optional_fields() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let label = db.create_label("bug", "#f2555a").unwrap();
        let cycle = db.create_cycle(project.id, "", "2026-12-01", "2026-12-14").unwrap();
        let issue = db.create_issue(new_issue(project.id, "Fix")).unwrap();

        let changes = json!({ "due": "2026-12-24", "cycleId": cycle.id, "labels": [label.id], "priority": 1 });
        let set = db.update_issue(issue.id, &patch(changes)).unwrap();
        assert_eq!(set.due.as_deref(), Some("2026-12-24"));
        assert_eq!(set.cycle_id, Some(cycle.id));
        assert_eq!(set.labels, [label.id]);
        assert_eq!(set.priority, 1);

        let cleared = db.update_issue(issue.id, &patch(json!({ "due": null, "cycleId": null, "labels": [] }))).unwrap();
        assert_eq!(cleared.due, None);
        assert_eq!(cleared.cycle_id, None);
        assert!(cleared.labels.is_empty());
    }

    #[test]
    fn bad_values_are_refused() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let issue = db.create_issue(new_issue(project.id, "Fix")).unwrap();
        assert!(db.update_issue(issue.id, &patch(json!({ "status": "nope" }))).is_err());
        assert!(db.update_issue(issue.id, &patch(json!({ "priority": 9 }))).is_err());
        assert!(db.update_issue(issue.id, &patch(json!({ "due": "tomorrow" }))).is_err());
        assert!(db.update_issue(issue.id, &patch(json!({ "title": "  " }))).is_err());
        assert!(db.create_issue(new_issue(project.id, "")).is_err());
        // A refused patch changes nothing.
        assert_eq!(db.issues_snapshot().unwrap().issues[0].status, "backlog");
    }

    #[test]
    fn moving_an_issue_renumbers_it_and_drops_its_cycle() {
        let db = Db::in_memory().unwrap();
        let from = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let to = db.create_project("Engine", "ENG", "#fff").unwrap();
        let cycle = db.create_cycle(from.id, "", "2026-12-01", "2026-12-14").unwrap();
        let issue = db.create_issue(NewIssue { cycle_id: Some(cycle.id), ..new_issue(from.id, "Move me") }).unwrap();

        let moved = db.update_issue(issue.id, &patch(json!({ "projectId": to.id }))).unwrap();
        assert_eq!(moved.key, "ENG-1");
        assert_eq!(moved.cycle_id, None);
    }

    #[test]
    fn deleting_a_project_takes_its_issues() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let issue = db.create_issue(new_issue(project.id, "Gone")).unwrap();
        db.add_comment(issue.id, "soon").unwrap();
        db.delete_project(project.id).unwrap();
        let snapshot = db.issues_snapshot().unwrap();
        assert!(snapshot.projects.is_empty());
        assert!(snapshot.issues.is_empty());
    }
}
