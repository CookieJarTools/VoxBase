//! Conversations: messages grouped by the headers that tie a reply to what it answers, with your own
//! sent mail joined in, so the list can say at a glance whether you replied and what you said.
//!
//! A message joins the conversation of any message its `References` or `In-Reply-To` names, and of any
//! later message that names it. Mail sent without those headers falls back to its subject, guarded so
//! that unrelated "Invoice" mail never merges: only a reply ("Re: …"), only within two weeks, only with
//! someone in common, never bulk mail and never a generic subject.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::store::{Category, Filter, Role, SUMMARY_COLUMNS, Summary, View, summary_row, view_conditions};

/// How far apart a reply sent without headers and the message it answers may be.
const SUBJECT_WINDOW: i64 = 14 * 86_400;

/// Reply and forward markers in the languages mail most often arrives in.
const PREFIXES: &[&str] = &[
    "re", "fw", "fwd", "aw", "sv", "vs", "wg", "tr", "antw", "antwort", "rif", "odp", "ynt", "doorst", "rv", "enc",
    "回复", "答复", "转发", "回覆", "轉寄",
];

/// Subjects too common to say two messages belong together.
const GENERIC: &[&str] = &[
    "invoice",
    "receipt",
    "your order",
    "order confirmation",
    "statement",
    "your statement",
    "hello",
    "hi",
    "test",
    "question",
    "update",
    "(no subject)",
    "no subject",
    "thanks",
    "thank you",
];

/// Your own address in each account, by account id, to tell your messages from everyone else's.
pub type Me = HashMap<String, String>;

/// The subject with reply and forward markers, list tags and extra spaces taken off, in lower case:
/// "RE: AW: [team] Plans" and "plans" match.
pub fn base_subject(subject: &str) -> String {
    let mut text = subject.trim().to_lowercase();
    loop {
        let before = text.len();
        text = strip_tag(&text).trim_start().to_owned();
        if let Some(rest) = strip_prefix(&text) {
            text = rest.trim_start().to_owned();
        }
        if text.len() == before {
            break;
        }
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether the subject starts with a reply or forward marker, after any list tags.
fn has_reply_prefix(subject: &str) -> bool {
    let lower = subject.trim().to_lowercase();
    let mut text = lower.as_str();
    loop {
        let stripped = strip_tag(text).trim_start();
        if stripped.len() == text.len() {
            break;
        }
        text = stripped;
    }
    strip_prefix(text).is_some()
}

/// Takes a list's tag off the front: "[team] Plans".
fn strip_tag(text: &str) -> &str {
    match text.strip_prefix('[').and_then(|rest| rest.find(']').map(|end| &rest[end + 1..])) {
        Some(rest) => rest,
        None => text,
    }
}

/// Takes one reply or forward marker off the front: "re:", "fwd:", "aw:", "re[2]:", "回复：".
fn strip_prefix(text: &str) -> Option<&str> {
    let colon = text.find([':', '：'])?;
    let head = text[..colon].trim();
    let word = head.split(['[', '(']).next().unwrap_or(head).trim();
    if !PREFIXES.contains(&word) {
        return None;
    }
    let after = &text[colon..];
    Some(&after[after.chars().next()?.len_utf8()..])
}

struct Headers {
    account: String,
    message_id: String,
    in_reply_to: String,
    refs: String,
    subject: String,
    from_addr: String,
    to_list: String,
    cc_list: String,
    date: i64,
    category: i64,
}

/// Puts a saved message in its conversation, merging two conversations it turns out to join, and
/// returns the conversation. `me` is the account's own address.
pub fn assign_thread(conn: &Connection, id: i64, me: &str) -> Result<i64> {
    let headers = conn
        .query_row(
            "SELECT account, message_id, in_reply_to, refs, subject, from_addr, to_list, cc_list, date, category
             FROM messages WHERE id = ?1",
            [id],
            |row| {
                Ok(Headers {
                    account: row.get(0)?,
                    message_id: row.get(1)?,
                    in_reply_to: row.get(2)?,
                    refs: row.get(3)?,
                    subject: row.get(4)?,
                    from_addr: row.get(5)?,
                    to_list: row.get(6)?,
                    cc_list: row.get(7)?,
                    date: row.get(8)?,
                    category: row.get(9)?,
                })
            },
        )
        .optional()?;
    let Some(headers) = headers else { return Ok(id) };

    let mut ids: Vec<String> = Vec::new();
    let named = headers.refs.split_whitespace().chain([headers.in_reply_to.as_str(), headers.message_id.as_str()]);
    for reference in named {
        let reference = clean_id(reference);
        if !reference.is_empty() && !ids.iter().any(|known| *known == reference) {
            ids.push(reference);
        }
    }
    let linked = !headers.refs.trim().is_empty() || !headers.in_reply_to.trim().is_empty();

    let mut found = Vec::new();
    {
        let mut lookup = conn.prepare_cached("SELECT thread FROM thread_ids WHERE account = ?1 AND message_id = ?2")?;
        for message_id in &ids {
            if let Some(thread) =
                lookup.query_row(params![headers.account, message_id], |row| row.get::<_, i64>(0)).optional()?
            {
                found.push(thread);
            }
        }
    }
    found.sort_unstable();
    found.dedup();
    let thread = match found.split_first() {
        Some((&keep, others)) => {
            for &gone in others {
                merge(conn, &headers.account, gone, keep)?;
            }
            keep
        }
        None if !linked => by_subject(conn, id, &headers, me)?.unwrap_or(id),
        None => id,
    };

    let mut put =
        conn.prepare_cached("INSERT OR REPLACE INTO thread_ids(account, message_id, thread) VALUES (?1, ?2, ?3)")?;
    for message_id in &ids {
        put.execute(params![headers.account, message_id, thread])?;
    }
    conn.execute("UPDATE messages SET thread = ?2 WHERE id = ?1", params![id, thread])?;
    Ok(thread)
}

fn clean_id(id: &str) -> String {
    id.trim().trim_start_matches('<').trim_end_matches('>').trim().to_owned()
}

fn merge(conn: &Connection, account: &str, gone: i64, keep: i64) -> Result<()> {
    conn.execute("UPDATE messages SET thread = ?3 WHERE account = ?1 AND thread = ?2", params![account, gone, keep])?;
    conn.execute("UPDATE thread_ids SET thread = ?3 WHERE account = ?1 AND thread = ?2", params![account, gone, keep])?;
    Ok(())
}

/// For a reply sent without the headers that link it: the conversation it answers, found by subject.
fn by_subject(conn: &Connection, id: i64, headers: &Headers, me: &str) -> Result<Option<i64>> {
    if headers.category != Category::Primary.to_sql() || !has_reply_prefix(&headers.subject) {
        return Ok(None);
    }
    let base = base_subject(&headers.subject);
    if base.chars().count() < 4 || GENERIC.contains(&base.as_str()) {
        return Ok(None);
    }
    let ours = people(&headers.from_addr, &headers.to_list, &headers.cc_list, me);
    if ours.is_empty() {
        return Ok(None);
    }
    let mut stmt = conn.prepare_cached(
        "SELECT thread, subject, from_addr, to_list, cc_list FROM messages
         WHERE account = ?1 AND id != ?2 AND thread IS NOT NULL AND category = 0 AND date BETWEEN ?3 AND ?4
         ORDER BY abs(date - ?5) LIMIT 500",
    )?;
    let near = stmt.query_map(
        params![headers.account, id, headers.date - SUBJECT_WINDOW, headers.date + SUBJECT_WINDOW, headers.date],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        },
    )?;
    for found in near {
        let (thread, subject, from, to, cc) = found?;
        if base_subject(&subject) == base && !people(&from, &to, &cc, me).is_disjoint(&ours) {
            return Ok(Some(thread));
        }
    }
    Ok(None)
}

/// Everyone on a message but you, by address.
fn people(from: &str, to: &str, cc: &str, me: &str) -> HashSet<String> {
    let listed = |json: &str| serde_json::from_str::<Vec<(String, String)>>(json).unwrap_or_default();
    std::iter::once(from.to_owned())
        .chain(listed(to).into_iter().map(|(_, addr)| addr))
        .chain(listed(cc).into_iter().map(|(_, addr)| addr))
        .map(|addr| addr.trim().to_lowercase())
        .filter(|addr| !addr.is_empty() && !addr.eq_ignore_ascii_case(me))
        .collect()
}

/// Gives a conversation to every message saved before conversations, oldest first so replies find
/// what they answer. Quick when there is nothing to do. Returns how many it placed.
pub fn thread_unthreaded(conn: &mut Connection, me: &Me) -> Result<usize> {
    let waiting: Vec<(i64, String)> = conn
        .prepare("SELECT id, account FROM messages WHERE thread IS NULL ORDER BY date")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    if waiting.is_empty() {
        return Ok(0);
    }
    let tx = conn.transaction()?;
    for (id, account) in &waiting {
        assign_thread(&tx, *id, me.get(account).map(String::as_str).unwrap_or(""))?;
    }
    tx.commit()?;
    Ok(waiting.len())
}

// ---------- reading, for the window ----------

/// One row of a list that groups mail into conversations.
#[derive(Clone, Debug, Serialize)]
pub struct Conversation {
    /// The newest message of the conversation in the folder shown, except that the date and snippet
    /// are the newest message's in the whole conversation, yours included, and the sender is the last
    /// person other than you to write. Read only when all of its messages here are.
    #[serde(flatten)]
    pub summary: Summary,
    pub thread: i64,
    /// Its messages in the folder shown: what marking read, flagging, archiving and deleting act on.
    pub ids: Vec<i64>,
    pub count: usize,
    /// Who wrote, in the order they first did: name, address, and whether it was you.
    pub people: Vec<(String, String, bool)>,
    pub last_from_me: bool,
    /// You wrote after the last message you received.
    pub replied: bool,
    /// Your newest message in it, for a look at what you said.
    pub your_reply: Option<Reply>,
    /// Who wrote the newest message: name and address.
    pub latest_from: (String, String),
}

#[derive(Clone, Debug, Serialize)]
pub struct Reply {
    pub id: i64,
    pub date: i64,
    pub snippet: String,
}

impl Conversation {
    /// One message on its own, for a list that doesn't group.
    pub fn single(summary: Summary) -> Self {
        Self {
            thread: summary.id,
            ids: vec![summary.id],
            count: 1,
            people: vec![(summary.from_name.clone(), summary.from_addr.clone(), false)],
            last_from_me: false,
            replied: summary.answered,
            your_reply: None,
            latest_from: (summary.from_name.clone(), summary.from_addr.clone()),
            summary,
        }
    }
}

/// One message of the conversation open in the reading pane.
#[derive(Clone, Debug, Serialize)]
pub struct ThreadMessage {
    #[serde(flatten)]
    pub summary: Summary,
    pub from_me: bool,
    /// The folder it's in, such as `sent`, so the pane can say where your copy lives.
    pub role: &'static str,
    /// The message of this conversation it answers, by its In-Reply-To.
    pub replying_to: Option<i64>,
}

struct Member {
    summary: Summary,
    message_id: String,
    role: Role,
    thread: i64,
}

impl Member {
    fn from_me(&self, me: &Me) -> bool {
        matches!(self.role, Role::Sent | Role::Drafts)
            || me.get(&self.summary.account).is_some_and(|mine| self.summary.from_addr.eq_ignore_ascii_case(mine))
    }
}

/// Which messages count as part of a conversation shown in a view: everything but Trash, Junk and
/// Drafts, and the folder being looked at whatever it is.
fn members_where(view: &View, m: &str, f: &str) -> String {
    let folder = match view {
        View::Folder(id) => format!(" OR {m}.folder = {id}"),
        _ => String::new(),
    };
    format!("{m}.hidden = 0 AND ({f}.role NOT IN ('trash', 'junk', 'drafts'){folder})")
}

fn member_row(row: &rusqlite::Row) -> rusqlite::Result<Member> {
    Ok(Member {
        summary: summary_row(row)?,
        message_id: row.get(14)?,
        role: Role::parse(&row.get::<_, String>(15)?),
        thread: row.get(16)?,
    })
}

/// Drops the second copy of a message that is in two folders (one you sent to yourself, say), keeping
/// the one `prefer` picks.
fn dedupe(members: Vec<Member>, prefer: impl Fn(&Member) -> bool) -> Vec<Member> {
    let mut kept: Vec<Member> = Vec::with_capacity(members.len());
    let mut seen: HashMap<String, usize> = HashMap::new();
    for member in members {
        let key = clean_id(&member.message_id);
        match seen.get(&key).filter(|_| !key.is_empty()) {
            Some(&at) => {
                if prefer(&member) && !prefer(&kept[at]) {
                    kept[at] = member;
                }
            }
            None => {
                seen.insert(key, kept.len());
                kept.push(member);
            }
        }
    }
    kept
}

/// The conversations a list shows, newest first by their newest message, yours included. A
/// conversation shows when any of its messages fits the view, filter and search; in a split inbox
/// it goes to the tab of its newest message from someone else.
#[allow(clippy::too_many_arguments)]
pub fn list_conversations(
    conn: &Connection,
    view: &View,
    category: Option<Category>,
    filter: Filter,
    search: &str,
    everywhere: bool,
    limit: i64,
    me: &Me,
) -> Result<Vec<Conversation>> {
    let (conditions, mut args) = view_conditions(view, category, filter, search, everywhere);
    let page_sql = format!(
        "SELECT x.thread FROM messages x JOIN folders fx ON fx.id = x.folder
         WHERE {} AND x.thread IN (SELECT m.thread FROM messages m JOIN folders f ON f.id = m.folder WHERE {conditions})
         GROUP BY x.thread ORDER BY MAX(x.date) DESC LIMIT ?",
        members_where(view, "x", "fx")
    );
    args.push(Box::new(limit));
    let params: Vec<&dyn rusqlite::ToSql> = args.iter().map(|arg| arg.as_ref()).collect();
    let threads: Vec<i64> =
        conn.prepare(&page_sql)?.query_map(params.as_slice(), |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
    if threads.is_empty() {
        return Ok(Vec::new());
    }
    let listed = threads.iter().map(i64::to_string).collect::<Vec<_>>().join(",");

    let (conditions, args) = view_conditions(view, category, filter, search, everywhere);
    let params: Vec<&dyn rusqlite::ToSql> = args.iter().map(|arg| arg.as_ref()).collect();
    let hits: HashSet<i64> = conn
        .prepare(&format!(
            "SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder WHERE {conditions} AND m.thread IN ({listed})"
        ))?
        .query_map(params.as_slice(), |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;

    let mut by_thread: HashMap<i64, Vec<Member>> = HashMap::new();
    let members_sql = format!(
        "SELECT {SUMMARY_COLUMNS}, m.message_id, f.role, m.thread FROM messages m JOIN folders f ON f.id = m.folder
         WHERE m.thread IN ({listed}) AND {} ORDER BY m.date, m.id",
        members_where(view, "m", "f")
    );
    for member in conn.prepare(&members_sql)?.query_map([], member_row)? {
        let member = member?;
        by_thread.entry(member.thread).or_default().push(member);
    }

    let tab = category.filter(|_| search.trim().is_empty());
    let mut out = Vec::with_capacity(threads.len());
    for thread in threads {
        let Some(members) = by_thread.remove(&thread) else { continue };
        let ids: Vec<i64> = members.iter().map(|member| member.summary.id).filter(|id| hits.contains(id)).collect();
        let members = dedupe(members, |member| hits.contains(&member.summary.id));
        if let Some(conversation) = conversation(thread, members, ids, &hits, tab, me) {
            out.push(conversation);
        }
    }
    Ok(out)
}

fn conversation(
    thread: i64,
    members: Vec<Member>,
    ids: Vec<i64>,
    hits: &HashSet<i64>,
    tab: Option<Category>,
    me: &Me,
) -> Option<Conversation> {
    let here: Vec<&Member> = members.iter().filter(|member| hits.contains(&member.summary.id)).collect();
    let newest_here = *here.last()?;
    let theirs: Vec<&Member> = members.iter().filter(|member| !member.from_me(me)).collect();
    let newest_theirs = theirs.last().copied();
    if let Some(tab) = tab
        && newest_theirs.map_or(newest_here.summary.category, |member| member.summary.category) != tab
    {
        return None;
    }
    let newest = members.last()?;
    let mine: Vec<&Member> = members.iter().filter(|member| member.from_me(me)).collect();
    let received = newest_theirs.map(|member| member.summary.date);
    let replied = mine.last().is_some_and(|reply| received.is_some_and(|date| reply.summary.date >= date));

    let mut people: Vec<(String, String, bool)> = Vec::new();
    for member in &members {
        let addr = member.summary.from_addr.to_lowercase();
        if !people.iter().any(|(_, known, _)| known.to_lowercase() == addr) {
            people.push((member.summary.from_name.clone(), member.summary.from_addr.clone(), member.from_me(me)));
        }
    }

    let mut summary = newest_here.summary.clone();
    if let Some(sender) = newest_theirs {
        summary.from_name = sender.summary.from_name.clone();
        summary.from_addr = sender.summary.from_addr.clone();
    }
    summary.date = newest.summary.date;
    summary.snippet = newest.summary.snippet.clone();
    summary.seen = here.iter().all(|member| member.summary.seen);
    summary.flagged = here.iter().any(|member| member.summary.flagged);
    summary.attachments = members.iter().any(|member| member.summary.attachments);
    summary.answered = replied || here.iter().any(|member| member.summary.answered);
    Some(Conversation {
        thread,
        ids,
        count: members.len(),
        people,
        last_from_me: newest.from_me(me),
        replied,
        your_reply: mine.last().map(|reply| Reply {
            id: reply.summary.id,
            date: reply.summary.date,
            snippet: reply.summary.snippet.clone(),
        }),
        latest_from: (newest.summary.from_name.clone(), newest.summary.from_addr.clone()),
        summary,
    })
}

/// Every message of the conversation `id` is in, oldest first, for the reading pane.
pub fn thread_messages(conn: &Connection, id: i64, me: &Me) -> Result<Vec<ThreadMessage>> {
    let thread: Option<i64> =
        conn.query_row("SELECT thread FROM messages WHERE id = ?1", [id], |row| row.get(0)).optional()?.flatten();
    let sql = format!(
        "SELECT {SUMMARY_COLUMNS}, m.message_id, f.role, IFNULL(m.thread, m.id) FROM messages m
         JOIN folders f ON f.id = m.folder
         WHERE (m.thread = ?1 AND m.hidden = 0 AND f.role NOT IN ('trash', 'junk', 'drafts')) OR m.id = ?2
         ORDER BY m.date, m.id"
    );
    let members = conn
        .prepare(&sql)?
        .query_map(params![thread.unwrap_or(-1), id], member_row)?
        .collect::<rusqlite::Result<_>>()?;
    let members = dedupe(members, |member| member.summary.id == id);
    let by_message_id: HashMap<String, i64> = members
        .iter()
        .map(|member| (clean_id(&member.message_id), member.summary.id))
        .filter(|(id, _)| !id.is_empty())
        .collect();
    let mut answers = conn.prepare("SELECT in_reply_to FROM messages WHERE id = ?1")?;
    members
        .into_iter()
        .map(|member| {
            let answering: String = answers.query_row([member.summary.id], |row| row.get(0))?;
            let replying_to = by_message_id.get(&clean_id(&answering)).copied().filter(|&to| to != member.summary.id);
            Ok(ThreadMessage {
                from_me: member.from_me(me),
                role: member.role.as_str(),
                replying_to,
                summary: member.summary,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::parse::Parsed;
    use crate::store::{self, Flags};

    const ME: &str = "me@example.com";

    fn me() -> Me {
        Me::from([("a".to_owned(), ME.to_owned())])
    }

    #[allow(clippy::too_many_arguments)]
    fn save(
        conn: &mut Connection,
        folder: i64,
        uid: u32,
        id: &str,
        refs: &str,
        subject: &str,
        from: &str,
        to: &str,
        date: i64,
        seen: bool,
    ) -> i64 {
        let parsed = Parsed {
            message_id: id.into(),
            in_reply_to: refs.split_whitespace().last().unwrap_or_default().into(),
            references: refs.into(),
            subject: subject.into(),
            from: (String::new(), from.into()),
            to: vec![(String::new(), to.into())],
            date,
            snippet: format!("{subject} from {from}"),
            ..Default::default()
        };
        let tx = conn.transaction().unwrap();
        let flags = Flags { seen, ..Default::default() };
        let (row, _) =
            store::upsert_message(&tx, "a", folder, uid, flags, 10, &parsed, None, Category::Primary).unwrap();
        assign_thread(&tx, row, ME).unwrap();
        tx.commit().unwrap();
        row
    }

    fn thread_of(conn: &Connection, id: i64) -> i64 {
        conn.query_row("SELECT thread FROM messages WHERE id = ?1", [id], |row| row.get(0)).unwrap()
    }

    fn setup() -> (tempfile::TempDir, Connection, i64, i64) {
        let dir = tempfile::tempdir().unwrap();
        let conn = store::open(&dir.path().join("mail.db")).unwrap();
        let inbox = store::upsert_folder(&conn, "a", "INBOX", "Inbox", Role::Inbox, None).unwrap();
        let sent = store::upsert_folder(&conn, "a", "Sent", "Sent", Role::Sent, None).unwrap();
        (dir, conn, inbox, sent)
    }

    #[test]
    fn subjects_lose_their_reply_markers_in_any_language() {
        assert_eq!(base_subject("RE: AW: [team] Plans for  Q1"), "plans for q1");
        assert_eq!(base_subject("Re[2]: Hello there"), "hello there");
        assert_eq!(base_subject("回复：周末计划"), "周末计划");
        assert_eq!(base_subject("Meeting: agenda"), "meeting: agenda", "a colon in the subject itself stays");
        assert!(has_reply_prefix("[list] Re: Plans"));
        assert!(!has_reply_prefix("Plans: the sequel"));
    }

    #[test]
    fn replies_join_what_they_answer_whatever_order_they_arrive_in() {
        let (_dir, mut conn, inbox, sent) = setup();
        // Your reply is downloaded from Sent before the message it answers.
        let reply = save(&mut conn, sent, 1, "r1@me", "q1@ann", "Re: Lunch", ME, "ann@x.com", 2_000, true);
        let question = save(&mut conn, inbox, 1, "q1@ann", "", "Lunch", "ann@x.com", ME, 1_000, true);
        let answer = save(&mut conn, inbox, 2, "a1@ann", "q1@ann r1@me", "Re: Lunch", "ann@x.com", ME, 3_000, false);
        assert_eq!(thread_of(&conn, question), thread_of(&conn, reply));
        assert_eq!(thread_of(&conn, answer), thread_of(&conn, reply));

        // Two conversations that a later message shows are one are merged.
        let other = save(&mut conn, inbox, 3, "b1@bob", "", "Tickets", "bob@x.com", ME, 1_500, true);
        let both = save(&mut conn, inbox, 4, "c1@bob", "b1@bob q1@ann", "Re: Tickets", "bob@x.com", ME, 4_000, true);
        assert_eq!(thread_of(&conn, other), thread_of(&conn, question));
        assert_eq!(thread_of(&conn, both), thread_of(&conn, question));
    }

    #[test]
    fn subject_alone_joins_only_a_reply_to_someone_in_common_and_never_a_generic_subject() {
        let (_dir, mut conn, inbox, sent) = setup();
        let plans = save(&mut conn, inbox, 1, "p1@ann", "", "Weekend plans", "ann@x.com", ME, 1_000, true);
        let reply = save(&mut conn, sent, 1, "p2@me", "", "Re: Weekend plans", ME, "ann@x.com", 2_000, true);
        assert_eq!(thread_of(&conn, reply), thread_of(&conn, plans), "no headers, but a reply to the same person");

        let stranger = save(&mut conn, inbox, 2, "p3@zed", "", "Re: Weekend plans", "zed@x.com", ME, 2_500, true);
        assert_ne!(thread_of(&conn, stranger), thread_of(&conn, plans), "nobody in common");
        let later = save(&mut conn, inbox, 3, "p4@ann", "", "Re: Weekend plans", "ann@x.com", ME, 90 * 86_400, true);
        assert_ne!(thread_of(&conn, later), thread_of(&conn, plans), "months later");

        let bill = save(&mut conn, inbox, 4, "i1@shop", "", "Invoice", "shop@x.com", ME, 1_000, true);
        let other_bill = save(&mut conn, inbox, 5, "i2@shop", "", "RE: Invoice", "shop@x.com", ME, 1_100, true);
        assert_ne!(thread_of(&conn, other_bill), thread_of(&conn, bill), "generic subjects never merge");
    }

    #[test]
    fn the_inbox_lists_conversations_with_your_replies_joined_in() {
        let (_dir, mut conn, inbox, sent) = setup();
        save(&mut conn, inbox, 1, "q1@ann", "", "Lunch", "ann@x.com", ME, 1_000, true);
        let reply = save(&mut conn, sent, 1, "r1@me", "q1@ann", "Re: Lunch", ME, "ann@x.com", 2_000, true);
        let alone = save(&mut conn, inbox, 2, "n1@bank", "", "Statement", "bank@x.com", ME, 1_500, false);
        let mine_only = save(&mut conn, sent, 2, "s1@me", "", "Hello", ME, "bob@x.com", 5_000, true);

        let view = View::Folder(inbox);
        let list = list_conversations(&conn, &view, None, Filter::All, "", false, 50, &me()).unwrap();
        assert_eq!(list.len(), 2, "a conversation of only your own mail isn't in the inbox: {mine_only}");
        let lunch = &list[0];
        assert_eq!(lunch.count, 2);
        assert_eq!(lunch.summary.date, 2_000, "sorted and dated by your reply");
        assert!(lunch.replied && lunch.last_from_me);
        assert_eq!(lunch.summary.from_addr, "ann@x.com", "the sender shown is the other person");
        assert_eq!(lunch.your_reply.as_ref().map(|reply| reply.id), Some(reply));
        assert_eq!(lunch.ids.len(), 1, "actions touch only the inbox copy, not Sent");
        assert_eq!(lunch.people.iter().map(|person| person.2).collect::<Vec<_>>(), [false, true]);
        assert!(!list[1].replied);

        let unread = list_conversations(&conn, &view, None, Filter::Unread, "", false, 50, &me()).unwrap();
        assert_eq!(unread.iter().map(|row| row.summary.id).collect::<Vec<_>>(), [alone]);

        let shown = thread_messages(&conn, lunch.summary.id, &me()).unwrap();
        assert_eq!(shown.iter().map(|message| message.from_me).collect::<Vec<_>>(), [false, true]);
        assert_eq!(shown[1].role, "sent");
        // Your reply says which message it answers.
        assert_eq!(shown[1].replying_to, Some(shown[0].summary.id));
        assert_eq!(shown[0].replying_to, None);
    }
}
