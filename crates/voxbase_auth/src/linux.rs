//! Checking the account's password with PAM, the way a screen locker does.

use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::path::Path;

use anyhow::{Context, Result, bail};
use libloading::{Library, Symbol};
use zeroize::Zeroizing;

const SUCCESS: c_int = 0;
const BUF_ERR: c_int = 5;
const PERM_DENIED: c_int = 6;
const AUTH_ERR: c_int = 7;
const USER_UNKNOWN: c_int = 10;
const MAXTRIES: c_int = 11;
const CONV_ERR: c_int = 19;

const PROMPT_ECHO_OFF: c_int = 1;
const ERROR_MSG: c_int = 3;
const TEXT_INFO: c_int = 4;

/// An account with no password doesn't pass with an empty one.
const DISALLOW_NULL_AUTHTOK: c_int = 1;

#[repr(C)]
struct Message {
    style: c_int,
    text: *const c_char,
}

#[repr(C)]
struct Response {
    text: *mut c_char,
    code: c_int,
}

type Talk = unsafe extern "C" fn(c_int, *const *const Message, *mut *mut Response, *mut c_void) -> c_int;

#[repr(C)]
struct Conversation {
    talk: Talk,
    data: *mut c_void,
}

/// What PAM is told when it asks, and what it said along the way.
struct Exchange {
    /// The password with a NUL after it.
    password: Zeroizing<Vec<u8>>,
    said: Vec<String>,
}

/// PAM's questions: a hidden prompt gets the password, and anything it says is kept for the error.
unsafe extern "C" fn talk(
    count: c_int,
    messages: *const *const Message,
    responses: *mut *mut Response,
    data: *mut c_void,
) -> c_int {
    if count <= 0 || messages.is_null() || responses.is_null() || data.is_null() {
        return CONV_ERR;
    }
    // SAFETY: `data` is the `Exchange` handed to `pam_start`, which outlives the conversation, and PAM
    // passes `count` messages. The replies are allocated with the C allocator because PAM frees them.
    unsafe {
        let exchange = &mut *data.cast::<Exchange>();
        let replies = libc::calloc(count as usize, size_of::<Response>()).cast::<Response>();
        if replies.is_null() {
            return BUF_ERR;
        }
        for index in 0..count as usize {
            let message = *messages.add(index);
            if message.is_null() {
                continue;
            }
            match (*message).style {
                PROMPT_ECHO_OFF => (*replies.add(index)).text = libc::strdup(exchange.password.as_ptr().cast()),
                ERROR_MSG | TEXT_INFO if !(*message).text.is_null() => {
                    exchange.said.push(CStr::from_ptr((*message).text).to_string_lossy().trim().to_owned());
                }
                _ => {}
            }
        }
        *responses = replies;
    }
    SUCCESS
}

fn user_name() -> Result<CString> {
    let mut buffer = vec![0 as c_char; 16 * 1024];
    // SAFETY: `getpwuid_r` fills `entry` with pointers into `buffer`, both of which live to the end of
    // this function; the name is copied out before then.
    unsafe {
        let mut entry: libc::passwd = std::mem::zeroed();
        let mut found = std::ptr::null_mut();
        let code = libc::getpwuid_r(libc::getuid(), &mut entry, buffer.as_mut_ptr(), buffer.len(), &mut found);
        if code != 0 || found.is_null() || entry.pw_name.is_null() {
            bail!("VoxBase couldn't find out which account is signed in");
        }
        Ok(CStr::from_ptr(entry.pw_name).to_owned())
    }
}

/// The sign-in rules to check against. `login` is on every system; the others are what it includes on
/// systems that have dropped it.
fn service() -> &'static CStr {
    let known = [c"login", c"system-auth", c"common-auth"];
    let folders = ["/etc/pam.d", "/usr/lib/pam.d", "/usr/etc/pam.d"];
    known
        .into_iter()
        .find(|name| folders.iter().any(|folder| Path::new(folder).join(name.to_str().unwrap_or_default()).exists()))
        .unwrap_or(c"login")
}

pub fn check_password(password: &str) -> Result<bool> {
    if password.is_empty() || password.contains('\0') {
        return Ok(false);
    }
    let user = user_name()?;
    let mut exchange = Exchange { password: Zeroizing::new([password.as_bytes(), &[0]].concat()), said: Vec::new() };

    // SAFETY: the signatures below are PAM's, from `security/pam_appl.h`. The conversation and the
    // exchange it points to stay alive until `pam_end` has returned.
    let code = unsafe {
        let library = Library::new("libpam.so.0")
            .context("VoxBase couldn't load PAM, which is what checks the system password")?;
        let start: Symbol<
            unsafe extern "C" fn(*const c_char, *const c_char, *const Conversation, *mut *mut c_void) -> c_int,
        > = library.get(b"pam_start\0")?;
        let authenticate: Symbol<unsafe extern "C" fn(*mut c_void, c_int) -> c_int> =
            library.get(b"pam_authenticate\0")?;
        let end: Symbol<unsafe extern "C" fn(*mut c_void, c_int) -> c_int> = library.get(b"pam_end\0")?;

        let conversation = Conversation { talk, data: (&raw mut exchange).cast() };
        let mut handle = std::ptr::null_mut();
        let started = start(service().as_ptr(), user.as_ptr(), &conversation, &mut handle);
        if started != SUCCESS || handle.is_null() {
            bail!("the system wouldn't start checking the password (PAM error {started})");
        }
        let code = authenticate(handle, DISALLOW_NULL_AUTHTOK);
        end(handle, code);
        code
    };

    // What PAM said explains a refusal better than its number: "The account is locked due to 3 failed logins".
    let said = exchange.said.last().filter(|text| !text.is_empty());
    match code {
        SUCCESS => Ok(true),
        AUTH_ERR | USER_UNKNOWN => match said {
            Some(text) if text.to_lowercase().contains("lock") => bail!("{text}"),
            _ => Ok(false),
        },
        MAXTRIES | PERM_DENIED => {
            bail!("{}", said.map_or("The system refused: too many wrong attempts. Try again later.", |text| text))
        }
        _ => bail!(
            "{}",
            said.cloned().unwrap_or_else(|| format!("the system couldn't check the password (PAM error {code})"))
        ),
    }
}
