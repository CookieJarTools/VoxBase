//! The issue tracker's commands; the work is in `voxbase_core::issues`.

use std::sync::Arc;

use anyhow::Result;
use serde::Deserialize;
use serde_json::{Map, Value};
use voxbase_core::issues::NewIssue;
use voxbase_core::tracker::TemplateInput;

use crate::backend::{Ctx, args, done, reply, unknown};

#[derive(Deserialize)]
struct Id {
    id: i64,
}

#[derive(Deserialize)]
struct ProjectArgs {
    name: String,
    key: String,
    color: String,
}

#[derive(Deserialize)]
struct ManyArgs {
    ids: Vec<i64>,
    patch: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotArgs {
    /// The user's own date, which the back end can't know: upkeep runs as of it.
    #[serde(default)]
    today: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusArgs {
    #[serde(default)]
    id: i64,
    #[serde(default)]
    project_id: i64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    color: String,
    #[serde(default)]
    by: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MilestoneArgs {
    #[serde(default)]
    id: Option<i64>,
    #[serde(default)]
    project_id: i64,
    name: String,
    #[serde(default)]
    target: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelationArgs {
    issue_id: i64,
    other_id: i64,
    kind: String,
}

#[derive(Deserialize)]
struct ViewArgs {
    #[serde(default)]
    id: Option<i64>,
    name: String,
    data: Value,
}

#[derive(Deserialize)]
struct FavouriteArgs {
    target: String,
    on: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateArgs {
    project_id: i64,
    health: String,
    body: String,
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
        "snapshot" => {
            // Other modules ask with no arguments at all, and get the snapshot without the upkeep.
            let today = args::<SnapshotArgs>(value).ok().and_then(|asked| asked.today);
            // Upkeep failing must not keep the issues from showing.
            let upkeep = today.and_then(|today| db.upkeep(&today).ok());
            let mut snapshot = serde_json::to_value(db.issues_snapshot()?)?;
            snapshot["upkeep"] = serde_json::to_value(upkeep)?;
            Ok(snapshot)
        }
        "createProject" => {
            let project: ProjectArgs = args(value)?;
            reply(db.create_project(&project.name, &project.key, &project.color)?)
        }
        "updateProject" => {
            let change: PatchArgs = args(value)?;
            reply(db.update_project(change.id, &change.patch)?)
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
        "updateMany" => {
            let change: ManyArgs = args(value)?;
            reply(db.update_issues(&change.ids, &change.patch)?)
        }
        "createStatus" => {
            let status: StatusArgs = args(value)?;
            reply(db.create_status(status.project_id, &status.name, &status.kind, &status.color)?)
        }
        "updateStatus" => {
            let status: StatusArgs = args(value)?;
            reply(db.update_status(status.id, &status.name, &status.color)?)
        }
        "moveStatus" => {
            let status: StatusArgs = args(value)?;
            db.move_status(status.id, status.by)?;
            done()
        }
        "deleteStatus" => {
            db.delete_status(args::<Id>(value)?.id)?;
            done()
        }
        "saveMilestone" => {
            let milestone: MilestoneArgs = args(value)?;
            reply(db.save_milestone(milestone.id, milestone.project_id, &milestone.name, milestone.target.as_deref())?)
        }
        "deleteMilestone" => {
            db.delete_milestone(args::<Id>(value)?.id)?;
            done()
        }
        "addRelation" => {
            let relation: RelationArgs = args(value)?;
            let (relation, issue) = db.add_relation(relation.issue_id, relation.other_id, &relation.kind)?;
            reply(serde_json::json!({ "relation": relation, "issue": issue }))
        }
        "removeRelation" => {
            db.remove_relation(args::<Id>(value)?.id)?;
            done()
        }
        "saveTemplate" => reply(db.save_template(args::<TemplateInput>(value)?)?),
        "deleteTemplate" => {
            db.delete_template(args::<Id>(value)?.id)?;
            done()
        }
        "saveView" => {
            let view: ViewArgs = args(value)?;
            reply(db.save_view(view.id, &view.name, &view.data)?)
        }
        "deleteView" => {
            db.delete_view(args::<Id>(value)?.id)?;
            done()
        }
        "setFavourite" => {
            let favourite: FavouriteArgs = args(value)?;
            db.set_favourite(&favourite.target, favourite.on)?;
            done()
        }
        "addProjectUpdate" => {
            let update: UpdateArgs = args(value)?;
            reply(db.add_project_update(update.project_id, &update.health, &update.body)?)
        }
        "deleteProjectUpdate" => {
            db.delete_project_update(args::<Id>(value)?.id)?;
            done()
        }
        "delete" => {
            let id = args::<Id>(value)?.id;
            db.delete_issue(id)?;
            db.forget_links(&format!("issue:{id}"))?;
            db.set_favourite(&format!("issue:{id}"), false)?;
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
