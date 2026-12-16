//! Finds what in a message repeats something else: the quoted history of earlier messages under a reply,
//! and the sender's signature. The reading pane folds both away, so each message shows what's new in it.
//!
//! Works on the simplified lines (`html::Line`) the reading pane shows, and gives back where each part
//! starts, so nothing is ever taken out of the message: the pane only folds.

use std::collections::HashSet;

use chrono::{NaiveDate, TimeZone, Utc};
use serde::Serialize;

use crate::html::Line;

/// The lines a signature may run to. Anything longer is more likely a message.
const MAX_SIGNATURE: usize = 14;
/// How many of a message's last lines are remembered for spotting its sender's signature in others.
const REMEMBERED: usize = 16;

/// Where the parts of a message start, as indexes into its lines.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Fold {
    /// The first line of the quoted history, which runs to the end.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history: Option<usize>,
    /// The first line of the signature, which runs to the history or the end.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<usize>,
    /// How many earlier messages the history holds, by their headers.
    pub quoted: usize,
    /// Who wrote the message quoted first, and when, as its header says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quoted_from: Option<QuotedFrom>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct QuotedFrom {
    pub name: String,
    /// Midday UTC on the day the header names, in seconds; none when the header's date can't be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<i64>,
}

/// Finds the history and the signature. `subject` keeps forwards whole, since what they carry is the
/// point of them. `known` is lines the sender has written at the end of their other messages
/// (`remembered`), which is how most signatures are spotted: few use the "-- " line meant for it.
pub fn fold(lines: &[Line], subject: &str, known: &HashSet<String>) -> Fold {
    let texts: Vec<String> = lines.iter().map(Line::text).collect();
    let forward = is_forward_subject(subject);
    let mut fold = Fold::default();
    if !forward && let Some(start) = history_start(&texts, lines) {
        fold.history = Some(start);
        fold.quoted = count_quoted(&texts[start..]).max(1);
        fold.quoted_from = quoted_from(&texts[start..]);
    }
    let end = fold.history.unwrap_or(texts.len());
    let mut repeated: HashSet<String> = known.clone();
    repeated.extend(texts[end..].iter().map(|text| normal(text)).filter(|text| !text.is_empty()));
    fold.signature = signature_start(&texts[..end], &repeated);
    fold
}

/// A message's last lines before any history, as `fold` compares them, for spotting its sender's
/// signature in their next message.
pub fn remembered(lines: &[Line], subject: &str) -> Vec<String> {
    let texts: Vec<String> = lines.iter().map(Line::text).collect();
    let end =
        if is_forward_subject(subject) { texts.len() } else { history_start(&texts, lines).unwrap_or(texts.len()) };
    let mine: Vec<String> = texts[..end].iter().map(|text| normal(text)).filter(|text| !text.is_empty()).collect();
    mine[mine.len().saturating_sub(REMEMBERED)..].to_vec()
}

fn is_forward_subject(subject: &str) -> bool {
    let lower = subject.trim_start().to_lowercase();
    ["fwd:", "fw:", "wg:", "tr:", "fwd ", "doorst:", "vs:"].iter().any(|prefix| lower.starts_with(prefix))
}

/// The line the quoted history starts at, if this message has one and nothing of the sender's own comes
/// after it. Replies written between the quoted lines, the old way, are left whole.
fn history_start(texts: &[String], lines: &[Line]) -> Option<usize> {
    let quoted = |at: usize| lines[at].quote || texts[at].trim_start().starts_with('>');
    let start = (0..texts.len()).find(|&at| {
        let text = &texts[at];
        !text.trim().is_empty() && (quoted(at) || header_at(texts, at) || separator_before_header(texts, at))
    })?;
    // "On …, Sam wrote:" split over two lines starts on the first of them.
    let start =
        if start > 0 && is_wrote_alone(&texts[start]) && unquote(&texts[start - 1]).to_lowercase().starts_with("on ") {
            start - 1
        } else {
            start
        };
    if !texts[start..].iter().any(|text| !text.trim().is_empty()) {
        return None;
    }
    // An Outlook header says plainly that everything after it is another message. Quoting with "&gt;" is
    // only history when nothing of the sender's own comes after it: words under or between the quotes
    // are a reply written the old way, and are left whole.
    let headed = !is_wrote(&texts[start]) && (header_at(texts, start) || separator_before_header(texts, start));
    if !headed {
        // A signature some apps put under the quotes, after its "-- " line, isn't a reply.
        let end = (start + 1..texts.len()).find(|&at| is_signature_line(&texts[at])).unwrap_or(texts.len());
        let own_words = (start + 1..end).any(|at| {
            !texts[at].trim().is_empty() && !quoted(at) && !header_at(texts, at) && !is_wrote_alone(&texts[at])
        });
        if own_words {
            return None;
        }
    }
    Some(start)
}

/// How many messages a history quotes, by their headers. "-----Original Message-----" with a From block
/// under it is one.
fn count_quoted(history: &[String]) -> usize {
    let mut count = 0;
    let mut after_header = false;
    for at in 0..history.len() {
        if history[at].trim().is_empty() {
            continue;
        }
        let header = header_at(history, at) || separator_before_header(history, at);
        if header && !after_header {
            count += 1;
        }
        after_header = header;
    }
    count
}

/// Whether the line at `at` introduces a quoted message: "On … wrote:", "-----Original Message-----",
/// or a From line with a Sent or Date line close below it.
fn header_at(texts: &[String], at: usize) -> bool {
    let text = unquote(&texts[at]);
    if is_wrote(&texts[at]) || is_original_marker(text) {
        return true;
    }
    if !is_field(text, &["from", "von", "de", "van", "da"]) {
        return false;
    }
    texts[at + 1..].iter().take(4).any(|next| {
        is_field(unquote(next), &["sent", "date", "gesendet", "envoyé", "datum", "enviado", "verzonden", "inviato"])
    })
}

/// The long line of underscores Outlook draws above a quoted message's header.
fn separator_before_header(texts: &[String], at: usize) -> bool {
    let text = unquote(&texts[at]).trim();
    text.len() >= 10
        && text.chars().all(|c| c == '_')
        && (at + 1..texts.len().min(at + 3)).any(|next| header_at(texts, next))
}

fn unquote(text: &str) -> &str {
    text.trim_start().trim_start_matches(|c: char| c == '>' || c.is_whitespace())
}

fn is_field(text: &str, names: &[&str]) -> bool {
    let text = text.trim_start_matches(['*', ' ']);
    let Some((name, _)) = text.split_once(':') else { return false };
    let name = name.trim_end_matches(['*', ' ', '\u{a0}']).to_lowercase();
    names.contains(&name.as_str())
}

const WROTE: [&str; 8] =
    ["wrote:", "schrieb:", "a écrit :", "a écrit:", "escribió:", "ha scritto:", "schreef:", "skrev:"];

fn is_wrote(text: &str) -> bool {
    let text = unquote(text).trim().to_lowercase();
    text.len() <= 400
        && WROTE.iter().any(|end| text.ends_with(end))
        && (text.starts_with("on ")
            || text.starts_with("am ")
            || text.starts_with("le ")
            || text.starts_with("el ")
            || text.starts_with("op ")
            || text.split_whitespace().count() <= 12)
}

fn is_wrote_alone(text: &str) -> bool {
    WROTE.contains(&unquote(text).trim().to_lowercase().as_str())
}

fn is_original_marker(text: &str) -> bool {
    let lower = text.trim().trim_matches(['-', ' ']).to_lowercase();
    text.trim().starts_with("--")
        && [
            "original message",
            "forwarded message",
            "ursprüngliche nachricht",
            "message d'origine",
            "original-nachricht",
            "mensaje original",
        ]
        .contains(&lower.as_str())
}

/// The first line of the signature among the message's own lines: after a "-- " line, or the run of last
/// lines the sender also wrote elsewhere. A sign-off ("Kind regards,") and a short name under it stay.
fn signature_start(texts: &[String], repeated: &HashSet<String>) -> Option<usize> {
    let filled: Vec<usize> = (0..texts.len()).filter(|&at| !texts[at].trim().is_empty()).collect();
    if let Some(&at) = filled.iter().find(|&&at| is_signature_line(&texts[at])) {
        return (at > 0 && filled.last() != Some(&at)).then_some(at);
    }
    let mut from = filled.len();
    while from > 0 && filled.len() - from < MAX_SIGNATURE && repeated.contains(&normal(&texts[filled[from - 1]])) {
        from -= 1;
    }
    // Keep the message itself: a signature never starts on its first line.
    from = from.max(1);
    let mut keep = from;
    while keep < filled.len() && is_sign_off(&texts[filled[keep]]) {
        keep += 1;
    }
    if keep > from && keep < filled.len() && texts[filled[keep]].split_whitespace().count() <= 3 {
        keep += 1;
    }
    (filled.len().saturating_sub(keep) >= 2).then(|| filled[keep])
}

/// The "-- " line a signature is meant to start with.
fn is_signature_line(text: &str) -> bool {
    text.trim_end_matches([' ', '\u{a0}']) == "--"
}

fn is_sign_off(text: &str) -> bool {
    let lower = text.trim().trim_end_matches([',', '.', '!']).to_lowercase();
    let words = lower.split_whitespace().count();
    words <= 4
        && [
            "regards",
            "wishes",
            "thanks",
            "thank you",
            "cheers",
            "best",
            "sincerely",
            "yours",
            "groetjes",
            "grüße",
            "gruß",
        ]
        .iter()
        .any(|word| lower.contains(word))
}

/// A line as compared: no quote marks, spaces evened out, lower case.
fn normal(text: &str) -> String {
    unquote(text).split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Who wrote the first quoted message, from its header.
fn quoted_from(history: &[String]) -> Option<QuotedFrom> {
    let at = (0..history.len()).find(|&at| header_at(history, at))?;
    let line = unquote(&history[at]).trim();
    if is_wrote_alone(line) && at > 0 {
        return wrote_line(&format!("{} {line}", unquote(&history[at - 1]).trim()));
    }
    if is_wrote(line) {
        return wrote_line(line);
    }
    // An Outlook header: From, then Sent or Date a line or two below.
    let field = |names: &[&str]| {
        history[at..]
            .iter()
            .take(6)
            .map(|text| unquote(text).trim_start_matches(['*', ' ']))
            .find(|text| is_field(text, names))
            .map(|text| {
                text.split_once(':').map_or("", |(_, value)| value).trim_start_matches(['*', ' ']).trim().to_owned()
            })
    };
    let from = field(&["from", "von", "de", "van", "da"])?;
    let name = person(&from)?;
    let date = field(&["sent", "date", "gesendet", "envoyé", "datum", "enviado", "verzonden", "inviato"])
        .and_then(|sent| day_of(&sent));
    Some(QuotedFrom { name, date })
}

/// "On Thu, 3 Dec 2026 at 14:21, Sam Porter <sam@example.com> wrote:" and its kin.
fn wrote_line(line: &str) -> Option<QuotedFrom> {
    let lower = line.to_lowercase();
    let end = WROTE.iter().filter_map(|word| lower.rfind(word)).min()?;
    let mut said = line[..end].trim().to_owned();
    for start in ["On ", "on ", "Am ", "Le ", "El ", "Op "] {
        if let Some(rest) = said.strip_prefix(start) {
            said = rest.to_owned();
            break;
        }
    }
    // Only an address, as some apps write: "On 3 Dec 2026, sam@porter.example wrote:".
    let bare = without_address(&said).is_empty();
    let said = if bare { said } else { without_address(&said) };
    // The name is what comes after the date: after its last comma, or after the time when there's none.
    let (date, name) = match said.rsplit_once(", ") {
        Some((date, name)) if !looks_like_date(name) => (date.to_owned(), name.to_owned()),
        _ => {
            let words: Vec<&str> = said.split_whitespace().collect();
            let at = words
                .iter()
                .rposition(|word| word.contains(':') || matches!(word.to_uppercase().as_str(), "AM" | "PM"))?;
            (words[..=at].join(" "), words[at + 1..].join(" "))
        }
    };
    let name = person(name.trim().trim_matches(['"', '\'', ',']).trim())?;
    Some(QuotedFrom { name, date: day_of(&date) })
}

/// The name in "Sam Porter <sam@example.com>", or the address when that's all there is. A company after
/// a bar ("Sam Porter | Porter Joinery") is left off.
fn person(from: &str) -> Option<String> {
    let name = without_address(from);
    let name = name.split(" | ").next().unwrap_or_default().trim().trim_matches(['"', '\'']).trim();
    if !name.is_empty() {
        return Some(name.to_owned());
    }
    from.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '[' | ']' | '(' | ')'))
        .map(|word| word.trim_start_matches("mailto:"))
        .find(|word| word.contains('@'))
        .map(str::to_owned)
}

/// Takes out "<address>", "[mailto:address]" and "(address)", and a bare address on its own.
fn without_address(text: &str) -> String {
    let mut out = String::new();
    let mut depth = 0;
    for c in text.chars() {
        match c {
            '<' | '[' | '(' => depth += 1,
            '>' | ']' | ')' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().filter(|word| !word.contains('@')).collect::<Vec<_>>().join(" ")
}

fn looks_like_date(text: &str) -> bool {
    text.chars().any(|c| c.is_ascii_digit())
}

const MONTHS: [(&str, u32); 24] = [
    ("jan", 1),
    ("feb", 2),
    ("mar", 3),
    ("apr", 4),
    ("may", 5),
    ("jun", 6),
    ("jul", 7),
    ("aug", 8),
    ("sep", 9),
    ("oct", 10),
    ("nov", 11),
    ("dec", 12),
    ("januar", 1),
    ("februar", 2),
    ("märz", 3),
    ("mai", 5),
    ("juni", 6),
    ("juli", 7),
    ("okt", 10),
    ("dez", 12),
    ("janv", 1),
    ("févr", 2),
    ("avr", 4),
    ("déc", 12),
];

/// The day a header names, such as "Thursday, December 3, 2026 2:21 PM" or "Thu, 3 Dec 2026 at 14:21":
/// a month by name, a day and a year. Numbers only ("03/12/2026") are left alone, as they could be
/// either way round.
fn day_of(text: &str) -> Option<i64> {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).collect();
    let month = words.iter().find_map(|word| {
        MONTHS
            .iter()
            .filter(|(name, _)| word.starts_with(name))
            .max_by_key(|(name, _)| name.len())
            .map(|(_, month)| *month)
    })?;
    let year = words.iter().filter_map(|word| word.parse::<i32>().ok()).find(|year| (1990..=2100).contains(year))?;
    // The day is a number of one or two digits that isn't part of a time.
    let times: Vec<&str> = lower.split_whitespace().filter(|word| word.contains(':')).collect();
    let day = words
        .iter()
        .filter(|word| {
            word.len() <= 2
                && !times.iter().any(|time| {
                    time.split(':')
                        .next()
                        .is_some_and(|hour| hour.trim_matches(|c: char| !c.is_ascii_digit()) == **word)
                })
        })
        .filter_map(|word| word.parse::<u32>().ok())
        .find(|day| (1..=31).contains(day))?;
    let date = NaiveDate::from_ymd_opt(year, month, day)?;
    Some(Utc.from_utc_datetime(&date.and_hms_opt(12, 0, 0)?).timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::html::simplified_from_text;

    fn day(year: i32, month: u32, day: u32) -> Option<i64> {
        Some(
            Utc.from_utc_datetime(&NaiveDate::from_ymd_opt(year, month, day).unwrap().and_hms_opt(12, 0, 0).unwrap())
                .timestamp(),
        )
    }

    fn texts(lines: &[Line], from: usize, to: usize) -> Vec<String> {
        lines[from..to].iter().map(Line::text).filter(|text| !text.is_empty()).collect()
    }

    #[test]
    fn the_history_under_a_reply_folds_and_names_who_wrote_it() {
        let lines = simplified_from_text(
            "Yes, Thursday works.\n\nOn Thu, 3 Dec 2026 at 14:21, Sam Porter <sam@porter.example> wrote:\n> Could you come Thursday?\n> > Earlier\n",
        );
        let fold = fold(&lines, "Re: Kitchen", &HashSet::new());
        assert_eq!(texts(&lines, 0, fold.history.unwrap()), ["Yes, Thursday works."]);
        assert_eq!(fold.quoted_from, Some(QuotedFrom { name: "Sam Porter".into(), date: day(2026, 12, 3) }));
        assert_eq!(fold.quoted, 1);
    }

    #[test]
    fn gmail_and_outlook_headers_are_read_too() {
        let gmail = simplified_from_text(
            "Fine.\n\nOn Thu, Dec 3, 2026 at 2:21 PM Sam Porter <sam@porter.example>\nwrote:\n> Hi\n",
        );
        let fold_gmail = fold(&gmail, "Re: x", &HashSet::new());
        assert_eq!(texts(&gmail, 0, fold_gmail.history.unwrap()), ["Fine."]);
        assert_eq!(fold_gmail.quoted_from.unwrap().name, "Sam Porter");
        assert_eq!(person("sam@porter.example <sam@porter.example"), Some("sam@porter.example".into()));
        assert_eq!(person("Sam Porter | Porter Joinery <sam@porter.example>"), Some("Sam Porter".into()));

        let outlook = simplified_from_text(
            "Thanks, will do.\n\n________________________________\nFrom: Sam Porter <sam@porter.example>\nSent: Thursday, December 3, 2026 2:21 PM\nTo: Me\nSubject: RE: x\n\nThe quote is attached.\n\n-----Original Message-----\nFrom: Me\nSent: 1 December 2026 09:00\nHello\n",
        );
        let fold_outlook = fold(&outlook, "RE: x", &HashSet::new());
        assert_eq!(texts(&outlook, 0, fold_outlook.history.unwrap()), ["Thanks, will do."]);
        assert_eq!(fold_outlook.quoted_from, Some(QuotedFrom { name: "Sam Porter".into(), date: day(2026, 12, 3) }));
        assert_eq!(fold_outlook.quoted, 2, "the From block, and the Original Message with its own From");
    }

    #[test]
    fn replies_between_the_quotes_and_forwards_stay_whole() {
        let between = simplified_from_text("> Can you do Thursday?\nYes.\n> And bring samples?\nOf course.\n");
        assert_eq!(fold(&between, "Re: x", &HashSet::new()).history, None);
        let under =
            simplified_from_text("On Mon, 7 Dec 2026, Sam wrote:\n> Can you do Thursday?\n\nYes, Thursday is fine.\n");
        assert_eq!(fold(&under, "Re: x", &HashSet::new()).history, None);
        // A signature under the quotes, after its "-- " line, folds with them.
        let signed_below = simplified_from_text(
            "Sounds good.\n\nOn Mon, 7 Dec 2026, Sam wrote:\n> Can you do Thursday?\n\n--\nJackson Parsons\nChief Executive\n",
        );
        let at = fold(&signed_below, "Re: x", &HashSet::new()).history.unwrap();
        assert_eq!(texts(&signed_below, 0, at), ["Sounds good."]);
        let forward = simplified_from_text(
            "See below.\n\n---------- Forwarded message ---------\nFrom: Sam <sam@x.example>\nDate: Thu, 3 Dec 2026\n\nThe plan.\n",
        );
        assert_eq!(fold(&forward, "Fwd: plan", &HashSet::new()).history, None);
    }

    #[test]
    fn a_signature_is_what_the_sender_repeats_and_the_sign_off_stays() {
        let lines =
            simplified_from_text("Yes, Thursday works.\n\nKind regards,\nSam\nPorter Joinery Ltd\n07700 900123\n");
        let known: HashSet<String> = ["kind regards,", "sam", "porter joinery ltd", "07700 900123"]
            .iter()
            .map(|line| line.to_string())
            .collect();
        let fold = fold(&lines, "Re: x", &known);
        assert_eq!(texts(&lines, fold.signature.unwrap(), lines.len()), ["Porter Joinery Ltd", "07700 900123"]);
        // Never the whole message, and nothing without something to compare with.
        let only = simplified_from_text("Porter Joinery Ltd\n07700 900123\n");
        assert_eq!(super::fold(&only, "Re: x", &known).signature, None);
        assert_eq!(super::fold(&lines, "Re: x", &HashSet::new()).signature, None);
        // The "-- " line people are meant to use.
        let dashed = simplified_from_text("Fine.\n-- \nSam Porter\nwww.porter.example\n");
        assert_eq!(
            texts(&dashed, super::fold(&dashed, "x", &HashSet::new()).signature.unwrap(), dashed.len()),
            ["-- ", "Sam Porter", "www.porter.example"]
        );
    }

    #[test]
    fn remembered_lines_are_the_end_of_the_new_part() {
        let lines = simplified_from_text("Fine.\nSam Porter\n07700 900123\n\nOn Mon, 7 Dec 2026, Me wrote:\n> Hello\n");
        assert_eq!(remembered(&lines, "Re: x"), ["fine.", "sam porter", "07700 900123"]);
    }

    #[test]
    fn dates_in_headers() {
        assert_eq!(day_of("Thursday, December 3, 2026 2:21 PM"), day(2026, 12, 3));
        assert_eq!(day_of("Thu, 3 Dec 2026 at 14:21"), day(2026, 12, 3));
        assert_eq!(day_of("Mittwoch, 9. Dezember 2026 18:40"), day(2026, 12, 9));
        assert_eq!(day_of("03/12/2026 14:21"), None);
    }
}
