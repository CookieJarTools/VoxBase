//! Desktop notifications for new mail: through the notification service on Linux, where they carry Open,
//! Mark as read and Archive, and as toasts on Windows.

use notify_rust::Notification;

use crate::config::{Account, Settings};
use crate::mail::sync::NewMail;

/// More than this many at once become one summary notification instead of a flood.
const SEPARATE_LIMIT: usize = 3;
/// Linux notification servers read the text as markup and offer buttons; Windows toasts do neither here.
const RICH: bool = cfg!(all(unix, not(target_os = "macos")));

#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub summary: String,
    pub body: String,
    /// The message it is about, when it is about one.
    pub message: Option<i64>,
}

/// What was clicked on a notification.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Click {
    Open(Option<i64>),
    Read(i64),
    Archive(i64),
}

fn escape(text: &str) -> String {
    if RICH { text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") } else { text.to_owned() }
}

fn strong(text: &str) -> String {
    if RICH { format!("<b>{}</b>", escape(text)) } else { text.to_owned() }
}

/// The notifications for mail that just arrived in `account`. The settings have already decided that it
/// should be announced; this only words it.
pub fn new_mail(settings: &Settings, account: &Account, items: &[NewMail]) -> Vec<Notice> {
    if items.len() > SEPARATE_LIMIT {
        let mut senders: Vec<&str> = Vec::new();
        for item in items {
            if !senders.contains(&item.from.as_str()) {
                senders.push(&item.from);
            }
        }
        let names = match senders.len() {
            1 => senders[0].to_owned(),
            2 => format!("{} and {}", senders[0], senders[1]),
            n => format!("{}, {} and {} others", senders[0], senders[1], n - 2),
        };
        let summary = format!("{} new messages", items.len());
        return vec![Notice { summary, body: escape(&format!("From {names}")), message: None }];
    }
    items
        .iter()
        .map(|item| {
            let subject = if item.subject.is_empty() { "(no subject)" } else { &item.subject };
            let body = if settings.notification_preview && !item.snippet.is_empty() {
                format!("{}\n{}", strong(subject), escape(&item.snippet))
            } else {
                strong(subject)
            };
            let summary = if settings.accounts.len() > 1 {
                format!("{} · {}", item.from, account.email)
            } else {
                item.from.clone()
            };
            Notice { summary, body, message: Some(item.id) }
        })
        .collect()
}

pub fn send_failed(subject: &str, error: &str) -> Notice {
    let body = escape(&format!("\u{201c}{subject}\u{201d}: {error}"));
    Notice { summary: "Couldn't send your message".into(), body, message: None }
}

/// Shows it on a thread of its own, which on Linux then waits for the click.
pub fn show(notice: Notice, on_click: impl Fn(Click) + Send + 'static) {
    let spawned = std::thread::Builder::new().name("mail notification".into()).spawn(move || {
        let mut notification = Notification::new();
        notification.appname("VoxBase").summary(&notice.summary).body(&notice.body);
        deliver(notification, notice.message, on_click);
    });
    if let Err(err) = spawned {
        log::warn!("couldn't start a notification: {err}");
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn deliver(mut notification: Notification, message: Option<i64>, on_click: impl Fn(Click)) {
    use notify_rust::{Hint, Timeout};

    notification.icon("mail-unread").hint(Hint::Category("email.arrived".into())).timeout(Timeout::Default);
    notification.action("default", "Open");
    if message.is_some() {
        notification.action("read", "Mark as read").action("archive", "Archive");
    }
    match notification.show() {
        Ok(handle) => handle.wait_for_action(|action| match (action, message) {
            ("default", message) => on_click(Click::Open(message)),
            ("read", Some(id)) => on_click(Click::Read(id)),
            ("archive", Some(id)) => on_click(Click::Archive(id)),
            _ => {}
        }),
        Err(err) => log::warn!("notification failed: {err}"),
    }
}

#[cfg(not(all(unix, not(target_os = "macos"))))]
fn deliver(notification: Notification, _message: Option<i64>, _on_click: impl Fn(Click)) {
    if let Err(err) = notification.show() {
        log::warn!("notification failed: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Category;

    fn mail(id: i64, from: &str, subject: &str) -> NewMail {
        NewMail {
            id,
            from: from.into(),
            subject: subject.into(),
            snippet: "See <you> & them".into(),
            category: Category::Primary,
        }
    }

    #[test]
    fn words_new_mail_as_postie_does() {
        let account = Account { id: "a".into(), email: "me@example.com".into(), ..Default::default() };
        let mut settings = Settings { accounts: vec![account.clone()], ..Default::default() };

        let one = new_mail(&settings, &account, &[mail(7, "Ann", "Lunch")]);
        assert_eq!(one.len(), 1);
        assert_eq!((one[0].summary.as_str(), one[0].message), ("Ann", Some(7)));
        assert!(one[0].body.contains("Lunch") && one[0].body.contains('\n'));
        if RICH {
            assert!(one[0].body.contains("&lt;you&gt; &amp; them"), "{}", one[0].body);
        }

        settings.notification_preview = false;
        settings.accounts.push(Account { id: "b".into(), ..Default::default() });
        let quiet = new_mail(&settings, &account, &[mail(7, "Ann", "")]);
        assert_eq!(quiet[0].summary, "Ann · me@example.com");
        assert!(quiet[0].body.contains("(no subject)") && !quiet[0].body.contains("them"));

        let many: Vec<NewMail> = ["Ann", "Bob", "Ann", "Cy", "Di"].iter().map(|from| mail(1, from, "x")).collect();
        let flood = new_mail(&settings, &account, &many);
        assert_eq!(
            flood,
            [Notice { summary: "5 new messages".into(), body: "From Ann, Bob and 2 others".into(), message: None }]
        );
    }
}
