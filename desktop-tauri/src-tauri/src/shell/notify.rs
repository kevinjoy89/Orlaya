//! System notifications for quick panel anomaly alerts.
//!
//! ## Why the shell and not the page
//!
//! The OS notification surface is outside the app: it is drawn on the lock
//! screen and in the notification centre, and it is the one place the panel's
//! sanitization guarantee cannot be checked by the panel itself. The page
//! therefore only says *which kind escalated to which level*; every string that
//! reaches the OS is built here from a fixed table. A compromised page can at
//! most ask for a wrong kind, never smuggle an account name, a response body, a
//! credential or a raw error into a notification.
//!
//! ## Deduplication
//!
//! The panel already folds observations through its own escalation state, but
//! this module keeps an independent one because it is the last gate before the
//! OS: "same level repeats must not notify" has to hold even if the page calls
//! the command again for the same observation. Both implementations derive from
//! the same severity ladders, so they cannot disagree about what an escalation
//! is - only about how many times the page happened to ask.

use std::sync::Mutex;

use tauri::Manager;

use serde::{Deserialize, Serialize};

use super::i18n::Locale;

/// Anomaly kinds the panel reports, in display order.
pub const ALERT_KINDS: [&str; 5] = ["gateway", "auth", "refresh", "routing", "quota"];

/// Severity ladders, ascending. A kind or level outside these tables is never
/// notified, so an unknown value cannot invent an alarm.
fn ladder(kind: &str) -> Option<&'static [&'static str]> {
    match kind {
        "gateway" => Some(&["ok", "offline"]),
        "auth" => Some(&["ok", "expired"]),
        "refresh" => Some(&["ok", "failed"]),
        "routing" => Some(&["healthy", "degraded", "failing"]),
        "quota" => Some(&["normal", "attention", "auth", "tight", "depleted"]),
        _ => None,
    }
}

/// Whether `kind` is one of the tracked anomaly kinds.
///
/// @param kind Candidate anomaly kind
/// @return True when the kind has a severity ladder
pub fn is_alert_kind(kind: &str) -> bool {
    ALERT_KINDS.contains(&kind)
}

/// Position of `level` inside its kind's ladder.
///
/// `None` means the pair is not a real anomaly: the kind is unknown, the level
/// belongs to another kind, or the level is the baseline (which is never
/// notified because it is not an anomaly at all).
pub fn escalation_rank(kind: &str, level: &str) -> Option<usize> {
    if !is_alert_kind(kind) {
        return None;
    }
    let ladder = ladder(kind)?;
    let index = ladder.iter().position(|candidate| *candidate == level)?;
    if index == 0 {
        return None;
    }
    Some(index)
}

/// Localized copy for one anomalous pair, or `None` when the pair is not
/// anomalous. The returned strings are fixed table entries: no argument is
/// interpolated, so no runtime value can reach the notification surface.
pub fn alert_copy(locale: Locale, kind: &str, level: &str) -> Option<(String, String)> {
    escalation_rank(kind, level)?;
    let body = match (kind, level) {
        ("gateway", "offline") => match locale {
            Locale::En => "The gateway is unreachable. Open Orlaya to check it.",
            Locale::ZhCn => "网关无法访问。打开 Orlaya 检查状态。",
            Locale::ZhTw => "閘道無法存取。開啟 Orlaya 檢查狀態。",
        },
        ("auth", "expired") => match locale {
            Locale::En => "Your session expired. Open Orlaya to sign in again.",
            Locale::ZhCn => "登录已过期。打开 Orlaya 重新登录。",
            Locale::ZhTw => "登入已過期。開啟 Orlaya 重新登入。",
        },
        ("refresh", "failed") => match locale {
            Locale::En => "Refreshing the quick panel failed. Open Orlaya to retry.",
            Locale::ZhCn => "快捷面板刷新失败。打开 Orlaya 重试。",
            Locale::ZhTw => "快捷面板重新整理失敗。開啟 Orlaya 重試。",
        },
        ("routing", "degraded") => match locale {
            Locale::En => "Some recent requests failed. Open Orlaya to review the routing.",
            Locale::ZhCn => "最近有请求失败。打开 Orlaya 查看路由。",
            Locale::ZhTw => "最近有請求失敗。開啟 Orlaya 查看路由。",
        },
        ("routing", "failing") => match locale {
            Locale::En => "Most recent requests failed. Open Orlaya to review the routing.",
            Locale::ZhCn => "最近多数请求失败。打开 Orlaya 查看路由。",
            Locale::ZhTw => "最近多數請求失敗。開啟 Orlaya 查看路由。",
        },
        ("quota", "attention") => match locale {
            Locale::En => "A watched quota is running low. Open Orlaya to review it.",
            Locale::ZhCn => "关注项目的额度偏低。打开 Orlaya 查看。",
            Locale::ZhTw => "關注項目的額度偏低。開啟 Orlaya 查看。",
        },
        ("quota", "auth") => match locale {
            Locale::En => "A watched account needs authorization. Open Orlaya to reconnect it.",
            Locale::ZhCn => "关注账户需要授权。打开 Orlaya 重新连接。",
            Locale::ZhTw => "關注帳戶需要授權。開啟 Orlaya 重新連線。",
        },
        ("quota", "tight") => match locale {
            Locale::En => "A watched quota is nearly used up. Open Orlaya to review it.",
            Locale::ZhCn => "关注项目的额度即将耗尽。打开 Orlaya 查看。",
            Locale::ZhTw => "關注項目的額度即將耗盡。開啟 Orlaya 查看。",
        },
        ("quota", "depleted") => match locale {
            Locale::En => "A watched quota is used up. Open Orlaya to review it.",
            Locale::ZhCn => "关注项目的额度已耗尽。打开 Orlaya 查看。",
            Locale::ZhTw => "關注項目的額度已耗盡。開啟 Orlaya 查看。",
        },
        _ => return None,
    };
    Some((title(locale), body.to_string()))
}

fn title(locale: Locale) -> String {
    // The product name is a proper noun and stays identical in every locale
    let _ = locale;
    "Orlaya".to_string()
}

/// Permission state as reported by the notification backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NotifyPermission {
    /// The OS will deliver notifications
    Granted,
    /// The user refused, or a system policy blocks delivery
    Denied,
    /// The backend could not answer
    Unknown,
}

/// Result of one delivery attempt.
///
/// `Denied` and `Failed` deliberately carry no message: the caller shows fixed
/// localized copy, and the raw backend error only goes to the shell log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NotifyOutcome {
    /// Handed to the OS
    Sent,
    /// Suppressed because the panel preference is off
    Disabled,
    /// Suppressed because this level was already notified
    Duplicate,
    /// Suppressed because the pair is not an anomaly
    NotAnAlert,
    /// Refused by the permission backend
    Denied,
    /// The backend accepted the call but delivery failed
    Failed,
}

/// Platform notification backend.
///
/// Injectable so the selftest and the unit tests can drive the permission and
/// failure paths without depending on the developer's notification settings.
pub trait NotifyTransport: Send + Sync {
    /// Current permission without prompting.
    fn permission(&self) -> NotifyPermission;
    /// Ask the OS for permission, prompting when the platform requires it.
    fn request_permission(&self) -> NotifyPermission;
    /// Deliver one notification.
    fn show(&self, title: &str, body: &str) -> Result<(), String>;
}

/// Highest notified rank per kind in the current anomaly cycle.
#[derive(Default)]
struct DedupState {
    notified: Vec<(String, usize)>,
}

impl DedupState {
    fn rank(&self, kind: &str) -> usize {
        self.notified
            .iter()
            .find(|(name, _)| name == kind)
            .map(|(_, rank)| *rank)
            .unwrap_or(0)
    }

    /// Record a delivery and drop the kinds that are back at their baseline.
    fn record(&mut self, kind: &str, rank: usize, levels: &[(String, Option<usize>)]) {
        self.retain_cycles(levels);
        self.notified.retain(|(known, _)| known != kind);
        self.notified.push((kind.to_string(), rank));
    }

    /// Drop the kinds the observation reports at their baseline.
    ///
    /// This runs on every observation, including one that carries no anomaly at
    /// all, so a recovery is what re-arms a kind for a later cycle.
    fn retain_cycles(&mut self, levels: &[(String, Option<usize>)]) {
        for (name, current) in levels {
            if current.is_none() {
                self.notified.retain(|(known, _)| known != name);
            }
        }
    }
}

/// Owns the transport, the dedup memory and the preference read.
pub struct NotificationSink {
    transport: Box<dyn NotifyTransport>,
    dedup: Mutex<DedupState>,
}

impl NotificationSink {
    /// Build a sink over an explicit transport.
    pub fn new(transport: Box<dyn NotifyTransport>) -> Self {
        Self {
            transport,
            dedup: Mutex::new(DedupState::default()),
        }
    }

    /// Permission state without prompting.
    pub fn permission(&self) -> NotifyPermission {
        self.transport.permission()
    }

    /// Ask for permission, prompting when the platform requires it.
    pub fn request_permission(&self) -> NotifyPermission {
        self.transport.request_permission()
    }

    /// Deliver one alert, applying the preference, the anomaly check and the
    /// escalation dedup.
    ///
    /// `levels` is the caller's full observation - every kind with its rank -
    /// so the memory can drop the kinds that recovered. A recovered kind is
    /// re-armed without notifying about the recovery itself.
    pub fn notify(
        &self,
        enabled: bool,
        locale: Locale,
        kind: &str,
        level: &str,
        levels: &[(String, Option<usize>)],
    ) -> NotifyOutcome {
        if !enabled {
            return NotifyOutcome::Disabled;
        }
        // The cycle bookkeeping runs before the anomaly check: an observation
        // that reports a kind at its baseline is exactly the recovery that must
        // re-arm it, and that observation is not an alert of its own
        let mut dedup = self.dedup.lock().unwrap_or_else(|error| error.into_inner());
        dedup.retain_cycles(levels);
        let Some(rank) = escalation_rank(kind, level) else {
            return NotifyOutcome::NotAnAlert;
        };
        let Some((title, body)) = alert_copy(locale, kind, level) else {
            return NotifyOutcome::NotAnAlert;
        };
        if rank <= dedup.rank(kind) {
            return NotifyOutcome::Duplicate;
        }
        match self.transport.permission() {
            NotifyPermission::Granted => {}
            NotifyPermission::Denied => return NotifyOutcome::Denied,
            NotifyPermission::Unknown => return NotifyOutcome::Failed,
        }
        match self.transport.show(&title, &body) {
            Ok(()) => {
                dedup.record(kind, rank, levels);
                NotifyOutcome::Sent
            }
            Err(error) => {
                // The raw backend error stays in the shell log; the caller only
                // ever sees the fixed outcome
                log::warn!("[notify] delivery failed: {error}");
                NotifyOutcome::Failed
            }
        }
    }
}

/// Transport backed by the Tauri notification plugin.
///
/// Delivery goes through the plugin because it owns the per-platform API
/// (UNUserNotificationCenter on macOS, WinRT toast on Windows, notify-rust on
/// Linux). The permission question is answered here rather than by the plugin:
/// its desktop `permission_state` returns `Granted` unconditionally, so it
/// cannot distinguish "the user turned Orlaya notifications off" from a healthy
/// install. On macOS the real authorization status is read from
/// UNUserNotificationCenter; elsewhere the plugin's answer is taken as is.
pub struct TauriNotifyTransport {
    app: tauri::AppHandle<tauri::Wry>,
}

impl TauriNotifyTransport {
    /// Build a transport for one app handle.
    ///
    /// @param app Running app handle used for delivery and for the bundle identity
    /// @return The transport the sink owns
    pub fn new(app: tauri::AppHandle<tauri::Wry>) -> Self {
        Self { app }
    }
}

impl NotifyTransport for TauriNotifyTransport {
    fn permission(&self) -> NotifyPermission {
        platform_permission(false)
    }

    fn request_permission(&self) -> NotifyPermission {
        platform_permission(true)
    }

    fn show(&self, title: &str, body: &str) -> Result<(), String> {
        use tauri_plugin_notification::NotificationExt;
        self.app
            .notification()
            .builder()
            .title(title)
            .body(body)
            .show()
            .map_err(|error| error.to_string())
    }
}

/// Whether the current process runs from a real macOS app bundle.
///
/// UserNotifications requires a bundle: `UNUserNotificationCenter`'s shared
/// instance calls `bundleProxyForCurrentProcess`, and when the process is a
/// bare executable (a debug binary started straight from a scratch directory)
/// that lookup returns nil and the framework raises
/// `NSInternalInconsistencyException`, aborting the whole process. A bundled
/// install and a bare binary must therefore be told apart *before* the
/// framework is touched, which is why this check is a pure function.
///
/// Two independent signals are accepted because either alone is sufficient:
/// a resolved bundle identifier, or an executable path inside
/// `*.app/Contents/MacOS`. A directory that merely ends in `.app` does not
/// count - the executable has to be inside it.
///
/// @param bundle_id `NSBundle.mainBundle.bundleIdentifier`, if any
/// @param executable Path of the running executable, if resolvable
/// @return True when the process looks like a bundled app
#[cfg(target_os = "macos")]
pub fn has_app_bundle(bundle_id: Option<&str>, executable: Option<&std::path::Path>) -> bool {
    if bundle_id.is_some_and(|id| !id.trim().is_empty()) {
        return true;
    }
    let Some(path) = executable else {
        return false;
    };
    // Walk the components so a sibling directory such as /tmp/NotAn.app/Orlaya
    // cannot pass: the shape has to be <bundle>.app/Contents/MacOS/<exe>
    let components: Vec<&str> = path
        .components()
        .filter_map(|part| part.as_os_str().to_str())
        .collect();
    let Some(app_index) = components.iter().position(|part| part.ends_with(".app")) else {
        return false;
    };
    let tail = &components[app_index + 1..];
    tail.len() >= 3 && tail[0] == "Contents" && tail[1] == "MacOS"
}

/// Resolve the permission for a process that may or may not be bundled.
///
/// Split out from the platform call and taking it as a callback so the "no
/// bundle" branch is testable on any host - and, importantly, so a test never
/// reaches the real framework, which would abort the test binary itself (it is
/// also unbundled). When the process is not bundled the answer is Unknown and
/// the callback is not invoked at all.
///
/// @param bundled Whether `has_app_bundle` accepted the process
/// @param request_prompt True to prompt when the state is still undetermined
/// @param platform Callback that asks the real platform
/// @return The permission the caller should report
#[cfg(target_os = "macos")]
fn permission_for_bundle<P>(bundled: bool, request_prompt: bool, platform: P) -> NotifyPermission
where
    P: FnOnce(bool) -> NotifyPermission,
{
    if !bundled {
        // A bare binary cannot answer and must not ask: touching
        // UNUserNotificationCenter here aborts the process
        return NotifyPermission::Unknown;
    }
    platform(request_prompt)
}

/// Ask the platform whether it will deliver Orlaya notifications.
///
/// Only reached for a bundled process, see `permission_for_bundle`.
///
/// @param request_prompt True to prompt when the state is still undetermined
/// @return The resolved permission state
#[cfg(target_os = "macos")]
fn platform_permission(request_prompt: bool) -> NotifyPermission {
    let (bundle_id, executable) = current_bundle_identity();
    permission_for_bundle(
        has_app_bundle(bundle_id.as_deref(), executable.as_deref()),
        request_prompt,
        platform_permission_bundled,
    )
}

/// Read the two signals `has_app_bundle` needs from the running process.
///
/// NSBundle is safe to query without a bundle (it simply reports nothing),
/// which is what makes this the only framework call allowed before the check.
///
/// @return The bundle identifier and the executable path, each if resolvable
#[cfg(target_os = "macos")]
fn current_bundle_identity() -> (Option<String>, Option<std::path::PathBuf>) {
    use objc2_foundation::NSBundle;

    let bundle = NSBundle::mainBundle();
    let bundle_id = bundle.bundleIdentifier().map(|id| id.to_string());
    let executable = std::env::current_exe().ok();
    (bundle_id, executable)
}

/// Ask the platform whether it will deliver Orlaya notifications.
///
/// @param request_prompt True to prompt when the state is still undetermined
/// @return The resolved permission state
#[cfg(target_os = "macos")]
fn platform_permission_bundled(request_prompt: bool) -> NotifyPermission {
    use block2::RcBlock;
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNUserNotificationCenter,
    };
    use std::sync::mpsc;

    let center = UNUserNotificationCenter::currentNotificationCenter();

    if request_prompt {
        // The prompt is asynchronous: block this worker thread until the user
        // answers so the caller can report the real outcome instead of guessing
        let (tx, rx) = mpsc::channel();
        // The completion handler receives the Objective-C BOOL wrapper, not a
        // Rust bool: the C ABI passes it as a signed char, and the bindings
        // model that explicitly
        let handler: RcBlock<dyn Fn(objc2::runtime::Bool, *mut objc2_foundation::NSError)> =
            RcBlock::new(
                move |granted: objc2::runtime::Bool, _error: *mut objc2_foundation::NSError| {
                    let _ = tx.send(granted.as_bool());
                },
            );
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &handler,
        );
        return match rx.recv_timeout(std::time::Duration::from_secs(120)) {
            Ok(true) => NotifyPermission::Granted,
            Ok(false) => NotifyPermission::Denied,
            Err(_) => NotifyPermission::Unknown,
        };
    }

    let (tx, rx) = mpsc::channel();
    let handler: RcBlock<dyn Fn(std::ptr::NonNull<objc2_user_notifications::UNNotificationSettings>)> =
        RcBlock::new(
            move |settings: std::ptr::NonNull<objc2_user_notifications::UNNotificationSettings>| {
                let status = unsafe { settings.as_ref().authorizationStatus() };
                let _ = tx.send(status);
            },
        );
    center.getNotificationSettingsWithCompletionHandler(&handler);
    match rx.recv_timeout(std::time::Duration::from_secs(10)) {
        Ok(status) if status == UNAuthorizationStatus::Authorized => NotifyPermission::Granted,
        Ok(status) if status == UNAuthorizationStatus::Provisional => NotifyPermission::Granted,
        Ok(status) if status == UNAuthorizationStatus::Ephemeral => NotifyPermission::Granted,
        Ok(status) if status == UNAuthorizationStatus::Denied => NotifyPermission::Denied,
        // NotDetermined: the user has not been asked yet, so nothing is refused
        // and the first enabled notification may still prompt
        Ok(_) => NotifyPermission::Unknown,
        Err(_) => NotifyPermission::Unknown,
    }
}

/// Windows and Linux expose no per-app notification status this shell can read,
/// so the platform answer is "not refused" and delivery reports the real result.
///
/// @param request_prompt True to prompt when the platform supports prompting
/// @return Always Granted on these platforms
#[cfg(not(target_os = "macos"))]
fn platform_permission(_request_prompt: bool) -> NotifyPermission {
    NotifyPermission::Granted
}

/// Notification preference as the restricted panel may read it.
///
/// The panel cannot read the full shell settings (its ACL grants only the
/// narrow panel commands), so this carries the switch, the prompt record and
/// the live permission state in one answer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyPreference {
    /// Whether the user turned anomaly notifications on
    pub enabled: bool,
    /// Whether the OS permission prompt has already been shown
    pub permission_asked: bool,
    /// Live permission state, so the settings hint reflects System Settings
    pub permission: NotifyPermission,
}

/// Shape the notification preference for the panel.
///
/// @param settings Persisted shell settings
/// @param permission Live permission state read from the platform
/// @return The preference payload
pub fn preference_payload(
    settings: &crate::settings::ShellSettings,
    permission: NotifyPermission,
) -> NotifyPreference {
    NotifyPreference {
        enabled: settings.quick_panel_notifications,
        permission_asked: settings.quick_panel_notify_permission_asked,
        permission,
    }
}

/// Payload the quick panel sends for one anomaly observation.
///
/// The page reports the anomaly kind, its level and the level of every tracked
/// kind it observed. Everything the OS sees is derived from those identifiers,
/// never from page-provided text.
#[derive(Debug, Clone, Deserialize)]
pub struct NotifyAlertRequest {
    /// Anomaly kind: gateway / auth / refresh / routing / quota
    pub kind: String,
    /// Level reached for that kind, e.g. "offline" or "depleted"
    pub level: String,
    /// Every tracked kind with its level, so a recovery can re-arm the memory
    #[serde(default)]
    pub levels: Vec<NotifyLevelPair>,
}

/// One kind/level pair in the observation payload.
#[derive(Debug, Clone, Deserialize)]
pub struct NotifyLevelPair {
    /// Anomaly kind
    pub kind: String,
    /// Level observed for that kind
    pub level: String,
}

/// Result of one `quick_panel_notify_alert` call.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyAlertResult {
    /// What happened; the panel only reacts to `denied` and `failed`
    pub outcome: NotifyOutcome,
    /// Current permission state so the settings hint stays honest
    pub permission: NotifyPermission,
}

/// Fold the request into the (kind, rank) pairs the sink expects.
///
/// @param request Observation sent by the panel
/// @return Every observed kind with its escalation rank (None = baseline)
fn observed_levels(request: &NotifyAlertRequest) -> Vec<(String, Option<usize>)> {
    request
        .levels
        .iter()
        .map(|pair| (pair.kind.clone(), escalation_rank(&pair.kind, &pair.level)))
        .collect()
}

/// Handle one anomaly observation from the quick panel.
///
/// @param sink Notification sink owned by the shell
/// @param enabled Whether the user turned notifications on
/// @param locale Locale the notification copy is written in
/// @param request Observation sent by the panel
/// @return The outcome and the current permission state
pub fn handle_alert(
    sink: &NotificationSink,
    enabled: bool,
    locale: Locale,
    request: &NotifyAlertRequest,
) -> NotifyAlertResult {
    let levels = observed_levels(request);
    let outcome = sink.notify(enabled, locale, &request.kind, &request.level, &levels);
    NotifyAlertResult {
        outcome,
        permission: sink.permission(),
    }
}

/// Managed notification sink shared by the IPC commands and the selftest.
pub struct NotificationState(pub NotificationSink);

impl NotificationState {
    /// Build the sink over the real platform transport.
    ///
    /// @param app Running app handle used for delivery
    /// @return The managed state
    pub fn new(app: &tauri::AppHandle<tauri::Wry>) -> Self {
        Self(NotificationSink::new(Box::new(TauriNotifyTransport::new(app.clone()))))
    }
}

/// Read the notification preference for the quick panel.
///
/// @param app Running app handle
/// @return The switch, the prompt record and the live permission state
#[tauri::command]
pub fn quick_panel_notify_preference(app: tauri::AppHandle) -> NotifyPreference {
    let settings = match crate::gateway::resolve_data_dir(&app) {
        Ok(data_dir) => crate::settings::read(&data_dir),
        Err(_) => crate::settings::ShellSettings::default(),
    };
    let permission = app
        .try_state::<NotificationState>()
        .map(|state| state.0.permission())
        .unwrap_or(NotifyPermission::Unknown);
    preference_payload(&settings, permission)
}

/// Ask the OS for notification permission and record that the prompt was shown.
///
/// The record is written only after the platform answered, so a crash during
/// the prompt leaves the flag unset and the next attempt prompts again instead
/// of silently doing nothing.
///
/// @param app Running app handle
/// @return The resulting preference payload
#[tauri::command]
pub fn quick_panel_notify_request_permission(app: tauri::AppHandle) -> NotifyPreference {
    let permission = app
        .try_state::<NotificationState>()
        .map(|state| state.0.request_permission())
        .unwrap_or(NotifyPermission::Unknown);
    let mut settings = crate::settings::ShellSettings::default();
    if let Ok(data_dir) = crate::gateway::resolve_data_dir(&app) {
        settings = crate::settings::write(
            &data_dir,
            serde_json::json!({"quickPanelNotifyPermissionAsked": true}),
        );
    }
    preference_payload(&settings, permission)
}

/// Report one anomaly observation from the quick panel.
///
/// @param app Running app handle
/// @param request Anomaly kind, level and the full observation
/// @return Delivery outcome and the current permission state
#[tauri::command]
pub fn quick_panel_notify_alert(
    app: tauri::AppHandle,
    request: NotifyAlertRequest,
) -> NotifyAlertResult {
    let enabled = match crate::gateway::resolve_data_dir(&app) {
        Ok(data_dir) => crate::settings::read(&data_dir).quick_panel_notifications,
        Err(_) => false,
    };
    let locale = super::locale(&app);
    match app.try_state::<NotificationState>() {
        Some(state) => handle_alert(&state.0, enabled, locale, &request),
        None => NotifyAlertResult {
            outcome: NotifyOutcome::Failed,
            permission: NotifyPermission::Unknown,
        },
    }
}

/// Records what the selftest would have delivered, so the scenario can assert
/// the real sink logic (preference, escalation, recovery) without posting to
/// the developer's notification centre.
#[cfg(debug_assertions)]
pub struct RecordingTransport {
    permission: Mutex<NotifyPermission>,
    shown: Mutex<Vec<(String, String)>>,
    prompts: Mutex<usize>,
}

#[cfg(debug_assertions)]
impl RecordingTransport {
    /// Build a recorder that grants the permission by default.
    ///
    /// @param permission Permission the recorder should report
    /// @return The recorder
    pub fn new(permission: NotifyPermission) -> Self {
        Self {
            permission: Mutex::new(permission),
            shown: Mutex::new(Vec::new()),
            prompts: Mutex::new(0),
        }
    }

    /// Deliveries recorded so far.
    pub fn shown(&self) -> Vec<(String, String)> {
        self.shown.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Number of permission prompts this recorder answered.
    pub fn prompts(&self) -> usize {
        *self.prompts.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(debug_assertions)]
impl NotifyTransport for RecordingTransport {
    fn permission(&self) -> NotifyPermission {
        *self.permission.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn request_permission(&self) -> NotifyPermission {
        let mut prompts = self.prompts.lock().unwrap_or_else(|e| e.into_inner());
        *prompts += 1;
        self.permission()
    }

    fn show(&self, title: &str, body: &str) -> Result<(), String> {
        self.shown
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((title.to_string(), body.to_string()));
        Ok(())
    }
}

/// Drive the real notification sink through every path the issue asks for.
///
/// The scenario uses a recording transport so it never posts to the developer's
/// notification centre, but it exercises the production sink, the production
/// escalation memory and the production copy table - a regression in any of
/// those fails here.
///
/// @param app Running app handle (unused beyond logging context)
#[cfg(debug_assertions)]
pub(super) fn run_selftest(app: &tauri::AppHandle<tauri::Wry>) {
    let _ = app;
    let mut passed = 0usize;
    let mut failed = 0usize;
    let mut check = |name: &str, ok: bool, detail: String| {
        if ok {
            passed += 1;
            log::info!("[selftest][notify] PASS {name} {detail}");
        } else {
            failed += 1;
            log::error!("[selftest][notify] FAIL {name} {detail}");
        }
    };

    let observation = |pairs: &[(&str, &str)]| -> Vec<(String, Option<usize>)> {
        ALERT_KINDS
            .iter()
            .map(|kind| {
                let level = pairs
                    .iter()
                    .find(|(name, _)| name == kind)
                    .map(|(_, level)| *level)
                    .unwrap_or_else(|| match *kind {
                        "routing" => "healthy",
                        "quota" => "normal",
                        _ => "ok",
                    });
                (kind.to_string(), escalation_rank(kind, level))
            })
            .collect()
    };

    // 1) Notifications are off by default: the sink must refuse to deliver even
    //    for a genuine escalation, which is what makes "no notification before
    //    the user asks" a property of the defaults
    let defaults = crate::settings::ShellSettings::default();
    check(
        "notifications-default-off",
        !defaults.quick_panel_notifications && !defaults.quick_panel_notify_permission_asked,
        format!(
            "enabled={} asked={}",
            defaults.quick_panel_notifications, defaults.quick_panel_notify_permission_asked
        ),
    );

    let recorder = std::sync::Arc::new(RecordingTransport::new(NotifyPermission::Granted));
    let sink = NotificationSink::new(Box::new(RecordingTransportProxy(recorder.clone())));
    check(
        "disabled-preference-suppresses-delivery",
        sink.notify(
            false,
            Locale::En,
            "gateway",
            "offline",
            &observation(&[("gateway", "offline")]),
        ) == NotifyOutcome::Disabled
            && recorder.shown().is_empty(),
        format!("shown={:?}", recorder.shown()),
    );

    // 2) A refused permission is reported as refused, not as a silent no-op
    let denied = std::sync::Arc::new(RecordingTransport::new(NotifyPermission::Denied));
    let denied_sink = NotificationSink::new(Box::new(RecordingTransportProxy(denied.clone())));
    check(
        "denied-permission-is-reported",
        denied_sink.notify(
            true,
            Locale::En,
            "auth",
            "expired",
            &observation(&[("auth", "expired")]),
        ) == NotifyOutcome::Denied
            && denied.shown().is_empty()
            && denied_sink.permission() == NotifyPermission::Denied,
        format!("shown={:?}", denied.shown()),
    );

    // 3) A repeated same-level observation does not deliver twice
    let levels = observation(&[("routing", "degraded")]);
    let first = sink.notify(true, Locale::En, "routing", "degraded", &levels);
    let repeat = sink.notify(true, Locale::En, "routing", "degraded", &levels);
    check(
        "same-level-repeat-is-suppressed",
        first == NotifyOutcome::Sent
            && repeat == NotifyOutcome::Duplicate
            && recorder.shown().len() == 1,
        format!("first={first:?} repeat={repeat:?} shown={}", recorder.shown().len()),
    );

    // 4) A further rise inside the same anomaly notifies once more
    let failing = observation(&[("routing", "failing")]);
    let escalated = sink.notify(true, Locale::En, "routing", "failing", &failing);
    check(
        "routing-failure-escalates",
        escalated == NotifyOutcome::Sent && recorder.shown().len() == 2,
        format!("outcome={escalated:?} shown={}", recorder.shown().len()),
    );

    // 5) A quota escalation follows the same ladder, and the copy never carries
    //    an account name, a body or a raw error
    let tight = observation(&[("quota", "tight")]);
    let depleted = observation(&[("quota", "depleted")]);
    let quota_tight = sink.notify(true, Locale::En, "quota", "tight", &tight);
    let quota_depleted = sink.notify(true, Locale::En, "quota", "depleted", &depleted);
    let bodies = recorder.shown();
    let leaked = bodies.iter().any(|(_, body)| {
        body.contains('@') || body.contains("http") || body.contains("secret") || body.contains('{')
    });
    check(
        "quota-escalation-is-sanitized",
        quota_tight == NotifyOutcome::Sent
            && quota_depleted == NotifyOutcome::Sent
            && !leaked
            && bodies.len() == 4,
        format!(
            "tight={quota_tight:?} depleted={quota_depleted:?} bodies={:?}",
            bodies.iter().map(|(_, body)| body.clone()).collect::<Vec<_>>()
        ),
    );

    // 6) Recovery is silent and re-arms the kind for a new cycle
    let recovered = observation(&[]);
    let recovery = sink.notify(true, Locale::En, "quota", "normal", &recovered);
    let rearmed = sink.notify(true, Locale::En, "quota", "tight", &tight);
    check(
        "recovery-rearms-without-notifying",
        recovery == NotifyOutcome::NotAnAlert
            && rearmed == NotifyOutcome::Sent
            && recorder.shown().len() == 5,
        format!(
            "recovery={recovery:?} rearmed={rearmed:?} shown={}",
            recorder.shown().len()
        ),
    );

    // 7) The copy table is localized: the same pair in zh-CN is not the English
    //    sentence, which catches a missing translation silently falling back
    let english = alert_copy(Locale::En, "gateway", "offline").map(|(_, body)| body);
    let chinese = alert_copy(Locale::ZhCn, "gateway", "offline").map(|(_, body)| body);
    check(
        "copy-is-localized",
        english.is_some() && chinese.is_some() && english != chinese,
        format!("en={english:?} zh={chinese:?}"),
    );

    log::info!("[selftest][notify] DONE passed={passed} failed={failed}");
}

/// Adapter so the selftest can share one recorder with the sink.
#[cfg(debug_assertions)]
struct RecordingTransportProxy(std::sync::Arc<RecordingTransport>);

#[cfg(debug_assertions)]
impl NotifyTransport for RecordingTransportProxy {
    fn permission(&self) -> NotifyPermission {
        self.0.permission()
    }

    fn request_permission(&self) -> NotifyPermission {
        self.0.request_permission()
    }

    fn show(&self, title: &str, body: &str) -> Result<(), String> {
        self.0.show(title, body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    struct FakeTransport {
        permission: NotifyPermission,
        requested: Mutex<bool>,
        shown: Mutex<Vec<(String, String)>>,
        fail: bool,
    }

    impl FakeTransport {
        fn granting() -> Self {
            Self {
                permission: NotifyPermission::Granted,
                requested: Mutex::new(false),
                shown: Mutex::new(Vec::new()),
                fail: false,
            }
        }

        fn denying() -> Self {
            Self {
                permission: NotifyPermission::Denied,
                ..Self::granting()
            }
        }

        fn failing() -> Self {
            Self {
                fail: true,
                ..Self::granting()
            }
        }

        fn shown(&self) -> Vec<(String, String)> {
            self.shown.lock().unwrap().clone()
        }
    }

    impl NotifyTransport for FakeTransport {
        fn permission(&self) -> NotifyPermission {
            self.permission
        }

        fn request_permission(&self) -> NotifyPermission {
            *self.requested.lock().unwrap() = true;
            self.permission
        }

        fn show(&self, title: &str, body: &str) -> Result<(), String> {
            if self.fail {
                // A realistic backend error carries a path and a reason; none of
                // it may reach the caller
                return Err("NSUserNotificationCenter rejected /Users/wei/secret-key.txt".to_string());
            }
            self.shown
                .lock()
                .unwrap()
                .push((title.to_string(), body.to_string()));
            Ok(())
        }
    }

    fn all_levels(pairs: &[(&str, &str)]) -> Vec<(String, Option<usize>)> {
        ALERT_KINDS
            .iter()
            .map(|kind| {
                let level = pairs
                    .iter()
                    .find(|(name, _)| name == kind)
                    .map(|(_, level)| *level)
                    .unwrap_or_else(|| match *kind {
                        "routing" => "healthy",
                        "quota" => "normal",
                        _ => "ok",
                    });
                (kind.to_string(), escalation_rank(kind, level))
            })
            .collect()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_bundled_process_is_detected_from_its_bundle_metadata() {
        // A real app bundle: the identifier resolves and the executable lives
        // under Contents/MacOS
        assert!(has_app_bundle(
            Some("com.orlaya.desktop"),
            Some(Path::new("/Applications/Orlaya.app/Contents/MacOS/Orlaya")),
        ));
        // Either signal alone is enough: an unpackaged build can still carry an
        // identifier, and a bundle whose identifier is missing is still a bundle
        assert!(has_app_bundle(Some("com.orlaya.desktop"), None));
        assert!(has_app_bundle(
            None,
            Some(Path::new("/Applications/Orlaya.app/Contents/MacOS/Orlaya")),
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_bare_debug_binary_is_not_a_bundle() {
        // The verify-shell case: a plain executable in a scratch directory. This
        // is the shape that makes UNUserNotificationCenter abort the process.
        assert!(!has_app_bundle(
            None,
            Some(Path::new("/Users/wei/.cache/orlaya/t13-verify/Orlaya")),
        ));
        assert!(!has_app_bundle(None, None));
        // A directory that merely ends in .app is not enough: the executable has
        // to be inside it, otherwise a sibling folder would pass the check
        assert!(!has_app_bundle(
            None,
            Some(Path::new("/tmp/NotAn.app/Orlaya")),
        ));
        // An empty identifier is not an identifier
        assert!(!has_app_bundle(Some(""), Some(Path::new("/tmp/Orlaya"))));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_unbundled_process_reports_an_unknown_permission_instead_of_crashing() {
        // The regression this guards: reading the permission from a bare binary
        // called into UserNotifications and aborted the whole process. With no
        // bundle the answer must be Unknown and the platform must not be asked.
        let mut asked = 0usize;
        for prompt in [false, true] {
            let answer = permission_for_bundle(false, prompt, |_| {
                asked += 1;
                NotifyPermission::Granted
            });
            assert_eq!(answer, NotifyPermission::Unknown);
        }
        assert_eq!(asked, 0, "the platform must not be consulted without a bundle");

        // A bundled process still consults the platform, and its answer wins
        let answer = permission_for_bundle(true, true, |_| NotifyPermission::Granted);
        assert_eq!(answer, NotifyPermission::Granted);
        let denied = permission_for_bundle(true, false, |_| NotifyPermission::Denied);
        assert_eq!(denied, NotifyPermission::Denied);
    }

    #[test]
    fn alert_copy_covers_every_anomalous_pair_in_three_locales() {
        for kind in ALERT_KINDS {
            let ladder = ladder(kind).unwrap();
            for level in &ladder[1..] {
                for locale in [Locale::En, Locale::ZhCn, Locale::ZhTw] {
                    let (title, body) = alert_copy(locale, kind, level)
                        .unwrap_or_else(|| panic!("missing copy for {kind}:{level}"));
                    assert_eq!(title, "Orlaya");
                    assert!(!body.is_empty());
                }
            }
        }
    }

    #[test]
    fn alert_copy_rejects_baselines_and_unknown_pairs() {
        for kind in ALERT_KINDS {
            let baseline = ladder(kind).unwrap()[0];
            assert!(alert_copy(Locale::En, kind, baseline).is_none(), "{kind}:{baseline}");
        }
        assert!(alert_copy(Locale::En, "bogus", "offline").is_none());
        // A level of another kind must not be accepted
        assert!(alert_copy(Locale::En, "gateway", "depleted").is_none());
        assert!(alert_copy(Locale::En, "quota", "offline").is_none());
    }

    #[test]
    fn alert_copy_never_contains_runtime_values() {
        for kind in ALERT_KINDS {
            let ladder = ladder(kind).unwrap();
            for level in &ladder[1..] {
                let (_, body) = alert_copy(Locale::En, kind, level).unwrap();
                assert!(!body.contains('{'), "{kind}:{level}");
                assert!(!body.contains('@'), "{kind}:{level}");
                assert!(!body.contains("http"), "{kind}:{level}");
            }
        }
    }

    #[test]
    fn sink_suppresses_everything_while_the_preference_is_off() {
        let sink = NotificationSink::new(Box::new(FakeTransport::granting()));
        assert_eq!(
            sink.notify(false, Locale::En, "gateway", "offline", &all_levels(&[])),
            NotifyOutcome::Disabled
        );
    }

    #[test]
    fn sink_sends_once_and_deduplicates_the_same_level() {
        let sink = NotificationSink::new(Box::new(FakeTransport::granting()));
        let levels = all_levels(&[("gateway", "offline")]);
        assert_eq!(
            sink.notify(true, Locale::En, "gateway", "offline", &levels),
            NotifyOutcome::Sent
        );
        assert_eq!(
            sink.notify(true, Locale::En, "gateway", "offline", &levels),
            NotifyOutcome::Duplicate
        );
    }

    #[test]
    fn sink_notifies_again_when_the_level_rises_and_rearms_after_recovery() {
        let sink = NotificationSink::new(Box::new(FakeTransport::granting()));
        let tight = all_levels(&[("quota", "tight")]);
        let depleted = all_levels(&[("quota", "depleted")]);
        let recovered = all_levels(&[]);
        assert_eq!(
            sink.notify(true, Locale::En, "quota", "tight", &tight),
            NotifyOutcome::Sent
        );
        assert_eq!(
            sink.notify(true, Locale::En, "quota", "depleted", &depleted),
            NotifyOutcome::Sent
        );
        // Recovery is silent but clears the memory
        assert_eq!(
            sink.notify(true, Locale::En, "quota", "normal", &recovered),
            NotifyOutcome::NotAnAlert
        );
        assert_eq!(
            sink.notify(true, Locale::En, "quota", "tight", &tight),
            NotifyOutcome::Sent
        );
    }

    #[test]
    fn sink_refuses_to_notify_when_permission_is_denied() {
        let sink = NotificationSink::new(Box::new(FakeTransport::denying()));
        assert_eq!(
            sink.notify(true, Locale::En, "auth", "expired", &all_levels(&[("auth", "expired")])),
            NotifyOutcome::Denied
        );
        assert_eq!(sink.permission(), NotifyPermission::Denied);
    }

    #[test]
    fn sink_reports_a_delivery_failure_without_leaking_the_backend_error() {
        let sink = NotificationSink::new(Box::new(FakeTransport::failing()));
        let outcome = sink.notify(
            true,
            Locale::En,
            "routing",
            "failing",
            &all_levels(&[("routing", "failing")]),
        );
        assert_eq!(outcome, NotifyOutcome::Failed);
        // A failed delivery must not consume the dedup slot: a later retry of
        // the same level should still be attempted
        assert_eq!(
            sink.notify(
                true,
                Locale::En,
                "routing",
                "failing",
                &all_levels(&[("routing", "failing")]),
            ),
            NotifyOutcome::Failed
        );
    }

    fn request(kind: &str, level: &str, pairs: &[(&str, &str)]) -> NotifyAlertRequest {
        NotifyAlertRequest {
            kind: kind.to_string(),
            level: level.to_string(),
            levels: pairs
                .iter()
                .map(|(kind, level)| NotifyLevelPair {
                    kind: kind.to_string(),
                    level: level.to_string(),
                })
                .collect(),
        }
    }

    #[test]
    fn handle_alert_folds_the_panel_payload_into_the_sink() {
        let sink = NotificationSink::new(Box::new(FakeTransport::granting()));
        let result = handle_alert(
            &sink,
            true,
            Locale::En,
            &request("quota", "tight", &[("quota", "tight"), ("routing", "healthy")]),
        );
        assert_eq!(result.outcome, NotifyOutcome::Sent);
        assert_eq!(result.permission, NotifyPermission::Granted);

        // Same observation again: the sink remembers it already notified
        let repeat = handle_alert(
            &sink,
            true,
            Locale::En,
            &request("quota", "tight", &[("quota", "tight"), ("routing", "healthy")]),
        );
        assert_eq!(repeat.outcome, NotifyOutcome::Duplicate);
    }

    #[test]
    fn handle_alert_rearms_after_the_payload_reports_a_recovery() {
        let sink = NotificationSink::new(Box::new(FakeTransport::granting()));
        let escalated = request("gateway", "offline", &[("gateway", "offline")]);
        assert_eq!(
            handle_alert(&sink, true, Locale::En, &escalated).outcome,
            NotifyOutcome::Sent
        );
        // The recovery observation carries the baseline and is not an alert
        let recovered = request("gateway", "ok", &[("gateway", "ok")]);
        assert_eq!(
            handle_alert(&sink, true, Locale::En, &recovered).outcome,
            NotifyOutcome::NotAnAlert
        );
        // The next cycle notifies again
        assert_eq!(
            handle_alert(&sink, true, Locale::En, &escalated).outcome,
            NotifyOutcome::Sent
        );
    }

    #[test]
    fn handle_alert_reports_the_permission_state_with_the_outcome() {
        let sink = NotificationSink::new(Box::new(FakeTransport::denying()));
        let result = handle_alert(
            &sink,
            true,
            Locale::En,
            &request("auth", "expired", &[("auth", "expired")]),
        );
        assert_eq!(result.outcome, NotifyOutcome::Denied);
        assert_eq!(result.permission, NotifyPermission::Denied);
    }

    #[test]
    fn handle_alert_ignores_an_unknown_kind_instead_of_forwarding_it() {
        let sink = NotificationSink::new(Box::new(FakeTransport::granting()));
        let result = handle_alert(
            &sink,
            true,
            Locale::En,
            &request("bogus", "offline", &[("bogus", "offline")]),
        );
        assert_eq!(result.outcome, NotifyOutcome::NotAnAlert);
    }

    #[test]
    fn preference_payload_reports_the_switch_and_the_prompt_record() {
        let settings = crate::settings::normalize(&serde_json::json!({
            "quickPanelNotifications": true,
            "quickPanelNotifyPermissionAsked": true,
        }));
        let payload = preference_payload(&settings, NotifyPermission::Granted);
        assert_eq!(payload.enabled, true);
        assert_eq!(payload.permission_asked, true);
        assert_eq!(payload.permission, NotifyPermission::Granted);

        let defaults = crate::settings::ShellSettings::default();
        let off = preference_payload(&defaults, NotifyPermission::Unknown);
        assert_eq!(off.enabled, false);
        assert_eq!(off.permission_asked, false);
        assert_eq!(off.permission, NotifyPermission::Unknown);
    }

    #[test]
    fn sink_requests_permission_only_when_asked() {
        let sink = NotificationSink::new(Box::new(FakeTransport::granting()));
        assert_eq!(sink.permission(), NotifyPermission::Granted);
        assert_eq!(sink.request_permission(), NotifyPermission::Granted);
    }
}
