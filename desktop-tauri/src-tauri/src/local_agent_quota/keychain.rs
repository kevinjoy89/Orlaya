#[cfg(any(target_os = "macos", test))]
use std::collections::HashMap;
#[cfg(any(target_os = "macos", test))]
use std::sync::{Arc, Condvar, Mutex, OnceLock};
#[cfg(any(target_os = "macos", test))]
use std::time::Duration;

#[cfg(target_os = "macos")]
const KEYCHAIN_PROMPT_TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(target_os = "macos")]
const MAX_SECRET_BYTES: u64 = 1024 * 1024;
#[cfg(target_os = "macos")]
const POLL_INTERVAL: Duration = Duration::from_millis(25);

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub(super) struct KeychainLookupKey {
    service: String,
    account: Option<String>,
}

#[cfg(any(target_os = "macos", test))]
impl KeychainLookupKey {
    pub(super) fn new(service: impl Into<String>, account: Option<impl Into<String>>) -> Self {
        Self {
            service: service.into(),
            account: account.map(Into::into),
        }
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum LookupOutcome {
    Found(Vec<u8>),
    NotGranted,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Default)]
struct EntryState {
    active: Option<Arc<AttemptSlot>>,
    suppressed: bool,
}

#[cfg(any(target_os = "macos", test))]
struct AttemptSlot {
    done: Mutex<Option<Option<Vec<u8>>>>,
    cv: Condvar,
}

#[cfg(any(target_os = "macos", test))]
impl AttemptSlot {
    fn new() -> Self {
        Self {
            done: Mutex::new(None),
            cv: Condvar::new(),
        }
    }

    fn wait(&self) -> Option<Vec<u8>> {
        let mut guard = self.done.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        while guard.is_none() {
            guard = self.cv.wait(guard).unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        guard.as_ref().and_then(Clone::clone)
    }

    fn resolve(&self, result: Option<Vec<u8>>) {
        let mut guard = self.done.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(result);
        self.cv.notify_all();
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Default)]
pub(super) struct LookupCoordinator {
    entries: Mutex<HashMap<KeychainLookupKey, Arc<Mutex<EntryState>>>>,
}

#[cfg(any(target_os = "macos", test))]
struct AttemptGuard<'a> {
    entry: &'a Mutex<EntryState>,
    slot: &'a AttemptSlot,
    completed: bool,
}

#[cfg(any(target_os = "macos", test))]
impl<'a> AttemptGuard<'a> {
    fn finish(mut self, outcome: LookupOutcome) -> Option<Vec<u8>> {
        let (result, suppressed) = match outcome {
            LookupOutcome::Found(bytes) => (Some(bytes), false),
            LookupOutcome::NotGranted => (None, true),
        };
        {
            let mut state = self.entry.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            state.active = None;
            state.suppressed = suppressed;
        }
        self.slot.resolve(result.clone());
        self.completed = true;
        result
    }
}

#[cfg(any(target_os = "macos", test))]
impl Drop for AttemptGuard<'_> {
    fn drop(&mut self) {
        if self.completed {
            return;
        }
        let mut state = self.entry.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.active = None;
        state.suppressed = true;
        self.slot.resolve(None);
    }
}

#[cfg(any(target_os = "macos", test))]
impl LookupCoordinator {
    fn entry_for(&self, key: &KeychainLookupKey) -> Arc<Mutex<EntryState>> {
        let mut entries = self.entries.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        entries
            .entry(key.clone())
            .or_insert_with(|| Arc::new(Mutex::new(EntryState::default())))
            .clone()
    }

    /// Coordinate single-flight keychain lookups and suppress background retries after denial or timeout
    pub(super) fn lookup_with<F>(
        &self,
        key: &KeychainLookupKey,
        force: bool,
        runner: F,
    ) -> Option<Vec<u8>>
    where
        F: FnOnce() -> LookupOutcome,
    {
        let entry = self.entry_for(key);
        let slot = {
            let mut state = entry.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(active) = state.active.clone() {
                drop(state);
                return active.wait();
            }
            if state.suppressed && !force {
                return None;
            }
            let slot = Arc::new(AttemptSlot::new());
            state.active = Some(slot.clone());
            slot
        };

        let guard = AttemptGuard {
            entry: &entry,
            slot: &slot,
            completed: false,
        };
        let outcome = runner();
        guard.finish(outcome)
    }
}

#[cfg(target_os = "macos")]
fn coordinator() -> &'static LookupCoordinator {
    static COORDINATOR: OnceLock<LookupCoordinator> = OnceLock::new();
    COORDINATOR.get_or_init(LookupCoordinator::default)
}

#[cfg(target_os = "macos")]
pub(super) fn find_generic_password(
    service: &str,
    account: Option<&str>,
    force: bool,
) -> Option<Vec<u8>> {
    let key = KeychainLookupKey::new(service, account);
    let owned_service = service.to_owned();
    let owned_account = account.map(str::to_owned);
    coordinator().lookup_with(&key, force, || {
        run_security_find_generic_password(&owned_service, owned_account.as_deref())
    })
}

#[cfg(not(target_os = "macos"))]
pub(super) fn find_generic_password(
    _service: &str,
    _account: Option<&str>,
    _force: bool,
) -> Option<Vec<u8>> {
    None
}

#[cfg(target_os = "macos")]
fn run_security_find_generic_password(service: &str, account: Option<&str>) -> LookupOutcome {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    let mut command = Command::new("/usr/bin/security");
    command.arg("find-generic-password").args(["-s", service]);
    if let Some(account) = account {
        command.args(["-a", account]);
    }
    command
        .arg("-w")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let Ok(mut process) = command.spawn() else {
        return LookupOutcome::NotGranted;
    };

    // Drain stdout on a reader thread so large secrets cannot fill the pipe buffer before wait exits
    let stdout = process.stdout.take();
    let reader_handle = stdout.map(|pipe| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = pipe.take(MAX_SECRET_BYTES).read_to_end(&mut bytes);
            bytes
        })
    });

    let deadline = Instant::now() + KEYCHAIN_PROMPT_TIMEOUT;
    let exited_ok = loop {
        match process.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(POLL_INTERVAL),
            _ => {
                let _ = process.kill();
                let _ = process.wait();
                break false;
            }
        }
    };

    let bytes = reader_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();

    if exited_ok {
        LookupOutcome::Found(bytes)
    } else {
        LookupOutcome::NotGranted
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Barrier;

    #[test]
    fn suppresses_non_forced_retries_after_denial_until_manual_refresh_succeeds() {
        let coord = LookupCoordinator::default();
        let key = KeychainLookupKey::new("ZCode Credential Encryption", Some("acct"));
        let calls = AtomicUsize::new(0);

        let first = coord.lookup_with(&key, false, || {
            calls.fetch_add(1, Ordering::SeqCst);
            LookupOutcome::NotGranted
        });
        assert_eq!(first, None);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        let auto_retry = coord.lookup_with(&key, false, || {
            calls.fetch_add(1, Ordering::SeqCst);
            LookupOutcome::Found(b"should-not-run".to_vec())
        });
        assert_eq!(auto_retry, None);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        let manual_retry = coord.lookup_with(&key, true, || {
            calls.fetch_add(1, Ordering::SeqCst);
            LookupOutcome::Found(b"secret-key".to_vec())
        });
        assert_eq!(manual_retry.as_deref(), Some(b"secret-key".as_slice()));
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        let after_recovery = coord.lookup_with(&key, false, || {
            calls.fetch_add(1, Ordering::SeqCst);
            LookupOutcome::Found(b"fresh-read".to_vec())
        });
        assert_eq!(after_recovery.as_deref(), Some(b"fresh-read".as_slice()));
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn deduplicates_concurrent_lookups_for_the_same_key() {
        let coord = Arc::new(LookupCoordinator::default());
        let key = KeychainLookupKey::new("ZCode Credential Encryption", Some("acct"));
        let calls = Arc::new(AtomicUsize::new(0));
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));

        let c1 = coord.clone();
        let k1 = key.clone();
        let calls1 = calls.clone();
        let entered1 = entered.clone();
        let release1 = release.clone();
        let t1 = std::thread::spawn(move || {
            c1.lookup_with(&k1, false, || {
                calls1.fetch_add(1, Ordering::SeqCst);
                entered1.wait();
                release1.wait();
                LookupOutcome::Found(b"shared-secret".to_vec())
            })
        });

        entered.wait();

        let c2 = coord.clone();
        let k2 = key.clone();
        let calls2 = calls.clone();
        let t2 = std::thread::spawn(move || {
            c2.lookup_with(&k2, true, || {
                calls2.fetch_add(1, Ordering::SeqCst);
                LookupOutcome::Found(b"duplicate-prompt".to_vec())
            })
        });

        std::thread::sleep(Duration::from_millis(30));
        release.wait();

        assert_eq!(t1.join().unwrap().as_deref(), Some(b"shared-secret".as_slice()));
        assert_eq!(t2.join().unwrap().as_deref(), Some(b"shared-secret".as_slice()));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn concurrent_forced_waiter_receives_denial_without_reprompting() {
        let coord = Arc::new(LookupCoordinator::default());
        let key = KeychainLookupKey::new("Claude Code-credentials", None::<String>);
        let calls = Arc::new(AtomicUsize::new(0));
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));

        let c1 = coord.clone();
        let k1 = key.clone();
        let calls1 = calls.clone();
        let entered1 = entered.clone();
        let release1 = release.clone();
        let t1 = std::thread::spawn(move || {
            c1.lookup_with(&k1, false, || {
                calls1.fetch_add(1, Ordering::SeqCst);
                entered1.wait();
                release1.wait();
                LookupOutcome::NotGranted
            })
        });

        entered.wait();

        let c2 = coord.clone();
        let k2 = key.clone();
        let calls2 = calls.clone();
        let t2 = std::thread::spawn(move || {
            c2.lookup_with(&k2, true, || {
                calls2.fetch_add(1, Ordering::SeqCst);
                LookupOutcome::Found(b"unexpected-second-prompt".to_vec())
            })
        });

        std::thread::sleep(Duration::from_millis(30));
        release.wait();

        assert_eq!(t1.join().unwrap(), None);
        assert_eq!(t2.join().unwrap(), None);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
