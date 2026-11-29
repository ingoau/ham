//! Windows Hello for HAM's app lock (see src/main/biometrics.ts).
//!
//! Two calls, both run off the JS thread:
//! - `available()`: whether Windows Hello (face, fingerprint or PIN) is set up.
//! - `verify(hwnd, message)`: show the Windows Hello prompt over HAM's window and
//!   say how it went: "verified", "canceled", or why it couldn't check.
//!
//! It only answers "is it the person at the computer?". HAM's password stays
//! the real unlock. On other platforms both calls say no.

use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Env, Error, Result, Status, Task};
use napi_derive::napi;

pub struct Availability;

impl Task for Availability {
    type Output = bool;
    type JsValue = bool;

    fn compute(&mut self) -> Result<bool> {
        guarded(imp::available).map_err(to_napi)
    }

    fn resolve(&mut self, _env: Env, output: bool) -> Result<bool> {
        Ok(output)
    }
}

pub struct Verify {
    hwnd: usize,
    message: String,
}

impl Task for Verify {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<String> {
        let (hwnd, message) = (self.hwnd, self.message.clone());
        guarded(move || imp::verify(hwnd, &message))
            .map(str::to_owned)
            .map_err(to_napi)
    }

    fn resolve(&mut self, _env: Env, output: String) -> Result<String> {
        Ok(output)
    }
}

/// napi-rs runs `compute` on a libuv thread without catching panics, and a panic
/// crossing that boundary would abort Electron's main process: turn it into an error.
fn guarded<T>(
    f: impl FnOnce() -> std::result::Result<T, String>,
) -> std::result::Result<T, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
        .unwrap_or_else(|_| Err("The Windows Hello add-on failed".to_owned()))
}

fn to_napi(message: String) -> Error {
    Error::new(Status::GenericFailure, message)
}

/// Whether Windows Hello is set up and ready.
#[napi]
pub fn available() -> AsyncTask<Availability> {
    AsyncTask::new(Availability)
}

/// Ask for Windows Hello over the window whose handle Electron's
/// `getNativeWindowHandle()` gives.
#[napi]
pub fn verify(hwnd: Buffer, message: String) -> Result<AsyncTask<Verify>> {
    let bytes: &[u8] = &hwnd;
    let size = std::mem::size_of::<usize>();
    if bytes.len() < size {
        return Err(Error::new(Status::InvalidArg, "Not a window handle"));
    }
    let mut raw = [0u8; std::mem::size_of::<usize>()];
    raw.copy_from_slice(&bytes[..size]);
    let hwnd = usize::from_ne_bytes(raw);
    if hwnd == 0 {
        return Err(Error::new(Status::InvalidArg, "Not a window handle"));
    }
    Ok(AsyncTask::new(Verify { hwnd, message }))
}

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread;
    use std::time::{Duration, Instant};
    use windows::core::{factory, w, HSTRING};
    use windows::Security::Credentials::UI::{
        UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
    };
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::{
        IUserConsentVerifierInterop, RoInitialize, RO_INIT_MULTITHREADED,
    };
    use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow};

    /// The Windows Hello prompt often opens behind HAM or without focus. Bring
    /// it forward once it appears (as Bitwarden does), for up to a few seconds.
    fn raise_prompt(done: Arc<AtomicBool>) {
        thread::spawn(move || {
            let start = Instant::now();
            while !done.load(Ordering::Relaxed) && start.elapsed() < Duration::from_secs(5) {
                if let Ok(prompt) = unsafe { FindWindowW(w!("Credential Dialog Xaml Host"), None) }
                {
                    if !prompt.is_invalid() {
                        let _ = unsafe { SetForegroundWindow(prompt) };
                        return;
                    }
                }
                thread::sleep(Duration::from_millis(50));
            }
        });
    }
    use windows_future::IAsyncOperation;

    /// WinRT calls need the thread in an apartment. libuv's pool threads may not
    /// be; if one already is (in any mode), that's fine too.
    fn init() {
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
    }

    pub fn available() -> Result<bool, String> {
        init();
        let availability = UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|op| op.join())
            .map_err(|e| e.message())?;
        Ok(availability == UserConsentVerifierAvailability::Available)
    }

    pub fn verify(hwnd: usize, message: &str) -> Result<&'static str, String> {
        init();
        let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()
            .map_err(|e| e.message())?;
        let op: IAsyncOperation<UserConsentVerificationResult> = unsafe {
            interop.RequestVerificationForWindowAsync(HWND(hwnd as *mut _), &HSTRING::from(message))
        }
        .map_err(|e| e.message())?;
        let done = Arc::new(AtomicBool::new(false));
        raise_prompt(done.clone());
        let result = op.join();
        done.store(true, Ordering::Relaxed);
        let result = result.map_err(|e| e.message())?;
        Ok(match result {
            UserConsentVerificationResult::Verified => "verified",
            UserConsentVerificationResult::Canceled => "canceled",
            UserConsentVerificationResult::DeviceNotPresent => "device-not-present",
            UserConsentVerificationResult::NotConfiguredForUser => "not-configured",
            UserConsentVerificationResult::DisabledByPolicy => "disabled-by-policy",
            UserConsentVerificationResult::DeviceBusy => "device-busy",
            UserConsentVerificationResult::RetriesExhausted => "retries-exhausted",
            _ => "failed",
        })
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn available() -> Result<bool, String> {
        Ok(false)
    }

    pub fn verify(_hwnd: usize, _message: &str) -> Result<&'static str, String> {
        Ok("unsupported")
    }
}
