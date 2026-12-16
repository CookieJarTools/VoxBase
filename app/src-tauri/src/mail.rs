//! The mail module's commands. The work is in the `voxbase_mail` crate: this file holds the store's
//! connection, keeps one sync worker per account running through the hub, and turns what the window asks
//! for into calls on the store.
//!
//! No command ever returns a password or a sign-in token, and none goes into an event or an error.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use voxbase_mail::config::{self, Account, Auth, Server, Settings};
use voxbase_mail::conversations::{self, Conversation, Me};
use voxbase_mail::credentials::Vault;
use voxbase_mail::hub::{self, Hub};
use voxbase_mail::mail::compose::{self, Draft, DraftAttachment};
use voxbase_mail::mail::{self, Secret, oauth, parse};
use voxbase_mail::paths::{self, Paths};
use voxbase_mail::rusqlite::{Connection, params};
use voxbase_mail::store::{self, Category, Filter, Op, Outgoing, Role, View};
use voxbase_mail::{html, preview, quotes};

use crate::backend::{Ctx, args, done, reply, unknown};
use crate::editor::open_with_desktop;

/// How many older messages "Download more" fetches for each folder.
const OLDER_BATCH: i64 = 500;
/// What the module keeps between commands.
pub struct State {
    paths: Paths,
    vault: Arc<Vault>,
    db: Mutex<Connection>,
    hub: Arc<Hub>,
    /// Drafts of messages waiting in the outbox, so Undo brings back exactly what was written.
    pending_drafts: Mutex<Vec<(i64, Draft)>>,
    /// The remote images of the message last opened, in the order of their placeholders in its page.
    remote_images: Mutex<(i64, Vec<String>)>,
    /// The last lines of messages already read, by message, for spotting a sender's signature in the next.
    remembered: Mutex<HashMap<i64, Vec<String>>>,
}

/// How many of a sender's other messages their signature is looked for in.
const SIGNATURE_SAMPLES: i64 = 6;

impl State {
    pub fn new(ctx: &Arc<Ctx>) -> Result<Self> {
        // Postie's settings and saved sign-ins are used in place when Postie is set up here, so both apps
        // show the same accounts. The mail store is always our own.
        let paths = Paths::detect(ctx.home.join("mail"));
        if paths.shared().is_some() {
            seed(&paths.database(), paths::postie_database().as_deref());
        }
        let mut db = store::open(&paths.database()).context("the mail store couldn't be opened")?;
        match store::repair_html_previews(&mut db) {
            Ok(0) => {}
            Ok(fixed) => eprintln!("mail: turned {fixed} HTML previews into text"),
            Err(err) => eprintln!("mail: couldn't repair HTML previews: {err:#}"),
        }
        let vault = Arc::new(Vault::new(paths.clone()));
        // The hub's thread reads sync states through a connection of its own.
        let status_db = Mutex::new(store::open(&paths.database())?);
        let events = ctx.clone();
        let hub = Hub::start(paths.clone(), vault.clone(), move |event| match event {
            hub::Event::Changed => events.emit("mail-changed", Value::Null),
            hub::Event::Status => {
                if let Ok(statuses) = store::statuses(&lock(&status_db)) {
                    events.emit("mail-status", camel(json!(statuses)));
                }
            }
            hub::Event::NewMail { account, items, notify } => {
                let items: Vec<Value> = items
                    .iter()
                    .map(|item| {
                        json!({
                            "id": item.id,
                            "from": item.from,
                            "subject": item.subject,
                            "snippet": item.snippet,
                            "category": item.category,
                        })
                    })
                    .collect();
                events.emit("mail-new", json!({ "account": account, "items": items, "notify": notify }));
            }
            hub::Event::Open { message } => events.emit("mail-open", json!({ "id": message })),
            hub::Event::SendFailed { subject, error } => {
                events.emit("mail-send-failed", json!({ "subject": subject, "error": error }));
            }
        });
        Ok(Self {
            paths,
            vault,
            db: Mutex::new(db),
            hub,
            pending_drafts: Mutex::new(Vec::new()),
            remote_images: Mutex::new((0, Vec::new())),
            remembered: Mutex::default(),
        })
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        lock(&self.db)
    }
}

/// The first time only, starts our store as a copy of Postie's so its mail needn't download again. A
/// copy that fails is no loss: the store starts empty and syncs as usual.
fn seed(ours: &Path, theirs: Option<&Path>) {
    let Some(theirs) = theirs.filter(|theirs| theirs.is_file() && !ours.exists()) else { return };
    if let Err(err) = store::seed_from(theirs, ours) {
        eprintln!("mail: couldn't start from Postie's downloaded mail ({err:#}); downloading it again");
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---------- names: the crate writes `snake_case`, the window reads `camelCase` ----------

fn rename(value: Value, key: fn(&str) -> String) -> Value {
    match value {
        Value::Object(map) => Value::Object(map.into_iter().map(|(k, v)| (key(&k), rename(v, key))).collect()),
        Value::Array(items) => Value::Array(items.into_iter().map(|item| rename(item, key)).collect()),
        other => other,
    }
}

fn camel(value: Value) -> Value {
    rename(value, |key| {
        let mut out = String::with_capacity(key.len());
        let mut upper = false;
        for c in key.chars() {
            match c {
                '_' => upper = true,
                c if std::mem::take(&mut upper) => out.extend(c.to_uppercase()),
                c => out.push(c),
            }
        }
        out
    })
}

fn snake(value: Value) -> Value {
    rename(value, |key| {
        let mut out = String::with_capacity(key.len() + 4);
        for c in key.chars() {
            if c.is_ascii_uppercase() {
                out.push('_');
            }
            out.push(c.to_ascii_lowercase());
        }
        out
    })
}

fn to_window(value: impl serde::Serialize) -> Result<Value> {
    Ok(camel(serde_json::to_value(value)?))
}

fn from_window<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(snake(value)).context("the arguments don't fit this command")
}

// ---------- arguments ----------

#[derive(Deserialize)]
struct Id {
    id: i64,
}

#[derive(Deserialize)]
struct AccountId {
    id: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum ViewArgs {
    Folder { id: i64 },
    Unified { role: Role },
    Flagged,
}

#[derive(Deserialize)]
struct ListArgs {
    view: ViewArgs,
    #[serde(default)]
    category: Option<Category>,
    #[serde(default)]
    filter: Filter,
    #[serde(default)]
    search: String,
    #[serde(default)]
    everywhere: bool,
    #[serde(default)]
    limit: Option<i64>,
    /// One row per conversation rather than per message.
    #[serde(default)]
    conversations: bool,
}

/// The message or messages a change is for: one `id`, or `ids` for a conversation or a selection.
#[derive(Deserialize)]
struct Targets {
    #[serde(default)]
    id: Option<i64>,
    #[serde(default)]
    ids: Vec<i64>,
}

impl Targets {
    fn all(self) -> Vec<i64> {
        self.id.into_iter().chain(self.ids).collect()
    }
}

#[derive(Deserialize)]
struct SeenArgs {
    ids: Vec<i64>,
    seen: bool,
}

#[derive(Deserialize)]
struct FlagArgs {
    #[serde(flatten)]
    targets: Targets,
    flagged: bool,
}

#[derive(Deserialize)]
struct MoveArgs {
    #[serde(flatten)]
    targets: Targets,
    folder: i64,
}

#[derive(Deserialize)]
struct CategoryArgs {
    id: i64,
    category: Category,
}

#[derive(Deserialize)]
struct OlderArgs {
    folders: Vec<i64>,
    #[serde(default)]
    all: bool,
}

#[derive(Deserialize)]
struct PartArgs {
    id: i64,
    index: usize,
    #[serde(default)]
    path: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct NewDraftArgs {
    account: Option<String>,
    to: String,
    subject: String,
    body: String,
}

#[derive(Deserialize)]
struct ReplyArgs {
    id: i64,
    #[serde(default)]
    all: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftArgs {
    #[serde(default)]
    draft_id: Option<i64>,
    draft: Value,
}

#[derive(Deserialize)]
struct QueryArgs {
    query: String,
}

#[derive(Deserialize)]
struct PathsArgs {
    paths: Vec<String>,
}

#[derive(Deserialize)]
struct UrlArgs {
    url: String,
}

#[derive(Deserialize)]
struct EmailArgs {
    email: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveAccountArgs {
    account: Value,
    /// Only ever travels this way. Empty keeps the saved one.
    #[serde(default)]
    password: String,
    /// Go through Microsoft's sign-in again even though nothing about the account changed.
    #[serde(default)]
    sign_in_again: bool,
}

#[derive(Deserialize)]
struct MoveAccountArgs {
    from: usize,
    to: usize,
}

#[derive(Deserialize)]
struct SettingsArgs {
    settings: Value,
}

#[derive(Deserialize)]
struct TrustArgs {
    sender: String,
    trusted: bool,
}

// ---------- the commands ----------

pub fn dispatch(ctx: &Arc<Ctx>, state: &State, command: &str, value: Value) -> Result<Value> {
    match command {
        "snapshot" => snapshot(state, value.get("conversations").and_then(Value::as_bool).unwrap_or(false)),
        "list" => list(state, args(value)?),
        "open" => open(state, args::<Id>(value)?.id),
        "thread" => thread(state, args::<Id>(value)?.id),
        "image" => image(state, args(value)?),

        "markSeen" => {
            let SeenArgs { ids, seen } = args(value)?;
            let marked = store::mark_seen(&mut state.db(), &ids, seen)?;
            changed(state)?;
            reply(json!({ "ids": marked }))
        }
        "markAllSeen" => mark_all_seen(state, args(value)?),
        "flag" => {
            let FlagArgs { targets, flagged } = args(value)?;
            queue_all(state, targets.all(), Op::Flagged(flagged))
        }
        "archive" => queue_all(state, args::<Targets>(value)?.all(), Op::Archive),
        "delete" => queue_all(state, args::<Targets>(value)?.all(), Op::Delete),
        "junk" => junk(state, args::<Targets>(value)?.all()),
        "move" => {
            let MoveArgs { targets, folder } = args(value)?;
            queue_all(state, targets.all(), Op::Move { to: folder })
        }
        "setCategory" => set_category(state, args(value)?),
        "sync" => {
            state.hub.sync_now();
            done()
        }
        "downloadOlder" => download_older(state, args(value)?),

        "newDraft" => new_draft(state, args(value)?),
        "compose" => compose_link(state, &args::<UrlArgs>(value)?.url),
        "reply" => reply_draft(state, args(value)?),
        "forward" => forward_draft(state, args::<Id>(value)?.id),
        "saveDraft" => save_draft(state, args(value)?),
        "deleteDraft" => {
            store::delete_draft(&state.db(), args::<Id>(value)?.id)?;
            changed(state)
        }
        "send" => send(state, args(value)?),
        "undoSend" => undo_send(state, args::<Id>(value)?.id),
        "retrySend" => {
            store::retry_send(&state.db(), args::<Id>(value)?.id)?;
            changed(state)
        }
        "contacts" => {
            let found = store::suggest_contacts(&state.db(), &args::<QueryArgs>(value)?.query, 8)?;
            reply(found.into_iter().map(|(name, addr)| json!({ "name": name, "addr": addr })).collect::<Vec<_>>())
        }
        "attach" => attach(args(value)?),

        "saveAttachment" => save_attachment(state, args(value)?),
        "openAttachment" => open_attachment(state, args(value)?),
        "previewAttachment" => preview_attachment(state, args(value)?),
        "openInBrowser" => open_in_browser(state, args::<Id>(value)?.id),

        "presets" => presets(),
        "guessServers" => guess_servers(&args::<EmailArgs>(value)?.email),
        "saveAccount" => save_account(ctx, state, args(value)?),
        "removeAccount" => remove_account(state, &args::<AccountId>(value)?.id),
        "moveAccount" => move_account(state, args(value)?),
        "saveSettings" => save_settings(state, args(value)?),
        "trustSender" => trust_sender(state, args(value)?),
        "secretStore" => reply(state.vault.location()),
        _ => unknown("mail", command),
    }
}

/// Wakes the workers for what was just queued and tells the window the store changed.
fn changed(state: &State) -> Result<Value> {
    state.hub.wake();
    state.hub.changed();
    done()
}

/// The settings as they are on disk now: when they are Postie's file, Postie may have changed them.
fn settings(state: &State) -> Settings {
    state.hub.refresh();
    state.hub.settings()
}

/// Your own address in each account, to tell your messages in a conversation from everyone else's.
fn me(settings: &Settings) -> Me {
    settings.accounts.iter().map(|account| (account.id.clone(), account.email.clone())).collect()
}

fn snapshot(state: &State, by_thread: bool) -> Result<Value> {
    let settings = settings(state);
    let db = state.db();
    let folders: Vec<Value> = store::folder_counts(&db, by_thread)?
        .iter()
        .map(|folder| {
            let mut value = serde_json::to_value(folder)?;
            value["depth"] = json!(folder.depth());
            value["on_server_only"] = json!(folder.on_server_only());
            value["downloading"] = json!(folder.downloading());
            Ok(value)
        })
        .collect::<Result<_>>()?;
    let drafts: Vec<Value> = store::drafts(&db)?
        .into_iter()
        .filter_map(|(id, data, updated)| {
            let draft: Draft = serde_json::from_str(&data).ok()?;
            Some(json!({ "id": id, "draft": draft, "updated": updated }))
        })
        .collect();
    // Said plainly on the settings screen: whose files the accounts live in.
    let shared = state
        .paths
        .shared()
        .map(|_| json!({ "settings": state.paths.settings_file(), "credentials": state.paths.credentials_file() }));
    Ok(camel(json!({
        "settings": settings,
        "folders": folders,
        "statuses": store::statuses(&db)?,
        "outbox": store::outbox(&db)?,
        "drafts": drafts,
        "unread": store::unread_in_inboxes(&db, settings.split_inbox, by_thread)?,
        "microsoft": oauth::available(),
        "shared": shared,
        "data_dir": state.paths.root(),
    })))
}

fn view_of(args: ViewArgs) -> View {
    match args {
        ViewArgs::Folder { id } => View::Folder(id),
        ViewArgs::Unified { role } => View::Unified(role),
        ViewArgs::Flagged => View::Flagged,
    }
}

fn list(state: &State, args: ListArgs) -> Result<Value> {
    let view = view_of(args.view);
    let limit = args.limit.unwrap_or(400).clamp(1, 20_000);
    if !args.conversations {
        let found = store::list(&state.db(), &view, args.category, args.filter, &args.search, args.everywhere, limit)?;
        return to_window(found.into_iter().map(Conversation::single).collect::<Vec<_>>());
    }
    let me = me(&state.hub.settings());
    let mut db = state.db();
    // Mail saved before conversations existed, the first time only.
    let placed = conversations::thread_unthreaded(&mut db, &me)?;
    if placed > 0 {
        eprintln!("mail: put {placed} messages into conversations");
    }
    let found = conversations::list_conversations(
        &db,
        &view,
        args.category,
        args.filter,
        &args.search,
        args.everywhere,
        limit,
        &me,
    )?;
    to_window(found)
}

/// The conversation a message is in, oldest first, with what is still in the outbox for it at the end.
fn thread(state: &State, id: i64) -> Result<Value> {
    let me = me(&state.hub.settings());
    let db = state.db();
    let messages = conversations::thread_messages(&db, id, &me)?;
    let ids: Vec<i64> = messages.iter().map(|message| message.summary.id).collect();
    // The names of the files in each message, for the list's hover card.
    let files: HashMap<i64, Vec<String>> = messages
        .iter()
        .filter(|message| message.summary.attachments)
        .filter_map(|message| {
            let raw = store::raw(&db, message.summary.id).ok()??;
            let names =
                parse::body(&raw).attachments.into_iter().filter(|file| !file.inline).map(|file| file.name).collect();
            Some((message.summary.id, names))
        })
        .collect();
    let sending: Vec<Value> = store::outbox(&db)?
        .into_iter()
        .filter(|outgoing| outgoing.replying_to.is_some_and(|to| ids.contains(&to)))
        .map(|outgoing| {
            let parsed = parse::parse(&outgoing.raw, outgoing.send_after);
            json!({
                "id": outgoing.id,
                "subject": outgoing.subject,
                "recipients": outgoing.recipients,
                "send_after": outgoing.send_after,
                "state": outgoing.state,
                "snippet": parsed.snippet,
            })
        })
        .collect();
    Ok(camel(json!({ "messages": messages, "sending": sending, "files": files })))
}

/// Marks read every unread message the list shows, not only the page of it in the window.
fn mark_all_seen(state: &State, args: ListArgs) -> Result<Value> {
    let marked = {
        let mut db = state.db();
        let ids =
            store::unread_in_view(&db, &view_of(args.view), args.category, args.filter, &args.search, args.everywhere)?;
        store::mark_seen(&mut db, &ids, true)?
    };
    changed(state)?;
    reply(json!({ "ids": marked }))
}

/// Marks a message changed here at once and queues the same change for its server.
fn queue(state: &State, id: i64, op: Op) -> Result<()> {
    let db = state.db();
    let Some(detail) = store::detail(&db, id)? else { return Ok(()) };
    match &op {
        Op::Seen(seen) => store::set_seen(&db, id, *seen)?,
        Op::Flagged(flagged) => store::set_flagged(&db, id, *flagged)?,
        Op::Move { .. } | Op::Archive | Op::Delete => store::hide(&db, id)?,
        Op::Answered | Op::FetchBody => {}
    }
    store::queue(&db, &detail.summary.account, id, &op)
}

/// Everything the reading pane shows for one message. Opening it marks it read when the settings say
/// so, and asks for its body when only the headers are here.
fn open(state: &State, id: i64) -> Result<Value> {
    let settings = state.hub.settings();
    let (detail, raw) = {
        let db = state.db();
        let Some(mut detail) = store::detail(&db, id)? else { bail!("That message isn't here any more.") };
        let mut wake = false;
        if !detail.summary.seen && settings.mark_read_on_open {
            store::set_seen(&db, id, true)?;
            store::queue(&db, &detail.summary.account, id, &Op::Seen(true))?;
            detail.summary.seen = true;
            wake = true;
        }
        if !detail.has_body {
            let asked = store::pending_ops(&db, &detail.summary.account)?
                .iter()
                .any(|op| op.message == id && matches!(op.op, Op::FetchBody));
            if !asked {
                store::queue(&db, &detail.summary.account, id, &Op::FetchBody)?;
                wake = true;
            }
        }
        let raw = store::raw(&db, id)?;
        drop(db);
        if wake {
            state.hub.wake();
            state.hub.changed();
        }
        (detail, raw)
    };

    let mut out = json!({
        "detail": detail,
        "loaded": raw.is_some(),
        "trusted": settings.shows_images_from(&detail.summary.from_addr),
    });
    let Some(raw) = raw else { return Ok(camel(out)) };
    let body = parse::body(&raw);
    let simplified = match (&body.html, &body.text) {
        (Some(page), _) => html::simplified_from_html(page),
        (None, Some(text)) => html::simplified_from_text(text),
        (None, None) => Vec::new(),
    };
    let known = signature_lines(state, id, &detail.summary.from_addr);
    out["fold"] = json!(quotes::fold(&simplified, &detail.summary.subject, &known));
    out["simplified"] = json!(simplified);
    // The sender's own plain-text version, when the message carries one beside its HTML.
    if let (Some(_), Some(text)) = (&body.html, &body.text) {
        out["plain"] = json!(html::simplified_from_text(text));
    }
    let mut remote = Vec::new();
    if let Some(page) = &body.html {
        let original = html::original(page, &parse::inline_images(&raw));
        out["original"] =
            json!({ "page": original.page, "remote_images": original.remote_images.len(), "links": original.links });
        remote = original.remote_images;
    }
    *lock(&state.remote_images) = (id, remote);
    let attachments: Vec<&parse::Attachment> =
        body.attachments.iter().filter(|attachment| !attachment.inline).collect();
    out["attachments"] = json!(attachments);
    out["unsubscribe"] = json!(body.list_unsubscribe.as_deref().and_then(html::safe_link));
    Ok(camel(out))
}

/// What the sender wrote at the end of their last few other messages, which is where their signature is.
fn signature_lines(state: &State, id: i64, sender: &str) -> HashSet<String> {
    let others: Vec<(i64, String)> = {
        let db = state.db();
        let Ok(mut stmt) = db.prepare(
            "SELECT m.id, m.subject FROM messages m WHERE lower(m.from_addr) = lower(?1) AND m.id != ?2 AND m.has_body
             ORDER BY m.date DESC LIMIT ?3",
        ) else {
            return HashSet::new();
        };
        stmt.query_map(params![sender, id, SIGNATURE_SAMPLES], |row| Ok((row.get(0)?, row.get(1)?)))
            .map(|rows| rows.filter_map(Result::ok).collect())
            .unwrap_or_default()
    };
    let mut known = HashSet::new();
    for (other, subject) in others {
        let cached = lock(&state.remembered).get(&other).cloned();
        let lines = match cached {
            Some(lines) => lines,
            None => {
                let Ok(Some(raw)) = store::raw(&state.db(), other) else { continue };
                let body = parse::body(&raw);
                let simplified = match (&body.html, &body.text) {
                    (Some(page), _) => html::simplified_from_html(page),
                    (None, Some(text)) => html::simplified_from_text(text),
                    (None, None) => Vec::new(),
                };
                let lines = quotes::remembered(&simplified, &subject);
                let mut remembered = lock(&state.remembered);
                if remembered.len() > 4000 {
                    remembered.clear();
                }
                remembered.insert(other, lines.clone());
                lines
            }
        };
        known.extend(lines);
    }
    known
}

/// One remote image of a message, fetched on request and handed back as a `data:` address. The window
/// names it by its place in the message, never by an address of its own choosing.
fn image(state: &State, args: PartArgs) -> Result<Value> {
    let known = {
        let cached = lock(&state.remote_images);
        (cached.0 == args.id).then(|| cached.1.clone())
    };
    let urls = match known {
        Some(urls) => urls,
        None => {
            let raw = store::raw(&state.db(), args.id)?.context("That message hasn't downloaded yet.")?;
            let page = parse::body(&raw).html.unwrap_or_default();
            html::original(&page, &[]).remote_images
        }
    };
    let url = urls.get(args.index).context("That message has no such image.")?;
    reply(json!({ "url": html::fetch_image(url)? }))
}

fn junk(state: &State, ids: Vec<i64>) -> Result<Value> {
    for id in ids {
        let folder = {
            let db = state.db();
            let Some(detail) = store::detail(&db, id)? else { continue };
            store::folder_by_role(&db, &detail.summary.account, Role::Junk)?
        };
        let Some((folder, _)) = folder else { bail!("This account has no Junk folder.") };
        queue(state, id, Op::Move { to: folder })?;
    }
    changed(state)
}

/// Queues the same change for each message, then tells the workers and the window once.
fn queue_all(state: &State, ids: Vec<i64>, op: Op) -> Result<Value> {
    for id in ids {
        queue(state, id, op.clone())?;
    }
    changed(state)
}

/// Files a message's sender under Primary or Other from now on, and moves their mail that is already here.
fn set_category(state: &State, args: CategoryArgs) -> Result<Value> {
    let sender = {
        let db = state.db();
        let Some(detail) = store::detail(&db, args.id)? else { return done() };
        store::set_sender_category(&db, &detail.summary.from_addr, args.category)?;
        detail.summary.sender().to_owned()
    };
    state.hub.changed();
    reply(json!({ "sender": sender }))
}

fn download_older(state: &State, args: OlderArgs) -> Result<Value> {
    let count = if args.all { store::ALL_OLDER } else { OLDER_BATCH };
    {
        let db = state.db();
        for folder in args.folders {
            store::request_older(&db, folder, count)?;
        }
    }
    changed(state)
}

// ---------- writing ----------

fn account(state: &State, id: &str) -> Result<Account> {
    state.hub.settings().account(id).cloned().context("That account isn't set up any more.")
}

fn new_draft(state: &State, args: NewDraftArgs) -> Result<Value> {
    let settings = state.hub.settings();
    let account = args
        .account
        .as_deref()
        .and_then(|id| settings.account(id))
        .or(settings.accounts.first())
        .context("Add an account first.")?;
    let mut draft = compose::new_message(account);
    draft.to = args.to;
    draft.subject = args.subject;
    if !args.body.is_empty() {
        draft.body = format!("{}{}", args.body, draft.body);
    }
    to_window(draft)
}

/// A new message from a `mailto:` link, wherever it was clicked.
fn compose_link(state: &State, url: &str) -> Result<Value> {
    if !url.trim().to_ascii_lowercase().starts_with("mailto:") {
        bail!("That isn't a mailto link.");
    }
    let settings = state.hub.settings();
    let account = settings.accounts.first().context("Add an account first.")?;
    to_window(compose::from_mailto(account, url))
}

/// The text of a message for quoting: its plain part, or its HTML flattened.
fn quotable(raw: Option<&[u8]>) -> String {
    let Some(raw) = raw else { return String::new() };
    let body = parse::body(raw);
    body.text.or_else(|| body.html.map(|page| html::to_plain(&page))).unwrap_or_default()
}

fn reply_draft(state: &State, args: ReplyArgs) -> Result<Value> {
    let (detail, raw) = {
        let db = state.db();
        (store::detail(&db, args.id)?.context("That message isn't here any more.")?, store::raw(&db, args.id)?)
    };
    let account = account(state, &detail.summary.account)?;
    to_window(compose::reply(&account, &detail, &quotable(raw.as_deref()), args.all))
}

fn forward_draft(state: &State, id: i64) -> Result<Value> {
    let (detail, raw) = {
        let db = state.db();
        (store::detail(&db, id)?.context("That message isn't here any more.")?, store::raw(&db, id)?)
    };
    let account = account(state, &detail.summary.account)?;
    // The original's attachments go along, as files a draft can point at.
    let mut attachments = Vec::new();
    if let Some(raw) = &raw {
        let dir = state.paths.forwarded_dir().join(id.to_string());
        for attachment in parse::body(raw).attachments.iter().filter(|attachment| !attachment.inline) {
            let Some((name, bytes)) = parse::attachment(raw, attachment.index) else { continue };
            let path = dir.join(sanitize(&name));
            if std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&path, &bytes)).is_ok() {
                attachments.push(DraftAttachment { name, path, size: bytes.len() as u64 });
            }
        }
    }
    to_window(compose::forward(&account, &detail, &quotable(raw.as_deref()), attachments))
}

/// Keeps a draft, or drops it when there's nothing in it worth keeping. Returns its id, or null.
fn save_draft(state: &State, args: DraftArgs) -> Result<Value> {
    let draft: Draft = from_window(args.draft)?;
    let db = state.db();
    if draft.is_empty() {
        if let Some(id) = args.draft_id {
            store::delete_draft(&db, id)?;
        }
        drop(db);
        state.hub.changed();
        return reply(Value::Null);
    }
    let id = store::save_draft(&db, args.draft_id, &serde_json::to_string(&draft)?)?;
    drop(db);
    state.hub.changed();
    reply(id)
}

fn send(state: &State, args: DraftArgs) -> Result<Value> {
    let draft: Draft = from_window(args.draft)?;
    let settings = state.hub.settings();
    let account = settings.account(&draft.account).context("Choose an account to send from.")?;
    let built = compose::build(account, &draft)?;
    let delay = i64::from(settings.undo_send_seconds);
    let subject = if draft.subject.trim().is_empty() { "(no subject)" } else { draft.subject.as_str() };
    let id = {
        let db = state.db();
        let id = store::queue_send(
            &db,
            &account.id,
            &built.raw,
            &built.sender,
            &built.recipients,
            subject,
            draft.replying_to,
            store::now() + delay,
        )
        .context("the message couldn't be queued")?;
        if let Some(draft_id) = args.draft_id {
            store::delete_draft(&db, draft_id)?;
        }
        id
    };
    let mut pending = lock(&state.pending_drafts);
    pending.push((id, draft));
    // Only the newest few can still be taken back.
    let extra = pending.len().saturating_sub(20);
    pending.drain(..extra);
    drop(pending);
    changed(state)?;
    reply(json!({ "id": id, "undoSeconds": delay }))
}

/// Takes a message back out of the outbox and hands back its draft to carry on writing.
fn undo_send(state: &State, id: i64) -> Result<Value> {
    let Some(outgoing) = store::cancel_send(&state.db(), id)? else { bail!("Too late, it has already gone.") };
    let kept = {
        let mut pending = lock(&state.pending_drafts);
        pending.iter().position(|(pending_id, _)| *pending_id == id).map(|index| pending.remove(index).1)
    };
    state.hub.changed();
    to_window(kept.unwrap_or_else(|| draft_from_raw(&outgoing)))
}

/// A draft rebuilt from an outbox message whose own draft was lost when VoxBase was closed.
fn draft_from_raw(outgoing: &Outgoing) -> Draft {
    let parsed = parse::parse(&outgoing.raw, store::now());
    let body = parse::body(&outgoing.raw);
    let people = |list: &[(String, String)]| list.iter().map(compose::format_person).collect::<Vec<_>>().join(", ");
    Draft {
        account: outgoing.account.clone(),
        to: people(&parsed.to),
        cc: people(&parsed.cc),
        subject: parsed.subject,
        body: body.text.unwrap_or_default(),
        in_reply_to: parsed.in_reply_to,
        references: parsed.references,
        replying_to: outgoing.replying_to,
        ..Default::default()
    }
}

fn attach(args: PathsArgs) -> Result<Value> {
    let mut attachments = Vec::new();
    for path in args.paths {
        let path = PathBuf::from(path);
        let meta = std::fs::metadata(&path).with_context(|| format!("{} couldn't be read", path.display()))?;
        if !meta.is_file() {
            bail!("{} isn't a file.", path.display());
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        attachments.push(DraftAttachment { name, path, size: meta.len() });
    }
    to_window(attachments)
}

// ---------- attachments ----------

fn sanitize(name: &str) -> String {
    let clean: String =
        name.chars()
            .map(|c| {
                if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                    '_'
                } else {
                    c
                }
            })
            .collect();
    let clean = clean.trim().trim_end_matches('.').to_owned();
    if clean.is_empty() || clean == ".." { "attachment".into() } else { clean }
}

fn attachment(state: &State, id: i64, index: usize) -> Result<(String, Vec<u8>)> {
    let raw = store::raw(&state.db(), id)?;
    raw.and_then(|raw| parse::attachment(&raw, index)).context("That attachment hasn't downloaded yet.")
}

/// A path in `dir` for `name` that doesn't overwrite a file already there.
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let name = sanitize(name);
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem.to_owned(), format!(".{extension}")),
        _ => (name.clone(), String::new()),
    };
    (1..)
        .map(|n| if n == 1 { dir.join(&name) } else { dir.join(format!("{stem} ({n}){extension}")) })
        .find(|path| !path.exists())
        .expect("an unused name")
}

/// Saves to the path the save dialog gave, or into Downloads when there was no dialog to ask.
fn save_attachment(state: &State, args: PartArgs) -> Result<Value> {
    let (name, bytes) = attachment(state, args.id, args.index)?;
    let path = match args.path {
        Some(path) => PathBuf::from(path),
        None => {
            let dir = paths::downloads_dir().context("There is no Downloads folder to save into.")?;
            free_path(&dir, &name)
        }
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, bytes).with_context(|| format!("{} couldn't be written", path.display()))?;
    reply(json!({ "path": path }))
}

fn open_attachment(state: &State, args: PartArgs) -> Result<Value> {
    let (name, bytes) = attachment(state, args.id, args.index)?;
    let dir = state.paths.temp_dir().join(args.id.to_string());
    let path = dir.join(sanitize(&name));
    std::fs::create_dir_all(&dir)?;
    std::fs::write(&path, bytes)?;
    open_with_desktop(&path.to_string_lossy()).with_context(|| format!("{name} couldn't be opened"))?;
    done()
}

/// An attachment to look at without saving it: a picture, the pages of a PDF, a table, or text.
fn preview_attachment(state: &State, args: PartArgs) -> Result<Value> {
    let raw = store::raw(&state.db(), args.id)?.context("That attachment hasn't downloaded yet.")?;
    let (name, bytes) = parse::attachment(&raw, args.index).context("That message has no such attachment.")?;
    let mime = parse::body(&raw)
        .attachments
        .into_iter()
        .find(|attachment| attachment.index == args.index)
        .map(|attachment| attachment.mime)
        .unwrap_or_default();
    let mut shown = serde_json::to_value(preview::of(&name, &mime, &bytes))?;
    shown["name"] = json!(name);
    reply(shown)
}

/// Writes the message's own HTML to a file and opens it in the browser, for mail that needs a real one.
fn open_in_browser(state: &State, id: i64) -> Result<Value> {
    let raw = store::raw(&state.db(), id)?.context("That message hasn't downloaded yet.")?;
    let page = parse::body(&raw).html.context("That message has no HTML version.")?;
    let path = state.paths.temp_dir().join(format!("message-{id}.html"));
    paths::write_atomic(&path, page.as_bytes())?;
    open_with_desktop(&path.to_string_lossy()).context("the browser couldn't be opened")?;
    done()
}

// ---------- accounts and settings ----------

fn presets() -> Result<Value> {
    let server = |(host, port, security): (&str, u16, config::Security)| json!({ "host": host, "port": port, "security": security });
    reply(
        config::PRESETS
            .iter()
            .map(|preset| {
                json!({
                    "name": preset.name,
                    "domains": preset.domains,
                    "imap": server(preset.imap),
                    "smtp": server(preset.smtp),
                    "serverSavesSent": preset.server_saves_sent,
                    "hint": preset.hint,
                    "microsoft": preset.name == "Outlook",
                })
            })
            .collect::<Vec<_>>(),
    )
}

/// The servers to try for an address: its provider's, or `imap.` and `smtp.` on its domain.
fn guess_servers(email: &str) -> Result<Value> {
    let preset = config::preset_for(email);
    let (imap, smtp) = match preset {
        Some(preset) => (
            Server::new(preset.imap.0, preset.imap.1, preset.imap.2),
            Server::new(preset.smtp.0, preset.smtp.1, preset.smtp.2),
        ),
        None => config::guess_servers(email),
    };
    let microsoft = preset.is_some_and(|preset| preset.name == "Outlook");
    reply(json!({
        "imap": imap,
        "smtp": smtp,
        "serverSavesSent": preset.is_some_and(|preset| preset.server_saves_sent),
        "auth": if microsoft { Auth::Microsoft } else { Auth::Password },
        "preset": preset.map(|preset| preset.name),
        "hint": preset.map(|preset| preset.hint),
    }))
}

fn progress(ctx: &Ctx, task: &str, message: &str) {
    ctx.emit("mail-progress", json!({ "task": task, "message": message }));
}

/// Adds an account or saves changes to one. Anything that changes how it signs in is tried against the
/// servers first, so a wrong password or server never gets saved.
fn save_account(ctx: &Ctx, state: &State, args: SaveAccountArgs) -> Result<Value> {
    let mut account: Account = from_window(args.account)?;
    account.email = account.email.trim().to_owned();
    account.name = account.name.trim().to_owned();
    account.imap.host = account.imap.host.trim().to_owned();
    account.smtp.host = account.smtp.host.trim().to_owned();
    if !account.email.contains('@') {
        bail!("Enter your email address.");
    }
    if account.imap.host.is_empty() || account.smtp.host.is_empty() {
        bail!("Enter the IMAP and SMTP servers.");
    }
    if account.username.trim().is_empty() {
        account.username = account.email.clone();
    }

    let mut settings = settings(state);
    let existing = settings.account(&account.id).cloned();
    if existing.is_none() {
        if settings.accounts.iter().any(|other| other.email.eq_ignore_ascii_case(&account.email)) {
            bail!("{} is already set up.", account.email);
        }
        account.id = config::new_account_id();
    }
    // Whether anything the servers care about is new.
    let sign_in = |account: &Account| {
        (account.email.clone(), account.username.clone(), account.auth, account.imap.clone(), account.smtp.clone())
    };
    let same_sign_in = existing.as_ref().is_some_and(|existing| sign_in(existing) == sign_in(&account));
    let saved = existing.as_ref().and_then(|existing| state.vault.password(&existing.id)).filter(|s| !s.is_empty());

    let mut new_secret = None;
    match account.auth {
        Auth::Microsoft => {
            if !oauth::available() {
                bail!("This build of VoxBase has no Microsoft app ID, so it can't sign in to Outlook.");
            }
            let was_microsoft = existing.as_ref().is_some_and(|existing| existing.auth == Auth::Microsoft);
            if args.sign_in_again || !same_sign_in || !was_microsoft || saved.is_none() {
                progress(ctx, "account", "Finish signing in in your browser…");
                let tokens = oauth::sign_in(&account.email, open_with_desktop)?;
                progress(ctx, "account", "Checking the mail servers…");
                mail::check_account(&account, &Secret::Bearer(tokens.access.clone()))
                    .map_err(|error| oauth::explain_refusal(&account.email, tokens.signed_in_as.as_deref(), error))?;
                oauth::remember(&account.id, &tokens);
                new_secret = Some(tokens.refresh);
            }
        }
        Auth::Password => {
            let typed = !args.password.is_empty();
            let password = if typed { Some(args.password) } else { saved };
            let password = password.context("Enter the password.")?;
            if typed || !same_sign_in {
                progress(ctx, "account", "Signing in…");
                mail::check_account(&account, &Secret::Password(password.clone()))?;
            }
            if typed {
                new_secret = Some(password);
            }
        }
    }

    // The sign-in goes in before the settings, so the worker that starts for the account finds it.
    if let Some(secret) = new_secret {
        state.vault.set_password(&account.id, &secret).context("the sign-in couldn't be saved")?;
    }
    match settings.accounts.iter_mut().find(|slot| slot.id == account.id) {
        Some(slot) => *slot = account.clone(),
        None => settings.accounts.push(account.clone()),
    }
    state.hub.save_settings(&settings).context("the settings couldn't be saved")?;
    state.hub.changed();
    reply(json!({ "id": account.id, "label": account.label(), "added": existing.is_none() }))
}

/// Takes an account out: its mail leaves this computer and its sign-in is forgotten. Nothing is deleted
/// from the server.
fn remove_account(state: &State, id: &str) -> Result<Value> {
    let mut settings = settings(state);
    settings.accounts.retain(|account| account.id != id);
    state.hub.save_settings(&settings).context("the settings couldn't be saved")?;
    oauth::forget(id);
    let forgotten = state.vault.forget(id);
    store::forget_account(&state.db(), id)?;
    state.hub.changed();
    forgotten.context("The account is removed, but its saved sign-in couldn't be")?;
    done()
}

fn move_account(state: &State, args: MoveAccountArgs) -> Result<Value> {
    let mut settings = settings(state);
    if args.from >= settings.accounts.len() || args.from == args.to {
        return done();
    }
    let account = settings.accounts.remove(args.from);
    settings.accounts.insert(args.to.min(settings.accounts.len()), account);
    state.hub.save_settings(&settings).context("the new order couldn't be saved")?;
    state.hub.changed();
    done()
}

/// Saves everything on the settings screen. Accounts are left as they are: those go through
/// `saveAccount`, which checks them.
fn save_settings(state: &State, args: SettingsArgs) -> Result<Value> {
    let current = settings(state);
    let mut fields: Map<String, Value> = match snake(args.settings) {
        Value::Object(fields) => fields,
        _ => bail!("the arguments don't fit this command"),
    };
    fields.remove("accounts");
    let mut merged = match serde_json::to_value(&current)? {
        Value::Object(merged) => merged,
        _ => unreachable!("settings are an object"),
    };
    merged.extend(fields);
    let settings: Settings = serde_json::from_value(Value::Object(merged)).context("those settings don't fit")?;
    state.hub.save_settings(&settings).context("the settings couldn't be saved")?;
    state.hub.changed();
    done()
}

/// Remembers, or forgets, that a sender's mail opens with its images.
fn trust_sender(state: &State, args: TrustArgs) -> Result<Value> {
    let sender = args.sender.trim().to_lowercase();
    let mut settings = settings(state);
    settings.image_senders.retain(|trusted| !trusted.eq_ignore_ascii_case(&sender));
    if args.trusted && !sender.is_empty() {
        settings.image_senders.push(sender);
    }
    state.hub.save_settings(&settings).context("the settings couldn't be saved")?;
    done()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_change_case_both_ways() {
        let crate_side =
            json!({ "in_reply_to": "x", "accounts": [{ "server_saves_sent": true, "imap": { "host": "h" } }] });
        let window_side =
            json!({ "inReplyTo": "x", "accounts": [{ "serverSavesSent": true, "imap": { "host": "h" } }] });
        assert_eq!(camel(crate_side.clone()), window_side);
        assert_eq!(snake(window_side), crate_side);
    }

    #[test]
    fn attachment_names_are_safe_on_both_systems() {
        assert_eq!(sanitize("../../etc/passwd"), ".._.._etc_passwd");
        assert_eq!(sanitize("C:\\Users\\a?.txt"), "C__Users_a_.txt");
        assert_eq!(sanitize(".."), "attachment");
        assert_eq!(sanitize("  "), "attachment");
        let dir = std::env::temp_dir();
        assert_eq!(free_path(&dir, "voxbase-mail-test-none.txt"), dir.join("voxbase-mail-test-none.txt"));
    }
}
