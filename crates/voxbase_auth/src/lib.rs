//! Asks the system whether the person at the keyboard is the one signed in.
//!
//! VoxBase never stores a password and has none of its own. On Windows the system shows its own prompt
//! (Windows Hello: a PIN, a fingerprint or a face) where that is set up. Everywhere else VoxBase asks for
//! the account's password and hands it to the system to check: PAM on Linux, the account's sign-in on
//! Windows.

use anyhow::Result;

pub mod vault;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;

/// How this system checks who is there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    /// The system shows its own prompt; see [`confirm`].
    Prompt,
    /// VoxBase asks for the account's password; see [`check_password`].
    Password,
}

impl Method {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Prompt => "prompt",
            Self::Password => "password",
        }
    }
}

/// What to use here, or `None` where VoxBase can't check at all.
pub fn method() -> Option<Method> {
    #[cfg(target_os = "linux")]
    return Some(Method::Password);
    #[cfg(windows)]
    return Some(windows::method());
    #[cfg(not(any(target_os = "linux", windows)))]
    None
}

/// Shows the system's own prompt over `window` (a window handle) with `reason` in it, and waits for the
/// answer. `Ok(false)` is a prompt that was cancelled or failed.
pub fn confirm(reason: &str, window: Option<isize>) -> Result<bool> {
    #[cfg(windows)]
    return windows::confirm(reason, window);
    #[cfg(not(windows))]
    {
        _ = (reason, window);
        anyhow::bail!("this system has no prompt of its own for this")
    }
}

/// Whether `password` is the signed-in account's password. `Ok(false)` is a wrong password; an error is
/// the system refusing to check, such as an account locked after too many wrong attempts.
pub fn check_password(password: &str) -> Result<bool> {
    #[cfg(target_os = "linux")]
    return linux::check_password(password);
    #[cfg(windows)]
    return windows::check_password(password);
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        _ = password;
        anyhow::bail!("VoxBase can't check the system password on this system")
    }
}
