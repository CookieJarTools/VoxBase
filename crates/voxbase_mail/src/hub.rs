//! One sync worker per account, kept in step with the settings, and their events gathered into the few
//! the window needs. Postie ran this in a background service; here it lives inside VoxBase.
//!
//! Where the settings are Postie's own file, the hub watches it: a change Postie made is picked up the
//! next time anyone asks ([`Hub::refresh`]), and a change made here is announced to Postie's service.

use std::collections::HashMap;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant, SystemTime};

use crate::config::Settings;
use crate::credentials::Vault;
use crate::mail::oauth;
use crate::mail::sync::{self, Command, NewMail};
use crate::notify::{self, Click};
use crate::paths::Paths;
use crate::store::{self, Category, Op};

/// Workers report every small step; the window hears about a burst of them once.
const TICK: Duration = Duration::from_millis(300);

#[derive(Clone, Debug)]
pub enum Event {
    /// Folders or messages changed in the store.
    Changed,
    /// An account's sync state changed.
    Status,
    /// New unread mail arrived in an inbox. `notify` says whether the settings wanted it announced, in
    /// which case a desktop notification has gone out.
    NewMail {
        account: String,
        items: Vec<NewMail>,
        notify: bool,
    },
    SendFailed {
        subject: String,
        error: String,
    },
    /// A notification was clicked: bring the window up, at this message when there is one.
    Open {
        message: Option<i64>,
    },
}

type Sink = Arc<dyn Fn(Event) + Send + Sync>;

/// When the settings and the saved sign-ins were last written, to notice another program changing them.
type Stamps = (Option<SystemTime>, Option<SystemTime>);

pub struct Hub {
    paths: Paths,
    vault: Arc<Vault>,
    settings: Mutex<Settings>,
    workers: Mutex<HashMap<String, sync::Handle>>,
    worker_events: Sender<sync::Event>,
    stamps: Mutex<Stamps>,
    sink: Sink,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn modified(path: &std::path::Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|meta| meta.modified()).ok()
}

impl Hub {
    /// Reads the settings and starts a worker for each account. `sink` is called from threads of the
    /// hub's own.
    pub fn start(paths: Paths, vault: Arc<Vault>, sink: impl Fn(Event) + Send + Sync + 'static) -> Arc<Self> {
        let (worker_events, events) = channel();
        let hub = Arc::new(Self {
            settings: Mutex::new(Settings::load(&paths)),
            paths,
            vault,
            workers: Mutex::new(HashMap::new()),
            worker_events,
            stamps: Mutex::new((None, None)),
            sink: Arc::new(sink),
        });
        let weak = Arc::downgrade(&hub);
        let sink = hub.sink.clone();
        std::thread::Builder::new()
            .name("mail events".into())
            .spawn(move || pump(events, weak, move |event| sink(event)))
            .expect("spawn the mail events thread");
        hub.reload();
        hub
    }

    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    fn stamps_now(&self) -> Stamps {
        (modified(&self.paths.settings_file()), modified(&self.paths.credentials_file()))
    }

    /// Picks up settings or sign-ins another program (Postie) wrote since they were last read. True when
    /// something had changed.
    pub fn refresh(&self) -> bool {
        let now = self.stamps_now();
        let before = *lock(&self.stamps);
        if now == before {
            return false;
        }
        if now.0 != before.0 {
            self.reload();
        } else {
            // Only a sign-in changed: accounts waiting on a wrong password try again with the new one.
            *lock(&self.stamps) = now;
            self.wake();
        }
        true
    }

    /// Saves the settings, brings the workers in line with them, and lets Postie know when the file is
    /// its own.
    pub fn save_settings(&self, settings: &Settings) -> std::io::Result<()> {
        settings.save(&self.paths)?;
        self.reload();
        if let Some(socket) = self.paths.postie_socket() {
            tell_postie(socket.to_owned(), "reload");
        }
        Ok(())
    }

    /// Reads the settings again and restarts the workers they changed. Stopping a worker waits for its
    /// thread, so this can take a moment.
    pub fn reload(&self) {
        let stamps = self.stamps_now();
        let settings = Settings::load(&self.paths);
        // Workers read these when they start, so a change to any of them restarts every worker.
        let sync_settings = |s: &Settings| (s.initial_messages, s.sync_minutes);
        let resync = sync_settings(&lock(&self.settings)) != sync_settings(&settings);
        let mut workers = lock(&self.workers);
        let stale: Vec<String> = workers
            .iter()
            .filter(|(id, handle)| resync || settings.account(id) != Some(&handle.account))
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            if let Some(handle) = workers.remove(&id) {
                handle.stop();
            }
            oauth::forget(&id);
        }
        for account in &settings.accounts {
            if !workers.contains_key(&account.id) {
                let handle = sync::spawn(
                    self.paths.clone(),
                    self.vault.clone(),
                    account.clone(),
                    &settings,
                    self.worker_events.clone(),
                );
                workers.insert(account.id.clone(), handle);
            }
        }
        drop(workers);
        *lock(&self.settings) = settings;
        *lock(&self.stamps) = stamps;
        _ = self.worker_events.send(sync::Event::Status);
        _ = self.worker_events.send(sync::Event::Changed);
    }

    /// Something was queued: a change to replay on the server, or a message to send.
    pub fn wake(&self) {
        for handle in lock(&self.workers).values() {
            handle.send(Command::Wake);
        }
    }

    /// A full check of every folder of every account, now.
    pub fn sync_now(&self) {
        for handle in lock(&self.workers).values() {
            handle.send(Command::SyncNow);
        }
    }

    /// Tells the window the store changed, for changes made outside the workers.
    pub fn changed(&self) {
        _ = self.worker_events.send(sync::Event::Changed);
    }

    /// Announces new mail or a failed send on the desktop, and acts on what is clicked there.
    fn notify(self: &Arc<Self>, notice: notify::Notice) {
        let hub = Arc::downgrade(self);
        notify::show(notice, move |click| {
            let Some(hub) = hub.upgrade() else { return };
            match click {
                Click::Open(message) => (hub.sink)(Event::Open { message }),
                Click::Read(id) => hub.act(id, Op::Seen(true)),
                Click::Archive(id) => hub.act(id, Op::Archive),
            }
        });
    }

    /// Marks a message read or archives it, from its notification.
    fn act(&self, id: i64, op: Op) {
        let done = store::open(&self.paths.database()).and_then(|db| {
            let Some(detail) = store::detail(&db, id)? else { return Ok(()) };
            match op {
                Op::Seen(seen) => store::set_seen(&db, id, seen)?,
                _ => store::hide(&db, id)?,
            }
            store::queue(&db, &detail.summary.account, id, &op)
        });
        match done {
            Ok(()) => {
                self.wake();
                self.changed();
            }
            Err(err) => log::warn!("couldn't act on the notification: {err:#}"),
        }
    }
}

impl Drop for Hub {
    fn drop(&mut self) {
        for handle in lock(&self.workers).values() {
            handle.send(Command::Shutdown);
        }
    }
}

/// Asks Postie's background service to read the settings again, if it is running. Best effort: Postie
/// also reads them whenever its window reloads.
#[cfg(unix)]
fn tell_postie(socket: std::path::PathBuf, command: &'static str) {
    use std::io::Write;
    use std::os::unix::net::UnixStream;

    std::thread::spawn(move || {
        let Ok(mut stream) = UnixStream::connect(socket) else { return };
        _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        _ = stream.write_all(format!("{{\"cmd\":\"{command}\"}}\n").as_bytes());
    });
}

/// Postie's service only exists on Linux.
#[cfg(not(unix))]
fn tell_postie(_socket: std::path::PathBuf, _command: &'static str) {}

fn pump(events: Receiver<sync::Event>, hub: Weak<Hub>, sink: impl Fn(Event)) {
    let mut changed = false;
    let mut status = false;
    let mut flushed = Instant::now();
    loop {
        match events.recv_timeout(TICK) {
            Ok(sync::Event::Changed) => changed = true,
            Ok(sync::Event::Status) => status = true,
            Ok(sync::Event::NewMail { account, items }) => {
                changed = true;
                let Some(hub) = hub.upgrade() else { continue };
                let settings = hub.settings();
                let (items, notify) = announce(&settings, &account, items);
                if notify && let Some(from) = settings.account(&account) {
                    for notice in notify::new_mail(&settings, from, &items) {
                        hub.notify(notice);
                    }
                }
                if !items.is_empty() {
                    sink(Event::NewMail { account, items, notify });
                }
            }
            Ok(sync::Event::SendFailed { subject, error }) => {
                if let Some(hub) = hub.upgrade() {
                    hub.notify(notify::send_failed(&subject, &error));
                }
                sink(Event::SendFailed { subject, error });
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if flushed.elapsed() >= TICK {
            flushed = Instant::now();
            if std::mem::take(&mut changed) {
                sink(Event::Changed);
            }
            if std::mem::take(&mut status) {
                sink(Event::Status);
            }
        }
    }
}

/// The new mail worth telling the user about, and whether the settings want a notification for it.
fn announce(settings: &Settings, account_id: &str, mut items: Vec<NewMail>) -> (Vec<NewMail>, bool) {
    if settings.split_inbox && !settings.notify_other {
        items.retain(|item| item.category == Category::Primary);
    }
    let wanted = settings.account(account_id).is_some_and(|account| account.notify);
    let notify = settings.notifications && !settings.do_not_disturb && wanted && !items.is_empty();
    (items, notify)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Account;

    fn mail(id: i64, category: Category) -> NewMail {
        NewMail { id, from: "Ann".into(), subject: "Hi".into(), snippet: String::new(), category }
    }

    #[test]
    fn notifications_follow_the_settings() {
        let mut settings =
            Settings { accounts: vec![Account { id: "a".into(), ..Default::default() }], ..Default::default() };
        let both = || vec![mail(1, Category::Primary), mail(2, Category::Other)];

        let (items, notify) = announce(&settings, "a", both());
        assert_eq!(items.len(), 1, "Other stays quiet in a split inbox");
        assert!(notify);

        settings.notify_other = true;
        assert_eq!(announce(&settings, "a", both()).0.len(), 2);

        settings.do_not_disturb = true;
        assert!(!announce(&settings, "a", both()).1);
        settings.do_not_disturb = false;

        settings.accounts[0].notify = false;
        assert!(!announce(&settings, "a", both()).1, "this account is muted");
        assert!(!announce(&settings, "gone", both()).1);
    }

    #[test]
    fn a_burst_of_worker_events_reaches_the_window_once() {
        let (sender, receiver) = channel();
        let (out, seen) = channel();
        // No hub behind it, so nothing is shown on the desktop of whoever runs the tests.
        let thread = std::thread::spawn(move || pump(receiver, Weak::new(), move |event| _ = out.send(event)));
        for _ in 0..50 {
            sender.send(sync::Event::Changed).unwrap();
            sender.send(sync::Event::Status).unwrap();
        }
        sender.send(sync::Event::SendFailed { subject: "Hi".into(), error: "no".into() }).unwrap();
        std::thread::sleep(TICK * 3);
        drop(sender);
        thread.join().unwrap();
        let events: Vec<Event> = seen.try_iter().collect();
        assert_eq!(events.iter().filter(|event| matches!(event, Event::Changed)).count(), 1, "{events:?}");
        assert_eq!(events.iter().filter(|event| matches!(event, Event::Status)).count(), 1);
        assert_eq!(events.iter().filter(|event| matches!(event, Event::SendFailed { .. })).count(), 1);
    }

    /// With no accounts there are no workers, so this touches no server and no keyring.
    #[test]
    fn settings_written_by_postie_are_picked_up_and_ours_are_written_back() {
        let dir = tempfile::tempdir().unwrap();
        let postie = dir.path().join("postie");
        std::fs::create_dir_all(&postie).unwrap();
        std::fs::write(postie.join("settings.json"), br#"{"sync_minutes":15,"window":{"width":900}}"#).unwrap();
        let paths = Paths::shared_with(dir.path().join("voxbase").join("mail"), &postie);
        let hub = Hub::start(paths.clone(), Arc::new(Vault::new(paths.clone())), |_| {});
        assert_eq!(hub.settings().sync_minutes, 15);
        assert!(!hub.refresh(), "nothing changed yet");

        // Postie saves a change. File times can be coarse, so make sure this one is later.
        std::thread::sleep(Duration::from_millis(30));
        std::fs::write(
            postie.join("settings.json"),
            br#"{"sync_minutes":30,"split_inbox":false,"window":{"width":900}}"#,
        )
        .unwrap();
        let later = SystemTime::now() + Duration::from_secs(2);
        std::fs::File::options().write(true).open(postie.join("settings.json")).unwrap().set_modified(later).unwrap();
        assert!(hub.refresh());
        assert_eq!((hub.settings().sync_minutes, hub.settings().split_inbox), (30, false));
        assert!(!hub.refresh());

        let mut ours = hub.settings();
        ours.undo_send_seconds = 20;
        hub.save_settings(&ours).unwrap();
        assert!(!hub.refresh(), "our own save isn't mistaken for Postie's");
        let saved: serde_json::Value =
            serde_json::from_slice(&std::fs::read(postie.join("settings.json")).unwrap()).unwrap();
        assert_eq!(saved["undo_send_seconds"], 20);
        assert_eq!(saved["sync_minutes"], 30);
        assert_eq!(saved["window"]["width"], 900, "what Postie keeps there for itself is still there");
        assert!(!dir.path().join("voxbase").join("mail").join("settings.json").exists());
    }
}
