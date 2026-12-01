//! What sits around the issues: each project's statuses and milestones, relations between issues, templates
//! and repeating issues, saved views, favourites, project updates, and the upkeep that runs on its own.

use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::db::{Db, now};
use crate::issues::{
    Issue, KINDS, NewIssue, check_date, closes, first_status, insert_issue, load_issue, patch_issue, record,
    status_kind,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub id: i64,
    pub project_id: i64,
    /// What issues store. It stays when the status is renamed.
    pub key: String,
    pub name: String,
    /// One of [`KINDS`].
    pub kind: String,
    /// Empty for the colour its kind has.
    pub color: String,
    pub position: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Milestone {
    pub id: i64,
    pub project_id: i64,
    pub name: String,
    pub target: Option<String>,
    pub position: f64,
}

/// `blocks`: the issue blocks the other. `related`: either way round. `duplicate`: the issue repeats the other.
pub const RELATIONS: [&str; 3] = ["blocks", "related", "duplicate"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    pub id: i64,
    pub issue_id: i64,
    pub other_id: i64,
    pub kind: String,
}

/// A saved starting point for an issue. One with a schedule makes a new issue each time it comes due.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: i64,
    pub name: String,
    /// A template without a project can be used in any of them.
    pub project_id: Option<i64>,
    /// The fields of the issue to make, named as in [`NewIssue`].
    pub data: Value,
    pub every: Option<i64>,
    /// `day`, `week` or `month`.
    pub unit: Option<String>,
    /// The date the next issue is made.
    pub next: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TemplateInput {
    pub id: Option<i64>,
    pub name: String,
    pub project_id: Option<i64>,
    pub data: Value,
    pub every: Option<i64>,
    pub unit: Option<String>,
    pub next: Option<String>,
}

/// A named set of filters and display options. The window decides what goes in `data`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: i64,
    pub name: String,
    pub data: Value,
    pub position: f64,
}

pub const HEALTH: [&str; 3] = ["on_track", "at_risk", "off_track"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUpdate {
    pub id: i64,
    pub project_id: i64,
    pub health: String,
    pub body: String,
    pub created: i64,
}

/// What [`Db::upkeep`] did.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Upkeep {
    /// Issues made from repeating templates.
    pub created: i64,
    /// Unfinished issues moved on from cycles that ended.
    pub rolled: i64,
    /// Stale issues cancelled.
    pub closed: i64,
    pub archived: i64,
}

pub(crate) struct Extra {
    pub statuses: Vec<Status>,
    pub milestones: Vec<Milestone>,
    pub relations: Vec<Relation>,
    pub templates: Vec<Template>,
    pub views: Vec<View>,
    pub favourites: Vec<String>,
    pub updates: Vec<ProjectUpdate>,
}

fn status_from(row: &rusqlite::Row) -> rusqlite::Result<Status> {
    Ok(Status {
        id: row.get(0)?,
        project_id: row.get(1)?,
        key: row.get(2)?,
        name: row.get(3)?,
        kind: row.get(4)?,
        color: row.get(5)?,
        position: row.get(6)?,
    })
}

fn milestone_from(row: &rusqlite::Row) -> rusqlite::Result<Milestone> {
    Ok(Milestone {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        target: row.get(3)?,
        position: row.get(4)?,
    })
}

fn template_from(row: &rusqlite::Row) -> rusqlite::Result<Template> {
    let data: String = row.get(3)?;
    Ok(Template {
        id: row.get(0)?,
        name: row.get(1)?,
        project_id: row.get(2)?,
        data: serde_json::from_str(&data).unwrap_or(Value::Null),
        every: row.get(4)?,
        unit: row.get(5)?,
        next: row.get(6)?,
    })
}

const STATUS_COLUMNS: &str = "id, project_id, key, name, kind, color, position";
const TEMPLATE_COLUMNS: &str = "id, name, project_id, data, every, unit, next";

pub(crate) fn load(connection: &Connection) -> Result<Extra> {
    let statuses = connection
        .prepare(&format!("SELECT {STATUS_COLUMNS} FROM statuses ORDER BY project_id, position"))?
        .query_map([], status_from)?
        .collect::<rusqlite::Result<_>>()?;
    let milestones = connection
        .prepare("SELECT id, project_id, name, target, position FROM milestones ORDER BY project_id, position")?
        .query_map([], milestone_from)?
        .collect::<rusqlite::Result<_>>()?;
    let relations = connection
        .prepare("SELECT id, issue_id, other_id, kind FROM relations ORDER BY id")?
        .query_map([], |row| {
            Ok(Relation { id: row.get(0)?, issue_id: row.get(1)?, other_id: row.get(2)?, kind: row.get(3)? })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let templates = connection
        .prepare(&format!("SELECT {TEMPLATE_COLUMNS} FROM templates ORDER BY name COLLATE NOCASE"))?
        .query_map([], template_from)?
        .collect::<rusqlite::Result<_>>()?;
    let views = connection
        .prepare("SELECT id, name, data, position FROM views ORDER BY position")?
        .query_map([], |row| {
            let data: String = row.get(2)?;
            Ok(View {
                id: row.get(0)?,
                name: row.get(1)?,
                data: serde_json::from_str(&data).unwrap_or(Value::Null),
                position: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let favourites = connection
        .prepare("SELECT target FROM favourites ORDER BY position")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let updates = connection
        .prepare("SELECT id, project_id, health, body, created FROM project_updates ORDER BY created DESC, id DESC")?
        .query_map([], |row| {
            Ok(ProjectUpdate {
                id: row.get(0)?,
                project_id: row.get(1)?,
                health: row.get(2)?,
                body: row.get(3)?,
                created: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Extra { statuses, milestones, relations, templates, views, favourites, updates })
}

/// A key for a new status: its name in lower case with underscores, made unique within the project.
fn status_key(connection: &Connection, project: i64, name: &str) -> Result<String> {
    let mut base: String =
        name.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '_' }).collect::<String>();
    base = base.split('_').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("_");
    if base.is_empty() {
        base = "status".to_owned();
    }
    let mut key = base.clone();
    let mut copy = 2;
    while status_kind(connection, project, &key).is_ok() {
        key = format!("{base}_{copy}");
        copy += 1;
    }
    Ok(key)
}

fn load_status(connection: &Connection, id: i64) -> Result<Status> {
    connection
        .query_row(&format!("SELECT {STATUS_COLUMNS} FROM statuses WHERE id = ?1"), [id], status_from)
        .optional()?
        .context("that status no longer exists")
}

fn check_name_free(connection: &Connection, project: i64, name: &str, except: i64) -> Result<()> {
    let taken: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM statuses WHERE project_id = ?1 AND name = ?2 COLLATE NOCASE AND id != ?3)",
        params![project, name, except],
        |row| row.get(0),
    )?;
    ensure!(!taken, "this project already has a status called {name}");
    Ok(())
}

/// The day `every` units after `date`, worked out by SQLite so month ends come out right.
fn advance(connection: &Connection, date: &str, every: i64, unit: &str) -> Result<String> {
    let step = match unit {
        "day" => format!("+{every} days"),
        "week" => format!("+{} days", every * 7),
        "month" => format!("+{every} months"),
        other => bail!("`{other}` isn't day, week or month"),
    };
    Ok(connection.query_row("SELECT date(?1, ?2)", params![date, step], |row| row.get(0))?)
}

impl Db {
    // ---------- statuses ----------

    /// Adds a status to a project, after the others of its kind.
    pub fn create_status(&self, project: i64, name: &str, kind: &str, color: &str) -> Result<Status> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a status needs a name");
        ensure!(KINDS.contains(&kind), "`{kind}` isn't a kind of status");
        let connection = self.lock();
        check_name_free(&connection, project, name, 0)?;
        let key = status_key(&connection, project, name)?;
        // Between the last of its kind and whatever follows, so the workflow keeps its order.
        let order = KINDS.iter().position(|other| *other == kind).unwrap_or(0);
        let all: Vec<(String, f64)> = connection
            .prepare("SELECT kind, position FROM statuses WHERE project_id = ?1 ORDER BY position")?
            .query_map([project], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let rank = |other: &str| KINDS.iter().position(|kind| *kind == other).unwrap_or(0);
        let before = all.iter().filter(|(other, _)| rank(other) <= order).map(|(_, at)| *at).fold(0.0, f64::max);
        let after = all.iter().filter(|(other, _)| rank(other) > order).map(|(_, at)| *at).fold(f64::NAN, f64::min);
        let position = if after.is_nan() { before + 1.0 } else { (before + after) / 2.0 };
        connection.execute(
            "INSERT INTO statuses (project_id, key, name, kind, color, position) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![project, key, name, kind, color, position],
        )?;
        load_status(&connection, connection.last_insert_rowid())
    }

    /// Renames or recolours a status. Its kind stays, since issues in it are open or closed by it.
    pub fn update_status(&self, id: i64, name: &str, color: &str) -> Result<Status> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a status needs a name");
        let connection = self.lock();
        let status = load_status(&connection, id)?;
        check_name_free(&connection, status.project_id, name, id)?;
        connection.execute("UPDATE statuses SET name = ?2, color = ?3 WHERE id = ?1", params![id, name, color])?;
        load_status(&connection, id)
    }

    /// Swaps a status with its neighbour of the same kind, one step earlier (`-1`) or later (`1`).
    pub fn move_status(&self, id: i64, by: i64) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let status = load_status(&transaction, id)?;
        let (compare, order) = if by < 0 { ("<", "DESC") } else { (">", "ASC") };
        let neighbour: Option<(i64, f64)> = transaction
            .query_row(
                &format!(
                    "SELECT id, position FROM statuses WHERE project_id = ?1 AND kind = ?2 AND position {compare} ?3 \
                     ORDER BY position {order} LIMIT 1"
                ),
                params![status.project_id, status.kind, status.position],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((other, position)) = neighbour {
            transaction.execute("UPDATE statuses SET position = ?2 WHERE id = ?1", params![id, position])?;
            transaction.execute("UPDATE statuses SET position = ?2 WHERE id = ?1", params![other, status.position])?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// Deletes a status. Its issues move to the project's first other status of the same kind, so a
    /// project always keeps at least one of each kind it has.
    pub fn delete_status(&self, id: i64) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let status = load_status(&transaction, id)?;
        let heir: Option<String> = transaction
            .query_row(
                "SELECT key FROM statuses WHERE project_id = ?1 AND kind = ?2 AND id != ?3 ORDER BY position LIMIT 1",
                params![status.project_id, status.kind, id],
                |row| row.get(0),
            )
            .optional()?;
        let heir = heir.with_context(|| {
            format!("{} is this project's only status of its kind, so it has to stay. Rename it instead.", status.name)
        })?;
        transaction.execute(
            "UPDATE issues SET status = ?3 WHERE project_id = ?1 AND status = ?2",
            params![status.project_id, status.key, heir],
        )?;
        transaction.execute("DELETE FROM statuses WHERE id = ?1", [id])?;
        transaction.commit()?;
        Ok(())
    }

    // ---------- milestones ----------

    pub fn save_milestone(&self, id: Option<i64>, project: i64, name: &str, target: Option<&str>) -> Result<Milestone> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a milestone needs a name");
        if let Some(target) = target {
            check_date(target)?;
        }
        let connection = self.lock();
        let id = match id {
            Some(id) => {
                connection
                    .execute("UPDATE milestones SET name = ?2, target = ?3 WHERE id = ?1", params![id, name, target])?;
                id
            }
            None => {
                connection.execute(
                    "INSERT INTO milestones (project_id, name, target, position) VALUES (?1, ?2, ?3, \
                     (SELECT COALESCE(MAX(position), 0) + 1 FROM milestones WHERE project_id = ?1))",
                    params![project, name, target],
                )?;
                connection.last_insert_rowid()
            }
        };
        connection
            .query_row(
                "SELECT id, project_id, name, target, position FROM milestones WHERE id = ?1",
                [id],
                milestone_from,
            )
            .optional()?
            .context("that milestone no longer exists")
    }

    /// Deletes a milestone. Its issues stay, with no milestone.
    pub fn delete_milestone(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM milestones WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---------- relations ----------

    /// Relates two issues. Marking one a duplicate also cancels it, as the other now carries the work.
    /// Returns the relation and, when it changed, the issue.
    pub fn add_relation(&self, issue: i64, other: i64, kind: &str) -> Result<(Relation, Option<Issue>)> {
        ensure!(RELATIONS.contains(&kind), "`{kind}` isn't a way two issues relate");
        ensure!(issue != other, "an issue can't be related to itself");
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let subject = load_issue(&transaction, issue)?;
        load_issue(&transaction, other)?;
        // "Related" reads the same from both ends, so one row covers the pair.
        let existing: Option<i64> = transaction
            .query_row(
                "SELECT id FROM relations WHERE kind = ?3 AND ((issue_id = ?1 AND other_id = ?2) \
                 OR (?3 = 'related' AND issue_id = ?2 AND other_id = ?1))",
                params![issue, other, kind],
                |row| row.get(0),
            )
            .optional()?;
        let id = match existing {
            Some(id) => id,
            None => {
                transaction.execute(
                    "INSERT INTO relations (issue_id, other_id, kind) VALUES (?1, ?2, ?3)",
                    params![issue, other, kind],
                )?;
                transaction.last_insert_rowid()
            }
        };
        let mut changed = None;
        if kind == "duplicate" && !closes(&subject.status_kind) {
            if let Some(cancelled) = first_status(&transaction, subject.project_id, "cancelled")? {
                let patch = json!({ "status": cancelled });
                changed = Some(patch_issue(&transaction, issue, patch.as_object().expect("an object"))?);
            }
        }
        transaction.commit()?;
        Ok((Relation { id, issue_id: issue, other_id: other, kind: kind.to_owned() }, changed))
    }

    pub fn remove_relation(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM relations WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---------- templates ----------

    pub fn save_template(&self, input: TemplateInput) -> Result<Template> {
        let name = input.name.trim();
        ensure!(!name.is_empty(), "a template needs a name");
        ensure!(input.data.is_object(), "a template holds the fields of an issue");
        let repeats = input.every.is_some();
        if repeats {
            ensure!(input.project_id.is_some(), "a repeating issue needs a project to be made in");
            ensure!(input.every.is_some_and(|every| (1..=365).contains(&every)), "repeat every 1 to 365");
            ensure!(matches!(input.unit.as_deref(), Some("day" | "week" | "month")), "repeat by day, week or month");
            check_date(input.next.as_deref().context("a repeating issue needs a first date")?)?;
        }
        let (every, unit, next) = if repeats { (input.every, input.unit, input.next) } else { (None, None, None) };
        let data = serde_json::to_string(&input.data)?;
        let connection = self.lock();
        let id = match input.id {
            Some(id) => {
                connection.execute(
                    "UPDATE templates SET name = ?2, project_id = ?3, data = ?4, every = ?5, unit = ?6, next = ?7 \
                     WHERE id = ?1",
                    params![id, name, input.project_id, data, every, unit, next],
                )?;
                id
            }
            None => {
                connection.execute(
                    "INSERT INTO templates (name, project_id, data, every, unit, next) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![name, input.project_id, data, every, unit, next],
                )?;
                connection.last_insert_rowid()
            }
        };
        connection
            .query_row(&format!("SELECT {TEMPLATE_COLUMNS} FROM templates WHERE id = ?1"), [id], template_from)
            .optional()?
            .context("that template no longer exists")
    }

    pub fn delete_template(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM templates WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---------- saved views ----------

    pub fn save_view(&self, id: Option<i64>, name: &str, data: &Value) -> Result<View> {
        let name = name.trim();
        ensure!(!name.is_empty(), "a view needs a name");
        let text = serde_json::to_string(data)?;
        let connection = self.lock();
        let id = match id {
            Some(id) => {
                connection.execute("UPDATE views SET name = ?2, data = ?3 WHERE id = ?1", params![id, name, text])?;
                id
            }
            None => {
                connection.execute(
                    "INSERT INTO views (name, data, position) VALUES (?1, ?2, \
                     (SELECT COALESCE(MAX(position), 0) + 1 FROM views))",
                    params![name, text],
                )?;
                connection.last_insert_rowid()
            }
        };
        let position: f64 = connection
            .query_row("SELECT position FROM views WHERE id = ?1", [id], |row| row.get(0))
            .optional()?
            .context("that view no longer exists")?;
        Ok(View { id, name: name.to_owned(), data: data.clone(), position })
    }

    pub fn delete_view(&self, id: i64) -> Result<()> {
        let connection = self.lock();
        connection.execute("DELETE FROM views WHERE id = ?1", [id])?;
        connection.execute("DELETE FROM favourites WHERE target = ?1", [format!("view:{id}")])?;
        Ok(())
    }

    // ---------- favourites ----------

    /// Pins or unpins something. `target` is `issue:12`, `project:3`, `cycle:4` or `view:2`.
    pub fn set_favourite(&self, target: &str, on: bool) -> Result<()> {
        let connection = self.lock();
        if on {
            connection.execute(
                "INSERT OR IGNORE INTO favourites (target, position) VALUES (?1, \
                 (SELECT COALESCE(MAX(position), 0) + 1 FROM favourites))",
                [target],
            )?;
        } else {
            connection.execute("DELETE FROM favourites WHERE target = ?1", [target])?;
        }
        Ok(())
    }

    // ---------- project updates ----------

    pub fn add_project_update(&self, project: i64, health: &str, body: &str) -> Result<ProjectUpdate> {
        ensure!(HEALTH.contains(&health), "`{health}` isn't on track, at risk or off track");
        let body = body.trim();
        ensure!(!body.is_empty(), "an update needs some text");
        let connection = self.lock();
        let created = now();
        connection.execute(
            "INSERT INTO project_updates (project_id, health, body, created) VALUES (?1, ?2, ?3, ?4)",
            params![project, health, body, created],
        )?;
        Ok(ProjectUpdate {
            id: connection.last_insert_rowid(),
            project_id: project,
            health: health.to_owned(),
            body: body.to_owned(),
            created,
        })
    }

    pub fn delete_project_update(&self, id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM project_updates WHERE id = ?1", [id])?;
        Ok(())
    }

    // ---------- upkeep ----------

    /// The work the tracker does unasked, as of `today` (`YYYY-MM-DD`, the user's own date): makes the
    /// repeating issues that have come due, moves unfinished issues on from cycles that ended, cancels
    /// stale issues and archives old closed ones in the projects that ask for it.
    pub fn upkeep(&self, today: &str) -> Result<Upkeep> {
        check_date(today)?;
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let mut done = Upkeep::default();
        let time = now();
        const DAY: i64 = 86_400_000;

        // Repeating issues. One that was missed for a long while catches up, but only so far.
        let due: Vec<Template> = transaction
            .prepare(&format!(
                "SELECT {TEMPLATE_COLUMNS} FROM templates WHERE every IS NOT NULL AND next IS NOT NULL AND next <= ?1"
            ))?
            .query_map([today], template_from)?
            .collect::<rusqlite::Result<_>>()?;
        for template in due {
            let (Some(project), Some(every), Some(unit), Some(mut next)) =
                (template.project_id, template.every, template.unit.as_deref(), template.next.clone())
            else {
                continue;
            };
            let mut made = 0;
            while next.as_str() <= today {
                if made < 12 {
                    let mut new: NewIssue = serde_json::from_value(template.data.clone()).unwrap_or_default();
                    new.project_id = project;
                    if new.title.trim().is_empty() {
                        new.title = template.name.clone();
                    }
                    // A status the project has since dropped falls back to where new issues start.
                    if new.status.as_deref().is_some_and(|status| status_kind(&transaction, project, status).is_err()) {
                        new.status = None;
                    }
                    new.cycle_id = None;
                    new.parent_id = None;
                    new.milestone_id = None;
                    new.due = None;
                    let labels: Vec<i64> = transaction
                        .prepare("SELECT id FROM labels")?
                        .query_map([], |row| row.get(0))?
                        .collect::<rusqlite::Result<_>>()?;
                    new.labels.retain(|label| labels.contains(label));
                    insert_issue(&transaction, &new)?;
                    made += 1;
                    done.created += 1;
                }
                next = advance(&transaction, &next, every, unit)?;
            }
            transaction.execute("UPDATE templates SET next = ?2 WHERE id = ?1", params![template.id, next])?;
        }

        // Cycles that ended hand their unfinished issues to the project's next cycle.
        let ended: Vec<(i64, i64, String)> = transaction
            .prepare("SELECT id, project_id, ends FROM cycles WHERE rolled = 0 AND ends < ?1 ORDER BY ends")?
            .query_map([today], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (cycle, project, ends) in ended {
            let open: Vec<i64> = transaction
                .prepare(
                    "SELECT i.id FROM issues i JOIN statuses s ON s.project_id = i.project_id AND s.key = i.status \
                     WHERE i.cycle_id = ?1 AND i.archived IS NULL AND s.kind NOT IN ('completed', 'cancelled')",
                )?
                .query_map([cycle], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let next: Option<i64> = transaction
                .query_row(
                    "SELECT id FROM cycles WHERE project_id = ?1 AND starts > ?2 ORDER BY starts LIMIT 1",
                    params![project, ends],
                    |row| row.get(0),
                )
                .optional()?;
            match next {
                Some(next) => {
                    for issue in &open {
                        transaction
                            .execute("UPDATE issues SET cycle_id = ?2, updated = ?3 WHERE id = ?1", [*issue, next, time])?;
                        record(&transaction, *issue, "cycle", Some(cycle.to_string()), Some(next.to_string()))?;
                    }
                    done.rolled += open.len() as i64;
                    transaction.execute("UPDATE cycles SET rolled = 1 WHERE id = ?1", [cycle])?;
                }
                // With nowhere to go yet the issues wait, and move once a later cycle exists.
                None if open.is_empty() => {
                    transaction.execute("UPDATE cycles SET rolled = 1 WHERE id = ?1", [cycle])?;
                }
                None => {}
            }
        }

        // Stale issues are cancelled, and long-closed ones archived, where a project asks for it.
        let projects: Vec<(i64, i64, i64)> = transaction
            .prepare(
                "SELECT id, auto_close_days, auto_archive_days FROM projects \
                 WHERE auto_close_days > 0 OR auto_archive_days > 0",
            )?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (project, close_days, archive_days) in projects {
            if close_days > 0 {
                if let Some(cancelled) = first_status(&transaction, project, "cancelled")? {
                    let stale: Vec<(i64, String)> = transaction
                        .prepare(
                            "SELECT i.id, i.status FROM issues i \
                             JOIN statuses s ON s.project_id = i.project_id AND s.key = i.status \
                             WHERE i.project_id = ?1 AND i.archived IS NULL AND i.updated < ?2 \
                             AND s.kind NOT IN ('completed', 'cancelled')",
                        )?
                        .query_map(params![project, time - close_days * DAY], |row| Ok((row.get(0)?, row.get(1)?)))?
                        .collect::<rusqlite::Result<_>>()?;
                    for (issue, status) in stale {
                        transaction.execute(
                            "UPDATE issues SET status = ?2, completed = ?3, updated = ?3 WHERE id = ?1",
                            params![issue, cancelled, time],
                        )?;
                        record(&transaction, issue, "status", Some(status), Some(cancelled.clone()))?;
                        record(&transaction, issue, "auto_closed", None, Some(close_days.to_string()))?;
                        done.closed += 1;
                    }
                }
            }
            if archive_days > 0 {
                done.archived += transaction.execute(
                    "UPDATE issues SET archived = ?2 WHERE project_id = ?1 AND archived IS NULL \
                     AND completed IS NOT NULL AND completed < ?3",
                    params![project, time, time - archive_days * DAY],
                )? as i64;
            }
        }

        transaction.commit()?;
        Ok(done)
    }
}

/// Used by the tests here and by callers that build a patch in code.
pub fn patch_of(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_issue(project: i64, title: &str) -> NewIssue {
        NewIssue { project_id: project, title: title.to_owned(), ..NewIssue::default() }
    }

    fn kinds(db: &Db, project: i64) -> Vec<(String, String)> {
        let snapshot = db.issues_snapshot().unwrap();
        snapshot
            .statuses
            .into_iter()
            .filter(|status| status.project_id == project)
            .map(|status| (status.key, status.kind))
            .collect()
    }

    #[test]
    fn a_new_project_starts_with_the_usual_statuses() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let keys: Vec<String> = kinds(&db, project.id).into_iter().map(|(key, _)| key).collect();
        assert_eq!(keys, ["backlog", "todo", "in_progress", "in_review", "done", "cancelled"]);
        assert_eq!(db.create_issue(new_issue(project.id, "One")).unwrap().status_kind, "backlog");
    }

    #[test]
    fn a_new_status_sits_with_its_kind_and_closes_by_it() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let qa = db.create_status(project.id, "In QA", "started", "").unwrap();
        assert_eq!(qa.key, "in_qa");
        let shipped = db.create_status(project.id, "Shipped", "completed", "").unwrap();
        let keys: Vec<String> = kinds(&db, project.id).into_iter().map(|(key, _)| key).collect();
        assert_eq!(keys, ["backlog", "todo", "in_progress", "in_review", "in_qa", "done", "shipped", "cancelled"]);

        let issue = db.create_issue(new_issue(project.id, "Ship")).unwrap();
        let moved = db.update_issue(issue.id, &patch_of(json!({ "status": shipped.key }))).unwrap();
        assert_eq!(moved.status_kind, "completed");
        assert!(moved.completed.is_some());
        assert!(db.create_status(project.id, "in qa", "started", "").is_err(), "names are unique in a project");
    }

    #[test]
    fn deleting_a_status_moves_its_issues_and_the_last_of_a_kind_stays() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let snapshot = db.issues_snapshot().unwrap();
        let id_of = |key: &str| snapshot.statuses.iter().find(|status| status.key == key).unwrap().id;
        let issue = db
            .create_issue(NewIssue { status: Some("in_review".into()), ..new_issue(project.id, "Review") })
            .unwrap();

        db.delete_status(id_of("in_review")).unwrap();
        assert_eq!(db.issues_snapshot().unwrap().issues[0].status, "in_progress");
        assert_eq!(issue.status, "in_review");
        assert!(db.delete_status(id_of("in_progress")).is_err());
        assert!(db.delete_status(id_of("done")).is_err());
    }

    #[test]
    fn moving_to_a_project_without_the_status_keeps_its_kind() {
        let db = Db::in_memory().unwrap();
        let from = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let to = db.create_project("Engine", "ENG", "#fff").unwrap();
        let qa = db.create_status(from.id, "In QA", "started", "").unwrap();
        let issue = db.create_issue(NewIssue { status: Some(qa.key), ..new_issue(from.id, "Test") }).unwrap();
        let moved = db.update_issue(issue.id, &patch_of(json!({ "projectId": to.id }))).unwrap();
        assert_eq!(moved.status, "in_progress");
        assert_eq!(moved.status_kind, "started");
    }

    #[test]
    fn a_duplicate_is_cancelled_and_related_is_one_row_for_the_pair() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let first = db.create_issue(new_issue(project.id, "First")).unwrap();
        let second = db.create_issue(new_issue(project.id, "Second")).unwrap();

        let (one, _) = db.add_relation(first.id, second.id, "related").unwrap();
        let (again, _) = db.add_relation(second.id, first.id, "related").unwrap();
        assert_eq!(one.id, again.id);
        db.add_relation(first.id, second.id, "blocks").unwrap();

        let (_, changed) = db.add_relation(second.id, first.id, "duplicate").unwrap();
        assert_eq!(changed.unwrap().status, "cancelled");
        assert_eq!(db.issues_snapshot().unwrap().relations.len(), 3);
        assert!(db.add_relation(first.id, first.id, "related").is_err());

        db.delete_issue(second.id).unwrap();
        assert!(db.issues_snapshot().unwrap().relations.is_empty(), "relations go with either issue");
    }

    #[test]
    fn several_issues_change_together_or_not_at_all() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let a = db.create_issue(new_issue(project.id, "A")).unwrap();
        let b = db.create_issue(new_issue(project.id, "B")).unwrap();
        let changed = db.update_issues(&[a.id, b.id], &patch_of(json!({ "priority": 2, "status": "todo" }))).unwrap();
        assert!(changed.iter().all(|issue| issue.priority == 2 && issue.status == "todo"));
        assert!(db.update_issues(&[a.id, 999], &patch_of(json!({ "priority": 1 }))).is_err());
        assert!(db.issues_snapshot().unwrap().issues.iter().all(|issue| issue.priority == 2));
    }

    #[test]
    fn an_issue_cannot_go_underneath_its_own_sub_issue() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let top = db.create_issue(new_issue(project.id, "Top")).unwrap();
        let child = db.create_issue(NewIssue { parent_id: Some(top.id), ..new_issue(project.id, "Child") }).unwrap();
        let grandchild =
            db.create_issue(NewIssue { parent_id: Some(child.id), ..new_issue(project.id, "Grandchild") }).unwrap();
        assert!(db.update_issue(top.id, &patch_of(json!({ "parentId": grandchild.id }))).is_err());
        assert!(db.update_issue(grandchild.id, &patch_of(json!({ "parentId": top.id }))).is_ok());
    }

    #[test]
    fn a_repeating_template_makes_its_issues_and_moves_on() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        db.save_template(TemplateInput {
            name: "Weekly review".into(),
            project_id: Some(project.id),
            data: json!({ "title": "Review the week", "priority": 3, "status": "todo" }),
            every: Some(1),
            unit: Some("week".into()),
            next: Some("2026-12-01".into()),
            ..TemplateInput::default()
        })
        .unwrap();

        assert_eq!(db.upkeep("2026-11-30").unwrap(), Upkeep::default());
        assert_eq!(db.upkeep("2026-12-09").unwrap().created, 2, "the 1st and the 8th");
        assert_eq!(db.upkeep("2026-12-09").unwrap().created, 0);
        let snapshot = db.issues_snapshot().unwrap();
        assert_eq!(snapshot.templates[0].next.as_deref(), Some("2026-12-15"));
        assert!(snapshot.issues.iter().all(|issue| issue.title == "Review the week" && issue.status == "todo"));
    }

    #[test]
    fn a_template_needs_a_project_and_a_date_to_repeat() {
        let db = Db::in_memory().unwrap();
        let repeating = |project, next: Option<&str>| TemplateInput {
            name: "Bug".into(),
            project_id: project,
            data: json!({ "title": "Bug" }),
            every: Some(2),
            unit: Some("day".into()),
            next: next.map(str::to_owned),
            ..TemplateInput::default()
        };
        assert!(db.save_template(repeating(None, Some("2026-12-01"))).is_err());
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        assert!(db.save_template(repeating(Some(project.id), None)).is_err());
        assert!(db.save_template(repeating(Some(project.id), Some("2026-12-01"))).is_ok());
        let plain = TemplateInput { name: "Bug report".into(), data: json!({}), ..TemplateInput::default() };
        assert!(db.save_template(plain).is_ok());
    }

    #[test]
    fn an_ended_cycle_hands_open_issues_to_the_next_one() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let first = db.create_cycle(project.id, "", "2026-11-01", "2026-11-14").unwrap();
        let open = db.create_issue(NewIssue { cycle_id: Some(first.id), ..new_issue(project.id, "Open") }).unwrap();
        let done = db
            .create_issue(NewIssue {
                cycle_id: Some(first.id),
                status: Some("done".into()),
                ..new_issue(project.id, "Done")
            })
            .unwrap();

        // Nowhere to go yet, so it waits.
        assert_eq!(db.upkeep("2026-11-20").unwrap().rolled, 0);
        let second = db.create_cycle(project.id, "", "2026-11-15", "2026-11-28").unwrap();
        assert_eq!(db.upkeep("2026-11-20").unwrap().rolled, 1);
        assert_eq!(db.upkeep("2026-11-20").unwrap().rolled, 0);

        let snapshot = db.issues_snapshot().unwrap();
        let cycle_of = |id: i64| snapshot.issues.iter().find(|issue| issue.id == id).unwrap().cycle_id;
        assert_eq!(cycle_of(open.id), Some(second.id));
        assert_eq!(cycle_of(done.id), Some(first.id), "finished work stays where it was done");
    }

    #[test]
    fn stale_issues_close_and_old_closed_ones_archive_only_where_asked() {
        let db = Db::in_memory().unwrap();
        let tidy = db.create_project("Tidy", "TDY", "#fff").unwrap();
        let loose = db.create_project("Loose", "LSE", "#fff").unwrap();
        db.update_project(tidy.id, &patch_of(json!({ "autoCloseDays": 30, "autoArchiveDays": 7 }))).unwrap();
        let stale = db.create_issue(new_issue(tidy.id, "Stale")).unwrap();
        let fresh = db.create_issue(new_issue(tidy.id, "Fresh")).unwrap();
        let closed =
            db.create_issue(NewIssue { status: Some("done".into()), ..new_issue(tidy.id, "Closed") }).unwrap();
        let other = db.create_issue(new_issue(loose.id, "Left alone")).unwrap();
        let long_ago = now() - 40 * 86_400_000;
        {
            let connection = db.lock();
            connection
                .execute("UPDATE issues SET updated = ?1 WHERE id IN (?2, ?3)", [long_ago, stale.id, other.id])
                .unwrap();
            connection.execute("UPDATE issues SET completed = ?1 WHERE id = ?2", [long_ago, closed.id]).unwrap();
        }

        let done = db.upkeep("2026-12-01").unwrap();
        assert_eq!((done.closed, done.archived), (1, 1));
        let snapshot = db.issues_snapshot().unwrap();
        let find = |id: i64| snapshot.issues.iter().find(|issue| issue.id == id).unwrap();
        assert_eq!(find(stale.id).status, "cancelled");
        assert_eq!(find(fresh.id).status, "backlog");
        assert!(find(closed.id).archived.is_some());
        assert_eq!(find(other.id).status, "backlog");

        let restored = db.update_issue(closed.id, &patch_of(json!({ "archived": false }))).unwrap();
        assert_eq!(restored.archived, None);
    }

    #[test]
    fn views_favourites_milestones_and_updates_are_kept() {
        let db = Db::in_memory().unwrap();
        let project = db.create_project("VoxBase", "VOX", "#fff").unwrap();
        let view = db.save_view(None, "Urgent bugs", &json!({ "filters": [{ "field": "priority", "values": [1] }] })).unwrap();
        db.set_favourite(&format!("view:{}", view.id), true).unwrap();
        db.set_favourite(&format!("project:{}", project.id), true).unwrap();
        let milestone = db.save_milestone(None, project.id, "Beta", Some("2027-01-31")).unwrap();
        let issue = db.create_issue(NewIssue { milestone_id: Some(milestone.id), ..new_issue(project.id, "Beta work") }).unwrap();
        db.add_project_update(project.id, "at_risk", "Slipping a week.").unwrap();
        assert!(db.add_project_update(project.id, "fine", "No.").is_err());

        let snapshot = db.issues_snapshot().unwrap();
        assert_eq!(snapshot.views[0].data["filters"][0]["field"], "priority");
        assert_eq!(snapshot.favourites.len(), 2);
        assert_eq!(snapshot.issues[0].milestone_id, Some(milestone.id));
        assert_eq!(snapshot.updates[0].health, "at_risk");

        db.delete_view(view.id).unwrap();
        db.delete_milestone(milestone.id).unwrap();
        let snapshot = db.issues_snapshot().unwrap();
        assert_eq!(snapshot.favourites, [format!("project:{}", project.id)]);
        assert_eq!(snapshot.issues.iter().find(|other| other.id == issue.id).unwrap().milestone_id, None);
    }

    #[test]
    fn an_older_database_gains_statuses_for_its_projects() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(crate::issues::SCHEMA).unwrap();
        connection
            .execute_batch(
                "INSERT INTO projects (key, name, color, created) VALUES ('VOX', 'VoxBase', '#fff', 1);
                 INSERT INTO issues (project_id, number, title, status, sort, created, updated)
                     VALUES (1, 1, 'Old', 'in_review', 0, 1, 1);",
            )
            .unwrap();
        connection.execute_batch(crate::notes::SCHEMA).unwrap();
        connection.execute_batch(crate::links::SCHEMA).unwrap();
        connection.execute_batch(crate::issues::SCHEMA_2).unwrap();
        let issue = load_issue(&connection, 1).unwrap();
        assert_eq!((issue.status.as_str(), issue.status_kind.as_str()), ("in_review", "started"));
    }
}
