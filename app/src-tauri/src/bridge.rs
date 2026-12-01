//! A development aid, compiled into debug builds only: the same commands and events the window gets, over
//! HTTP on this machine, so the front end can run against the real back end in an ordinary browser tab.
//!
//! It is off unless `VOXBASE_DEV_BRIDGE=1` is set. It listens on 127.0.0.1 only and answers only requests
//! whose `Origin` is the Vite dev server, which a page on any other site can't forge.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tiny_http::{Header, Method, Request, Response, Server};

use crate::backend::Backend;

pub const PORT: u16 = 1441;
const ORIGIN: &str = "http://localhost:1440";
/// Events are kept this long for a tab that is slow to ask.
const KEPT: usize = 2000;

#[derive(Default)]
struct Events {
    queue: Mutex<(u64, VecDeque<(u64, Value)>)>,
    arrived: Condvar,
}

pub fn enabled() -> bool {
    std::env::var("VOXBASE_DEV_BRIDGE").is_ok_and(|value| value == "1")
}

/// Serves until the process ends.
pub fn serve(backend: Arc<Backend>) {
    let server = match Server::http(("127.0.0.1", PORT)) {
        Ok(server) => server,
        Err(error) => return eprintln!("the development bridge couldn't listen on port {PORT}: {error}"),
    };
    eprintln!("development bridge on http://127.0.0.1:{PORT} for {ORIGIN}");

    let events = Arc::new(Events::default());
    let sink = events.clone();
    backend.ctx.add_sink(move |event, payload| {
        let mut queue = sink.queue.lock().expect("never poisoned");
        queue.0 += 1;
        let entry = (queue.0, json!({ "event": event, "payload": payload }));
        queue.1.push_back(entry);
        if queue.1.len() > KEPT {
            queue.1.pop_front();
        }
        sink.arrived.notify_all();
    });

    for request in server.incoming_requests() {
        let backend = backend.clone();
        let events = events.clone();
        std::thread::spawn(move || handle(request, &backend, &events));
    }
}

fn handle(mut request: Request, backend: &Backend, events: &Events) {
    let from_dev_server = request.headers().iter().any(|header| header.field.equiv("Origin") && header.value == ORIGIN);
    if !from_dev_server {
        _ = request.respond(Response::empty(403));
        return;
    }
    let body = match (request.method(), request.url().split('?').next().unwrap_or("")) {
        (Method::Options, _) => Value::Null,
        (Method::Post, "/call") => call(&mut request, backend),
        (Method::Get, "/events") => wait_for_events(request.url(), events),
        _ => {
            _ = request.respond(Response::empty(404));
            return;
        }
    };
    let mut response = Response::from_string(body.to_string());
    for (name, value) in [
        ("Content-Type", "application/json"),
        ("Access-Control-Allow-Origin", ORIGIN),
        ("Access-Control-Allow-Headers", "Content-Type"),
    ] {
        response.add_header(Header::from_bytes(name, value).expect("a valid header"));
    }
    _ = request.respond(response);
}

fn call(request: &mut Request, backend: &Backend) -> Value {
    let mut text = String::new();
    if let Err(error) = request.as_reader().read_to_string(&mut text) {
        return json!({ "error": error.to_string() });
    }
    let Ok(Value::Object(mut body)) = serde_json::from_str(&text) else {
        return json!({ "error": "the request isn't JSON" });
    };
    let command = body.get("command").and_then(Value::as_str).unwrap_or_default().to_owned();
    let args = body.remove("args").unwrap_or(Value::Null);
    match backend.dispatch(&command, args) {
        Ok(value) => json!({ "ok": value }),
        Err(error) => json!({ "error": format!("{error:#}") }),
    }
}

/// Answers with the events after `?after=`, waiting a while if there are none yet.
fn wait_for_events(url: &str, events: &Events) -> Value {
    let after: Option<u64> = url.split_once("after=").and_then(|(_, number)| number.parse().ok());
    let queue = events.queue.lock().expect("never poisoned");
    // A tab that has just opened starts from now rather than replaying what it missed.
    let Some(after) = after else { return json!({ "last": queue.0, "events": [] }) };
    let (queue, _) = events
        .arrived
        .wait_timeout_while(queue, Duration::from_secs(20), |queue| queue.0 <= after)
        .expect("never poisoned");
    let fresh: Vec<&Value> = queue.1.iter().filter(|(number, _)| *number > after).map(|(_, event)| event).collect();
    json!({ "last": queue.0, "events": fresh })
}
