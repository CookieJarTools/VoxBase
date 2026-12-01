//! The issue tracker's commands; the work is in `voxbase_core::issues`.

use std::sync::Arc;

use anyhow::Result;
use serde::Deserialize;
use serde_json::{Map, Value};
use voxbase_core::issues::NewIssue;

use crate::backend::{Ctx, args, done, reply, unknown};

#[derive(Deserialize)]
struct Id {
    id: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectArgs {
    #[serde(default)]
    id: i64,
    name: String,
    #[serde(default)]
    key: String,
    color: String,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
struct LabelArgs {
    #[serde(default)]
    id: i64,
    name: String,
    color: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CycleArgs {
    #[serde(default)]
    id: i64,
    #[serde(default)]
    project_id: i64,
    #[serde(default)]
    name: String,
    starts: String,
    ends: String,
}

#[derive(Deserialize)]
struct PatchArgs {
    id: i64,
    patch: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentArgs {
    issue_id: i64,
    body: String,
}

pub fn dispatch(ctx: &Arc<Ctx>, command: &str, value: Value) -> Result<Value> {
    let db = &ctx.db;
    match command {
        "snapshot" => reply(db.issues_snapshot()?),
        "createProject" => {
            let project: ProjectArgs = args(value)?;
            reply(db.create_project(&project.name, &project.key, &project.color)?)
        }
        "updateProject" => {
            let project: ProjectArgs = args(value)?;
            reply(db.update_project(project.id, &project.name, &project.color, &project.description)?)
        }
        "deleteProject" => {
            db.delete_project(args::<Id>(value)?.id)?;
            done()
        }
        "createLabel" => {
            let label: LabelArgs = args(value)?;
            reply(db.create_label(&label.name, &label.color)?)
        }
        "updateLabel" => {
            let label: LabelArgs = args(value)?;
            reply(db.update_label(label.id, &label.name, &label.color)?)
        }
        "deleteLabel" => {
            db.delete_label(args::<Id>(value)?.id)?;
            done()
        }
        "createCycle" => {
            let cycle: CycleArgs = args(value)?;
            reply(db.create_cycle(cycle.project_id, &cycle.name, &cycle.starts, &cycle.ends)?)
        }
        "updateCycle" => {
            let cycle: CycleArgs = args(value)?;
            reply(db.update_cycle(cycle.id, &cycle.name, &cycle.starts, &cycle.ends)?)
        }
        "deleteCycle" => {
            db.delete_cycle(args::<Id>(value)?.id)?;
            done()
        }
        "create" => reply(db.create_issue(args::<NewIssue>(value)?)?),
        "update" => {
            let change: PatchArgs = args(value)?;
            reply(db.update_issue(change.id, &change.patch)?)
        }
        "delete" => {
            let id = args::<Id>(value)?.id;
            db.delete_issue(id)?;
            db.forget_links(&format!("issue:{id}"))?;
            done()
        }
        "detail" => reply(db.issue_detail(args::<Id>(value)?.id)?),
        "addComment" => {
            let comment: CommentArgs = args(value)?;
            reply(db.add_comment(comment.issue_id, &comment.body)?)
        }
        "deleteComment" => {
            db.delete_comment(args::<Id>(value)?.id)?;
            done()
        }
        _ => unknown("issues", command),
    }
}
