//! Global shortcut for the quick panel.
//!
//! ## One toggle path
//!
//! A shortcut press must behave exactly like a tray single click: same window,
//! same placement, same collapse rules. The handler therefore calls
//! `quick_panel::toggle`, which is the same entry the tray gesture and the
//! panel's own hide command use. Anything else would give the shortcut its own
//! visibility rules and the panel would start behaving differently depending on
//! how it was opened.
//!
//! ## Why rebinding is not "unregister then register"
//!
//! A failed registration must never leave the user worse off than before, so
//! `rebind` keeps the previous binding and restores it when the new one is
//! refused. The alternative - clear first, report the error - leaves a user who
//! tried one bad combination with no shortcut at all, which is exactly the
//! failure mode the issue asks to avoid.
//!
//! ## Registration backends
//!
//! The real backend is the official `tauri-plugin-global-shortcut` plugin.
//! `Registrar` is a trait so the selftest can drive the same rebinding logic
//! against a backend that reports a conflict on demand: a real conflict needs a
//! second application holding the combination, which an automated run cannot
//! arrange reliably. The selftest asserts the logic and the real registration
//! separately, and says which half is OS-verified.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::shortcut_spec::{parse_accelerator, Accelerator, ShortcutError};

/// A failure the panel can render: a stable code plus a human sentence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShortcutFailure {
    pub code: &'static str,
    pub message: String,
}

impl ShortcutFailure {
    fn new(error: ShortcutError, message: impl Into<String>) -> Self {
        Self {
            code: error.code(),
            message: message.into(),
        }
    }

    /// JSON handed back through the IPC error channel.
    ///
    /// Tauri serialises a command error as a string, so the code travels inside
    /// a JSON object: the panel parses it and maps the code to localised copy,
    /// which keeps the wording out of Rust.
    pub fn to_json(&self) -> String {
        serde_json::json!({ "code": self.code, "message": self.message }).to_string()
    }
}

/// The backend that actually registers combinations with the operating system.
pub trait Registrar: Send + Sync {
    fn register(&self, accelerator: &Accelerator) -> Result<(), ShortcutError>;
    fn unregister(&self, accelerator: &Accelerator) -> Result<(), ShortcutError>;
}

/// The real backend: the official global-shortcut plugin.
pub struct PluginRegistrar {
    app: AppHandle,
}

impl PluginRegistrar {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl Registrar for PluginRegistrar {
    fn register(&self, accelerator: &Accelerator) -> Result<(), ShortcutError> {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        // The plugin's string API takes `&str` (a `String` does not implement
        // its `TryInto<ShortcutWrapper>`), so the accelerator is built first.
        let accelerator = accelerator.plugin_accelerator();
        self.app
            .global_shortcut()
            .on_shortcut(accelerator.as_str(), move |app, _, event| {
                use tauri_plugin_global_shortcut::ShortcutState;
                // Only the press fires the toggle: the release arrives as a
                // second event and would toggle the panel straight back.
                if event.state == ShortcutState::Pressed {
                    on_trigger(app);
                }
            })
            .map_err(classify_plugin_error)
    }

    fn unregister(&self, accelerator: &Accelerator) -> Result<(), ShortcutError> {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        let accelerator = accelerator.plugin_accelerator();
        self.app
            .global_shortcut()
            .unregister(accelerator.as_str())
            .map_err(classify_plugin_error)
    }
}

/// Map the plugin's error text onto the stable codes.
///
/// The plugin flattens every failure into a message string, so this is a text
/// match rather than a typed match. The two cases that matter for the user are
/// "someone else owns it" (conflict) and "the system refused" (unavailable);
/// anything unrecognised is reported as unavailable rather than invented as a
/// conflict, because a wrong conflict message tells the user to pick another
/// combination when that may not help.
fn classify_plugin_error(error: tauri_plugin_global_shortcut::Error) -> ShortcutError {
    let text = error.to_string();
    let lower = text.to_ascii_lowercase();
    if lower.contains("already registered") {
        ShortcutError::Conflict
    } else if lower.contains("parse") || lower.contains("couldn't recognize") || lower.contains("unexpected") {
        ShortcutError::Invalid
    } else {
        ShortcutError::Unavailable
    }
}

/// The binding currently in force.
#[derive(Debug, Default)]
pub struct BindingState {
    bound: Option<Accelerator>,
}

impl BindingState {
    pub fn bound(&self) -> Option<&Accelerator> {
        self.bound.as_ref()
    }

    /// Canonical spelling of the binding, or an empty string when unbound.
    pub fn canonical(&self) -> String {
        self.bound
            .as_ref()
            .map(Accelerator::canonical)
            .unwrap_or_default()
    }
}

/// Rebind the global shortcut, keeping the previous binding on failure.
///
/// Returns the canonical spelling of the new binding (`""` when unbound).
pub fn rebind<R: Registrar + ?Sized>(
    state: &mut BindingState,
    registrar: &R,
    raw: &str,
) -> Result<String, ShortcutFailure> {
    let next = match parse_accelerator(raw) {
        Ok(next) => next,
        Err(error) => {
            return Err(ShortcutFailure::new(
                error,
                format!("Cannot use \"{}\" as a global shortcut", raw.trim()),
            ))
        }
    };

    // Unbind: the in-memory binding is cleared even if the system call fails,
    // so the panel never keeps claiming a shortcut the user just removed.
    let Some(next) = next else {
        if let Some(previous) = state.bound.take() {
            if let Err(error) = registrar.unregister(&previous) {
                log::warn!("注销全局快捷键 {} 失败：{error}", previous.canonical());
            }
        }
        return Ok(String::new());
    };

    // Re-applying the same combination is a no-op: unregistering and
    // registering again would make the shortcut blink out of existence and
    // could race with a press arriving in between.
    if state.bound.as_ref() == Some(&next) {
        return Ok(next.canonical());
    }

    let previous = state.bound.clone();
    if let Some(old) = previous.as_ref() {
        if let Err(error) = registrar.unregister(old) {
            // Keep going: the new registration is still worth attempting, and
            // a stale registration is cleaned up on the next successful bind.
            log::warn!("注销旧全局快捷键 {} 失败：{error}", old.canonical());
        }
    }

    match registrar.register(&next) {
        Ok(()) => {
            state.bound = Some(next.clone());
            Ok(next.canonical())
        }
        Err(error) => {
            // Roll back to the previous binding so a failed change never
            // leaves the user without a working shortcut.
            let restored = previous.as_ref().map(|old| {
                let result = registrar.register(old);
                if let Err(e) = &result {
                    log::warn!("回滚全局快捷键 {} 失败：{e}", old.canonical());
                }
                result.is_ok()
            });
            state.bound = if restored == Some(true) { previous } else { None };
            Err(ShortcutFailure::new(
                error,
                format!(
                    "Cannot register \"{}\" as a global shortcut",
                    next.canonical()
                ),
            ))
        }
    }
}

/// Managed state: the current binding plus the backend that owns it.
pub struct ShortcutManager {
    state: Mutex<BindingState>,
    registrar: Mutex<Box<dyn Registrar>>,
}

impl ShortcutManager {
    fn new(registrar: Box<dyn Registrar>) -> Self {
        Self {
            state: Mutex::new(BindingState::default()),
            registrar: Mutex::new(registrar),
        }
    }

    /// Canonical spelling of the current binding, or `""` when unbound.
    pub fn canonical(&self) -> String {
        self.state
            .lock()
            .map(|state| state.canonical())
            .unwrap_or_default()
    }

    /// Rebind through the current backend.
    pub fn apply(&self, raw: &str) -> Result<String, ShortcutFailure> {
        let mut state = self.state.lock().expect("shortcut state lock poisoned");
        let registrar = self.registrar.lock().expect("shortcut registrar lock poisoned");
        rebind(&mut state, &**registrar, raw)
    }

    /// Whether a binding is in force (used by the trigger path and selftest).
    pub fn is_bound(&self) -> bool {
        self.state
            .lock()
            .map(|state| state.bound().is_some())
            .unwrap_or(false)
    }

    /// Swap the backend. Debug-only: the selftest uses it to drive a conflict
    /// that a real desktop session cannot produce on demand.
    #[cfg(debug_assertions)]
    pub fn swap_registrar(&self, registrar: Box<dyn Registrar>) -> Box<dyn Registrar> {
        let mut slot = self.registrar.lock().expect("shortcut registrar lock poisoned");
        std::mem::replace(&mut *slot, registrar)
    }
}

fn manager(app: &AppHandle) -> Option<tauri::State<'_, ShortcutManager>> {
    app.try_state::<ShortcutManager>()
}

/// Register the manager and bind whatever the settings file holds.
///
/// Called once from `shell::init`. A stored binding that the system now refuses
/// (another application took it while Orlaya was closed) is logged and dropped
/// to unbound rather than retried in a loop; the panel shows the binding the
/// settings file holds and the next save reports the conflict.
pub(super) fn init(app: &AppHandle) {
    app.manage(ShortcutManager::new(Box::new(PluginRegistrar::new(
        app.clone(),
    ))));
    let Some(data_dir) = crate::gateway::resolve_data_dir(app).ok() else {
        return;
    };
    let stored = crate::settings::read(&data_dir).quick_panel_shortcut;
    if stored.is_empty() {
        return;
    }
    let Some(manager) = manager(app) else {
        return;
    };
    match manager.apply(&stored) {
        Ok(canonical) => log::info!("全局快捷键已注册：{canonical}"),
        Err(failure) => log::warn!(
            "启动时注册全局快捷键失败（{}）：{}",
            failure.code,
            failure.message
        ),
    }
}

/// The single trigger entry shared by the plugin handler and the selftest.
///
/// It refuses to act when no binding is in force: the plugin stops delivering
/// events once a combination is unregistered, but the selftest drives this
/// function directly, and "unbound means no toggle" is the behaviour the user
/// observes after clearing the shortcut.
pub(super) fn on_trigger(app: &AppHandle) {
    let bound = manager(app).map(|m| m.is_bound()).unwrap_or(false);
    if !bound {
        log::info!("全局快捷键事件被忽略：当前未绑定");
        return;
    }
    log::info!("全局快捷键 → 切换快捷面板");
    super::quick_panel::toggle(app);
}

/// Re-apply the shortcut after the settings changed, returning the canonical
/// binding or the failure to report.
pub(super) fn apply_setting(app: &AppHandle, raw: &str) -> Result<String, ShortcutFailure> {
    match manager(app) {
        Some(manager) => manager.apply(raw),
        None => Err(ShortcutFailure::new(
            ShortcutError::Unavailable,
            "Global shortcut support is not initialised",
        )),
    }
}

/// Run one trigger on the main thread.
///
/// Window creation on macOS belongs on the main thread, and the plugin's real
/// handler runs there too (the hotkey event arrives on the CFRunLoop). Driving
/// the trigger from the selftest thread without this hop would exercise a
/// different code path from the one a real key press takes.
#[cfg(debug_assertions)]
fn trigger_on_main(app: &AppHandle) {
    let app_for_main = app.clone();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    if app
        .run_on_main_thread(move || {
            on_trigger(&app_for_main);
            let _ = done_tx.send(());
        })
        .is_ok()
    {
        let _ = done_rx.recv_timeout(std::time::Duration::from_secs(5));
    }
}

/// A backend that refuses one specific combination, standing in for "another
/// application owns the combination the user just picked".
///
/// A real conflict needs a second process holding that exact combination for as
/// long as the assertion runs; an automated scenario cannot arrange that
/// reliably, so the conflict path is driven against this backend while the
/// successful registration path is driven against the real plugin.
///
/// The refusal is per combination on purpose: a conflict means one combination
/// is taken, not that the system refuses everything. A backend that refused
/// every registration would also fail the rollback, and the assertion would
/// then test "no shortcut survives" instead of "the old shortcut survives".
#[cfg(debug_assertions)]
struct ConflictOnRegistrar {
    taken: String,
}

#[cfg(debug_assertions)]
impl Registrar for ConflictOnRegistrar {
    fn register(&self, accelerator: &Accelerator) -> Result<(), ShortcutError> {
        if accelerator.canonical() == self.taken {
            Err(ShortcutError::Conflict)
        } else {
            Ok(())
        }
    }

    fn unregister(&self, _accelerator: &Accelerator) -> Result<(), ShortcutError> {
        Ok(())
    }
}

/// Debug selftest for the global shortcut: registration, the shared toggle
/// path, rebinding, unbinding and a refused rebinding that must roll back.
///
/// ## What is and is not verified here
///
/// Registration and unregistration go through the real plugin, so the
/// operating system accepts or refuses them for real. The trigger, however, is
/// called directly instead of being produced by an actual key press: pressing a
/// system-wide combination from an automated run needs accessibility
/// permission for the automation host, which this repository cannot assume.
/// The chain from "the plugin delivers an event" to `on_trigger` is a single
/// function call with no logic of its own, so the untested remainder is the OS
/// input path, not Orlaya's handling.
#[cfg(debug_assertions)]
pub(super) fn run_selftest(app: &AppHandle) {
    use std::time::{Duration, Instant};

    let app = app.clone();
    std::thread::spawn(move || {
        let mut checks: Vec<(&'static str, bool, String)> = Vec::new();
        let Some(manager) = app.try_state::<ShortcutManager>() else {
            log::error!("[selftest][shortcut] FAIL manager-missing");
            log::info!("[selftest][shortcut] DONE passed=0 failed=1");
            return;
        };
        let Some(panel_app) = app.try_state::<crate::gateway::Gateway>().map(|_| app.clone()) else {
            log::error!("[selftest][shortcut] FAIL gateway-missing");
            log::info!("[selftest][shortcut] DONE passed=0 failed=1");
            return;
        };
        // The panel collapses on focus loss; the selftest drives visibility
        // directly and must not race that handler.
        super::quick_panel::SELFTEST_IGNORE_FOCUS_LOSS
            .store(true, std::sync::atomic::Ordering::SeqCst);

        let visible_now = || {
            super::quick_panel::window(&panel_app)
                .map(|w| w.is_visible().unwrap_or(false))
                .unwrap_or(false)
        };
        let wait_visible = |want: bool, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                if visible_now() == want {
                    return true;
                }
                if Instant::now() >= deadline {
                    return visible_now() == want;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        let system_has = |canonical: &str| -> bool {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            app.global_shortcut().is_registered(canonical)
        };

        // 1) A real binding reaches the operating system.
        let first = "Ctrl+Alt+Shift+F18";
        let bound = manager.apply(first);
        checks.push((
            "registration-reaches-the-os",
            bound.as_deref() == Ok(first) && system_has(first),
            format!("apply={bound:?} system_has={}", system_has(first)),
        ));

        // 2) The trigger runs the same toggle the tray uses: press opens,
        //    press again closes.
        trigger_on_main(&app);
        let opened = wait_visible(true, 3000);
        trigger_on_main(&app);
        let closed = wait_visible(false, 3000);
        checks.push((
            "trigger-toggles-the-panel",
            opened && closed,
            format!("opened={opened} closed={closed}"),
        ));

        // 2b) The shortcut works with the main window hidden. The tray path is
        //     covered by the tray selftest; this asserts the shortcut shares it
        //     rather than depending on a visible main window.
        let main = super::window::main_window(&app);
        let main_was_visible = main
            .as_ref()
            .map(|w| w.is_visible().unwrap_or(false))
            .unwrap_or(false);
        if let Some(main) = main.as_ref() {
            let _ = main.hide();
        }
        let main_hidden = main
            .as_ref()
            .map(|w| !w.is_visible().unwrap_or(false))
            .unwrap_or(false);
        trigger_on_main(&app);
        let opened_from_hidden = wait_visible(true, 3000);
        trigger_on_main(&app);
        let closed_from_hidden = wait_visible(false, 3000);
        if main_was_visible {
            if let Some(main) = main.as_ref() {
                let _ = main.show();
            }
        }
        checks.push((
            "works-with-main-window-hidden",
            main_hidden && opened_from_hidden && closed_from_hidden,
            format!(
                "main_hidden={main_hidden} opened={opened_from_hidden} closed={closed_from_hidden}"
            ),
        ));

        // 3) Rebinding releases the old combination and claims the new one.
        let second = "Ctrl+Alt+Shift+F19";
        let rebound = manager.apply(second);
        checks.push((
            "rebind-releases-the-old-combination",
            rebound.as_deref() == Ok(second) && !system_has(first) && system_has(second),
            format!(
                "apply={rebound:?} old_registered={} new_registered={}",
                system_has(first),
                system_has(second)
            ),
        ));

        // 4) The new combination drives the same toggle path.
        trigger_on_main(&app);
        let reopened = wait_visible(true, 3000);
        trigger_on_main(&app);
        let reclosed = wait_visible(false, 3000);
        checks.push((
            "rebound-shortcut-still-toggles",
            reopened && reclosed,
            format!("opened={reopened} closed={reclosed}"),
        ));

        // 5) Unbinding releases the combination and the trigger stops acting.
        let cleared = manager.apply("");
        let released = !system_has(second);
        trigger_on_main(&app);
        std::thread::sleep(Duration::from_millis(250));
        let stayed_hidden = !visible_now();
        checks.push((
            "unbind-releases-and-stops-triggering",
            cleared.as_deref() == Ok("") && released && stayed_hidden,
            format!(
                "apply={cleared:?} released={released} stayed_hidden={stayed_hidden}"
            ),
        ));

        // 6) A refused rebinding keeps the previous binding and reports a code.
        let before = manager.apply(first);
        let previous = manager.swap_registrar(Box::new(ConflictOnRegistrar {
            taken: "Ctrl+Alt+Shift+F20".to_string(),
        }));
        let refused = manager.apply("Ctrl+Alt+Shift+F20");
        let kept = manager.canonical();
        let restored = manager.swap_registrar(previous);
        drop(restored);
        checks.push((
            "conflict-keeps-the-old-binding",
            before.as_deref() == Ok(first)
                && refused.as_ref().err().map(|f| f.code) == Some("shortcut_conflict")
                && kept == first,
            format!("before={before:?} refused={refused:?} kept={kept:?}"),
        ));

        // 7) The full save path the panel uses: `shell_set_settings` claims the
        //    combination, persists the canonical spelling and returns the
        //    refreshed payload. A combination the parser rejects comes back as
        //    a structured code and leaves both the registration and the file
        //    untouched.
        let saved = tauri::async_runtime::block_on(super::commands::shell_set_settings(
            app.clone(),
            "quickPanelShortcut".to_string(),
            serde_json::json!("ctrl+alt+shift+k"),
        ));
        let saved_value = saved
            .as_ref()
            .ok()
            .and_then(|payload| payload.get("quickPanelShortcut"))
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let stored = crate::gateway::resolve_data_dir(&app)
            .map(|dir| crate::settings::read(&dir).quick_panel_shortcut)
            .unwrap_or_default();
        let rejected = tauri::async_runtime::block_on(super::commands::shell_set_settings(
            app.clone(),
            "quickPanelShortcut".to_string(),
            serde_json::json!("Ctrl++K"),
        ));
        let rejected_code = rejected
            .as_ref()
            .err()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
            .and_then(|value| value.get("code").and_then(|c| c.as_str()).map(str::to_string))
            .unwrap_or_default();
        let after_reject = crate::gateway::resolve_data_dir(&app)
            .map(|dir| crate::settings::read(&dir).quick_panel_shortcut)
            .unwrap_or_default();
        checks.push((
            "settings-save-registers-and-persists",
            saved_value == "Ctrl+Alt+Shift+K"
                && stored == "Ctrl+Alt+Shift+K"
                && system_has("Ctrl+Alt+Shift+K")
                && rejected_code == "shortcut_invalid"
                && after_reject == "Ctrl+Alt+Shift+K",
            format!(
                "payload={saved_value:?} stored={stored:?} system_has={} rejected={rejected_code:?} after_reject={after_reject:?}",
                system_has("Ctrl+Alt+Shift+K")
            ),
        ));

        // Leave the shell unbound: a selftest must not leave a machine-wide
        // combination claimed after the run.
        let _ = manager.apply("");
        super::quick_panel::SELFTEST_IGNORE_FOCUS_LOSS
            .store(false, std::sync::atomic::Ordering::SeqCst);

        for (name, ok, detail) in &checks {
            if *ok {
                log::info!("[selftest][shortcut] PASS {name} {detail}");
            } else {
                log::error!("[selftest][shortcut] FAIL {name} {detail}");
            }
        }
        let passed = checks.iter().filter(|(_, ok, _)| *ok).count();
        let failed = checks.len() - passed;
        log::info!("[selftest][shortcut] DONE passed={passed} failed={failed}");
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    /// A backend that records calls and can be told to refuse one specific
    /// combination, standing in for "another application owns it".
    ///
    /// The refusal is per combination on purpose: a conflict means that one
    /// combination is taken, not that the system refuses everything. A fake
    /// that refuses all registrations would make the rollback untestable.
    #[derive(Default)]
    struct FakeRegistrar {
        registered: Mutex<Vec<String>>,
        register_calls: AtomicUsize,
        unregister_calls: AtomicUsize,
        /// Canonical spellings the backend refuses as already taken
        conflicts: Mutex<Vec<String>>,
        unavailable: AtomicBool,
    }

    impl FakeRegistrar {
        fn registered(&self) -> Vec<String> {
            self.registered.lock().unwrap().clone()
        }

        fn refuse(&self, canonical: &str) {
            self.conflicts.lock().unwrap().push(canonical.to_string());
        }
    }

    impl Registrar for FakeRegistrar {
        fn register(&self, accelerator: &Accelerator) -> Result<(), ShortcutError> {
            self.register_calls.fetch_add(1, Ordering::SeqCst);
            let canonical = accelerator.canonical();
            if self.conflicts.lock().unwrap().iter().any(|c| c == &canonical) {
                return Err(ShortcutError::Conflict);
            }
            if self.unavailable.load(Ordering::SeqCst) {
                return Err(ShortcutError::Unavailable);
            }
            self.registered
                .lock()
                .unwrap()
                .push(accelerator.canonical());
            Ok(())
        }

        fn unregister(&self, accelerator: &Accelerator) -> Result<(), ShortcutError> {
            self.unregister_calls.fetch_add(1, Ordering::SeqCst);
            self.registered
                .lock()
                .unwrap()
                .retain(|s| s != &accelerator.canonical());
            Ok(())
        }
    }

    #[test]
    fn binding_registers_the_canonical_form() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        assert_eq!(rebind(&mut state, &fake, "ctrl+shift+o").unwrap(), "Ctrl+Shift+O");
        assert_eq!(fake.registered(), vec!["Ctrl+Shift+O".to_string()]);
        assert_eq!(state.canonical(), "Ctrl+Shift+O");
    }

    #[test]
    fn changing_the_binding_releases_the_old_combination_first() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        rebind(&mut state, &fake, "Ctrl+Shift+O").unwrap();
        rebind(&mut state, &fake, "Ctrl+Alt+K").unwrap();
        // The old combination is no longer registered, so it cannot fire.
        assert_eq!(fake.registered(), vec!["Ctrl+Alt+K".to_string()]);
    }

    #[test]
    fn a_conflict_keeps_the_previous_binding_and_reports_the_code() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        rebind(&mut state, &fake, "Ctrl+Shift+O").unwrap();
        // Another application now owns the combination the user picked.
        fake.refuse("Ctrl+Alt+K");
        let failure = rebind(&mut state, &fake, "Ctrl+Alt+K").unwrap_err();
        assert_eq!(failure.code, "shortcut_conflict");
        // The previous binding is restored and in force again.
        assert_eq!(state.canonical(), "Ctrl+Shift+O");
        assert_eq!(fake.registered(), vec!["Ctrl+Shift+O".to_string()]);
    }

    #[test]
    fn invalid_input_never_touches_the_system_registration() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        rebind(&mut state, &fake, "Ctrl+Shift+O").unwrap();
        let calls = fake.register_calls.load(Ordering::SeqCst);
        let failure = rebind(&mut state, &fake, "O").unwrap_err();
        assert_eq!(failure.code, "shortcut_invalid");
        assert_eq!(fake.register_calls.load(Ordering::SeqCst), calls, "no system call for invalid input");
        assert_eq!(state.canonical(), "Ctrl+Shift+O", "the previous binding survives");
    }

    #[test]
    fn unbinding_releases_the_combination() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        rebind(&mut state, &fake, "Ctrl+Shift+O").unwrap();
        assert_eq!(rebind(&mut state, &fake, "").unwrap(), "");
        assert!(fake.registered().is_empty());
        assert_eq!(state.canonical(), "");
    }

    #[test]
    fn unbinding_when_nothing_is_bound_is_a_no_op() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        assert_eq!(rebind(&mut state, &fake, "").unwrap(), "");
        assert_eq!(fake.unregister_calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn re_applying_the_same_binding_does_not_reregister() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        rebind(&mut state, &fake, "Ctrl+Shift+O").unwrap();
        let calls = fake.register_calls.load(Ordering::SeqCst);
        rebind(&mut state, &fake, "ctrl + shift + o").unwrap();
        assert_eq!(fake.register_calls.load(Ordering::SeqCst), calls);
    }

    #[test]
    fn a_system_refusal_is_reported_as_unavailable() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        fake.unavailable.store(true, Ordering::SeqCst);
        let failure = rebind(&mut state, &fake, "Ctrl+Shift+O").unwrap_err();
        assert_eq!(failure.code, "shortcut_unavailable");
        assert_eq!(state.canonical(), "");
    }

    #[test]
    fn unsupported_keys_report_their_own_code() {
        let fake = FakeRegistrar::default();
        let mut state = BindingState::default();
        let failure = rebind(&mut state, &fake, "Ctrl+Shift+Foo").unwrap_err();
        assert_eq!(failure.code, "shortcut_unsupported");
    }

    #[test]
    fn the_failure_serialises_with_its_code() {
        let failure = ShortcutFailure::new(ShortcutError::Conflict, "already taken");
        let value: serde_json::Value = serde_json::from_str(&failure.to_json()).unwrap();
        assert_eq!(value["code"], serde_json::json!("shortcut_conflict"));
        assert_eq!(value["message"], serde_json::json!("already taken"));
    }
}
