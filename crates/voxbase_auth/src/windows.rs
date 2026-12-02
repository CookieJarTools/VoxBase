//! Windows Hello where it is set up, and the account's own sign-in where it isn't.

use anyhow::{Context, Result, bail};
use windows::Security::Credentials::UI::{
    UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
};
use windows::Win32::Foundation::{CloseHandle, ERROR_LOGON_FAILURE, HANDLE, HWND};
use windows::Win32::Security::Authentication::Identity::{GetUserNameExW, NameSamCompatible};
use windows::Win32::Security::{LOGON32_LOGON_INTERACTIVE, LOGON32_PROVIDER_DEFAULT, LogonUserW};
use windows::Win32::System::WinRT::{IUserConsentVerifierInterop, RO_INIT_MULTITHREADED, RoInitialize};
use windows::core::{HSTRING, PCWSTR, PWSTR, factory};
use windows_future::IAsyncOperation;

use crate::Method;

/// Commands run on worker threads, which have to join the Windows Runtime before using it. Joining twice
/// is harmless.
fn join_runtime() {
    // SAFETY: no other state depends on this thread's apartment.
    _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
}

pub fn method() -> Method {
    join_runtime();
    let available = UserConsentVerifier::CheckAvailabilityAsync().and_then(|asked| asked.join());
    if available == Ok(UserConsentVerifierAvailability::Available) { Method::Prompt } else { Method::Password }
}

pub fn confirm(reason: &str, window: Option<isize>) -> Result<bool> {
    join_runtime();
    let window = window.context("there is no window to show the Windows prompt over")?;
    let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
    // SAFETY: `window` is the handle of VoxBase's own window, which is open while a command runs.
    let asked: IAsyncOperation<UserConsentVerificationResult> =
        unsafe { interop.RequestVerificationForWindowAsync(HWND(window as _), &HSTRING::from(reason))? };
    match asked.join()? {
        UserConsentVerificationResult::Verified => Ok(true),
        UserConsentVerificationResult::RetriesExhausted => bail!("Too many wrong attempts. Try again later."),
        _ => Ok(false),
    }
}

/// The signed-in account as `(domain, user)`.
fn account() -> Result<(Vec<u16>, Vec<u16>)> {
    let mut buffer = vec![0u16; 512];
    let mut length = buffer.len() as u32;
    // SAFETY: `length` is the buffer's size on the way in and the name's length on the way out.
    if !unsafe { GetUserNameExW(NameSamCompatible, Some(PWSTR(buffer.as_mut_ptr())), &mut length) } {
        bail!("VoxBase couldn't find out which account is signed in");
    }
    let name = &buffer[..length as usize];
    let split = name.iter().position(|unit| *unit == u16::from(b'\\')).context("the account has no domain")?;
    let terminated = |part: &[u16]| part.iter().copied().chain([0]).collect();
    Ok((terminated(&name[..split]), terminated(&name[split + 1..])))
}

pub fn check_password(password: &str) -> Result<bool> {
    if password.is_empty() {
        return Ok(false);
    }
    let (domain, user) = account()?;
    let mut password: Vec<u16> = password.encode_utf16().chain([0]).collect();
    let mut token = HANDLE::default();
    // SAFETY: every string is NUL-terminated and outlives the call; the token is closed once it has
    // shown the password was right.
    let outcome = unsafe {
        LogonUserW(
            PCWSTR(user.as_ptr()),
            PCWSTR(domain.as_ptr()),
            PCWSTR(password.as_ptr()),
            LOGON32_LOGON_INTERACTIVE,
            LOGON32_PROVIDER_DEFAULT,
            &mut token,
        )
    };
    password.fill(0);
    match outcome {
        Ok(()) => {
            // SAFETY: `LogonUserW` succeeded, so the token is open.
            _ = unsafe { CloseHandle(token) };
            Ok(true)
        }
        Err(error) if error.code() == ERROR_LOGON_FAILURE.to_hresult() => Ok(false),
        Err(error) => bail!("Windows couldn't check the password: {}", error.message()),
    }
}
