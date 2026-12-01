//! Links between things in different modules; the work is in `voxbase_core::links`.

use std::sync::Arc;

use anyhow::Result;
use serde::Deserialize;
use serde_json::Value;

use crate::backend::{Ctx, args, done, reply, unknown};

#[derive(Deserialize)]
struct Of {
    of: String,
}

#[derive(Deserialize)]
struct Pair {
    a: String,
    b: String,
}

pub fn dispatch(ctx: &Arc<Ctx>, command: &str, value: Value) -> Result<Value> {
    let db = &ctx.db;
    match command {
        "of" => reply(db.links_of(&args::<Of>(value)?.of)?),
        "add" => {
            let pair: Pair = args(value)?;
            db.add_link(&pair.a, &pair.b)?;
            ctx.emit("links-changed", [&pair.a, &pair.b]);
            done()
        }
        "remove" => {
            let pair: Pair = args(value)?;
            db.remove_link(&pair.a, &pair.b)?;
            ctx.emit("links-changed", [&pair.a, &pair.b]);
            done()
        }
        "forget" => {
            db.forget_links(&args::<Of>(value)?.of)?;
            done()
        }
        _ => unknown("links", command),
    }
}
