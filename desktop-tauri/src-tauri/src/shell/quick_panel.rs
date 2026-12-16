//! Restricted quick panel window: lifecycle, navigation policy and the three
//! narrow commands its webview may invoke.
//!
//! The window is created on demand, hidden and reused. It shares the per-launch
//! gateway guard token and the actual gateway port with the main window, but
//! it has its own minimal ACL capability and its own navigation policy that
//! accepts only the controlled fallback page and the gateway's `/quick-panel`
//! page. Only the commands defined here are reachable from its webview.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use super::i18n;
use super::window::PanelOrigin;
use super::ShellState;

/// Label of the quick panel window; also the key used by its capability.
pub const QUICK_PANEL_WINDOW: &str = "quick-panel";

/// Gateway page served for the quick panel shell.
pub const QUICK_PANEL_PAGE: &str = "/quick-panel";

/// Evaluation that wakes the quick panel page after the window is revealed.
const SHOWN_EVAL: &str =
    "window.dispatchEvent(new Event('orlaya:quick-panel-shown'))";

/// Pure description of the window the builder creates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct QuickPanelWindowSpec {
    pub label: &'static str,
    pub width: f64,
    pub initial_height: f64,
    pub max_height: f64,
    pub resizable: bool,
    pub decorations: bool,
    pub skip_taskbar: bool,
    pub visible_on_create: bool,
}

/// The frozen foundation geometry for the quick panel.
pub fn window_spec() -> QuickPanelWindowSpec {
    QuickPanelWindowSpec {
        label: QUICK_PANEL_WINDOW,
        width: 420.0,
        initial_height: 620.0,
        max_height: 680.0,
        resizable: false,
        decorations: false,
        // No separate taskbar entry on Windows/Linux; the macOS Dock is app
        // level and this window never changes the activation policy.
        skip_taskbar: true,
        visible_on_create: false,
    }
}

/// Whether a top-level navigation stays on the two trusted pages: the bundled
/// fallback page and the quick panel page of the actual gateway origin.
pub fn navigation_allowed(url: &tauri::Url, origin: &PanelOrigin) -> bool {
    is_quick_panel_url(url, origin) || is_controlled_fallback(url)
}

/// The bundled starting page has to stay reachable while the gateway boots.
/// The asset protocol may report the entry as `/`, empty or `/index.html` on
/// different platforms; every other path on the fallback host is rejected.
pub fn is_controlled_fallback(url: &tauri::Url) -> bool {
    if !matches!(url.path(), "/" | "" | "/index.html") {
        return false;
    }
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

fn is_quick_panel_url(url: &tauri::Url, origin: &PanelOrigin) -> bool {
    origin.matches(url) && url.path() == QUICK_PANEL_PAGE
}

/// Navigation allow-list of the quick panel window. Unlike the main window it
/// never accepts arbitrary `tauri://` pages or any other origin/port.
pub(super) fn quick_panel_navigation_policy(
    origin: PanelOrigin,
) -> impl Fn(&tauri::Url) -> bool + Send + 'static {
    move |next: &tauri::Url| navigation_allowed(next, &origin)
}

fn deny_new_window(
) -> impl Fn(tauri::Url, tauri::webview::NewWindowFeatures) -> tauri::webview::NewWindowResponse<tauri::Wry>
       + Send
       + 'static {
    |_, _| tauri::webview::NewWindowResponse::Deny
}

/// Initialization script baked for the quick panel's locale and platform.
pub fn init_script(locale: i18n::Locale) -> String {
    include_str!("quick_panel_shim.js")
        .replace("__ORLAYA_PLATFORM__", std::env::consts::OS)
        .replace("__ORLAYA_APP_LOCALE__", locale.tag())
}

/// The page URL for the gateway the shell actually started.
pub fn quick_panel_page_url(origin: &PanelOrigin) -> String {
    format!("http://{}:{}{}", origin.host(), origin.port(), QUICK_PANEL_PAGE)
}

/// The existing quick panel window, if it has been created already.
pub(super) fn window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(QUICK_PANEL_WINDOW)
}

fn gateway_origin(app: &AppHandle) -> Option<PanelOrigin> {
    app.try_state::<crate::gateway::Gateway>()
        .map(|gw| PanelOrigin::loopback(gw.port))
}

fn guard_user_agent(app: &AppHandle) -> Option<String> {
    app.try_state::<crate::guard::PanelGuard>()
        .map(|guard| guard.user_agent())
}

/// Create the hidden quick panel window on first use.
pub(super) fn ensure_window(app: &AppHandle) -> tauri::Result<Option<tauri::WebviewWindow>> {
    if let Some(existing) = window(app) {
        return Ok(Some(existing));
    }
    let (Some(origin), Some(user_agent)) = (gateway_origin(app), guard_user_agent(app)) else {
        return Ok(None);
    };
    let spec = window_spec();
    let built = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App("index.html".into()))
        .title("Orlaya")
        .inner_size(spec.width, spec.initial_height)
        .max_inner_size(spec.width, spec.max_height)
        .resizable(spec.resizable)
        .decorations(spec.decorations)
        .skip_taskbar(spec.skip_taskbar)
        .visible(spec.visible_on_create)
        .user_agent(&user_agent)
        .initialization_script(init_script(super::locale(app)))
        .on_navigation(quick_panel_navigation_policy(origin.clone()))
        .on_new_window(deny_new_window())
        .build()?;

    // Mirror the main window: show the bundled fallback first, then navigate
    // to the quick panel page once the actual gateway is ready. The wait runs
    // off the UI thread and never targets a fixed port or an external origin.
    let navigate_window = built.clone();
    let page_url = tauri::Url::parse(&quick_panel_page_url(&origin))
        .expect("quick panel page url is built from a validated origin");
    std::thread::spawn(move || {
        if crate::gateway::wait_ready(origin.port(), &user_agent) {
            if let Err(e) = navigate_window.navigate(page_url) {
                log::warn!("快捷面板导航到网关失败：{e}");
            }
        } else {
            log::warn!("快捷面板：网关未就绪，保留受控兜底页");
        }
    });

    Ok(Some(built))
}

fn reveal(window: &tauri::WebviewWindow) {
    if let Err(e) = window.show() {
        log::error!("显示快捷面板失败：{e}");
    }
    let _ = window.set_focus();
    if let Err(e) = window.eval(SHOWN_EVAL) {
        log::warn!("通知快捷面板已显示失败：{e}");
    }
}

/// Toggle the quick panel: hide when visible, otherwise create or reveal it.
pub(super) fn toggle(app: &AppHandle) {
    if let Some(existing) = window(app) {
        if existing.is_visible().unwrap_or(false) {
            if let Err(e) = existing.hide() {
                log::warn!("隐藏快捷面板失败：{e}");
            }
        } else {
            reveal(&existing);
        }
        return;
    }
    match ensure_window(app) {
        Ok(Some(created)) => reveal(&created),
        Ok(None) => log::warn!("快捷面板：网关或守卫令牌尚未就绪，无法创建窗口"),
        Err(e) => log::error!("创建快捷面板窗口失败：{e}"),
    }
}

/// Hide the quick panel without touching the main window.
pub(super) fn hide(app: &AppHandle) {
    if let Some(window) = window(app) {
        if let Err(e) = window.hide() {
            log::warn!("隐藏快捷面板失败：{e}");
        }
    }
}

/// A double click on the tray always lands on the main window and must not
/// leave the floating panel behind.
pub(super) fn open_main_window(app: &AppHandle) {
    hide(app);
    super::window::show_window(app);
}

/// Debug selftest switch: background-launched test processes are not the
/// foreground app, so macOS sends focus loss right after show and would race
/// the scripted checks. The selftest invokes the focus-loss handler explicitly.
#[cfg(debug_assertions)]
static SELFTEST_IGNORE_FOCUS_LOSS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Focus or close loss of the floating window: collapse it. Pinning is not part
/// of the foundation yet, so losing focus always hides the panel.
pub(super) fn on_focus_lost(app: &AppHandle) {
    #[cfg(debug_assertions)]
    if SELFTEST_IGNORE_FOCUS_LOSS.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    hide(app);
}

/// Intercept the quick panel's close request: hide it and reuse it later.
pub(super) fn on_close_requested(app: &AppHandle, api: &tauri::CloseRequestApi) {
    let quitting = app
        .try_state::<ShellState>()
        .map(|state| state.is_quitting())
        .unwrap_or(false);
    if quitting {
        return;
    }
    api.prevent_close();
    hide(app);
}

/// Main window path (optionally with a query) for a quick panel navigation target.
pub fn main_window_path_for(target: &str) -> Option<&'static str> {
    match target {
        "dashboard" => Some("/dashboard"),
        "quota" => Some("/dashboard/quota-query"),
        "usage" => Some("/dashboard/usage"),
        "routing" => Some("/dashboard/usage?tab=details"),
        "login" => Some("/login"),
        _ => None,
    }
}

/// Hide the panel and bring the main window forward. Page targets navigate the
/// main window to the matching dashboard page; settings opens the existing
/// settings modal through its normal shell entry point.
pub(super) fn open_main(app: &AppHandle, target: &str) -> Result<(), String> {
    if target == "settings" {
        hide(app);
        super::commands::open_settings(app, None);
        return Ok(());
    }
    let path = main_window_path_for(target)
        .ok_or_else(|| format!("Unsupported quick panel target: {target}"))?;
    hide(app);
    super::window::show_window(app);
    let Some(main) = super::window::main_window(app) else {
        return Ok(());
    };
    let Some(port) = app.try_state::<crate::gateway::Gateway>().map(|gw| gw.port) else {
        return Ok(());
    };
    // Only navigate a main window that already runs the gateway origin; a
    // window still on the bundled fallback page is driven by its startup wait.
    let Ok(current) = main.url() else {
        return Ok(());
    };
    let on_gateway = current.host_str() == Some("127.0.0.1") || current.host_str() == Some("localhost");
    if on_gateway {
        // Compare the full parsed URL so query targets such as the request
        // details tab are not treated as a different path on every click.
        let wanted = tauri::Url::parse(&format!("http://127.0.0.1:{port}{path}"))
            .map_err(|e| format!("invalid main window url: {e}"))?;
        if current != wanted {
            if let Err(e) = main.navigate(wanted) {
                log::warn!("快捷面板转到主窗口页面失败：{e}");
            }
        }
    }
    Ok(())
}

/// Collapse the quick panel when its webview asks for it.
#[tauri::command]
pub fn quick_panel_hide(app: AppHandle) {
    hide(&app);
}

/// Shape the tray data source and period the quick panel follows by default
fn tray_defaults_value(settings: &crate::settings::ShellSettings) -> serde_json::Value {
    serde_json::json!({
        "source": settings.tray_usage_source,
        "period": settings.tray_usage_period,
    })
}

/// Return the tray data source and period without exposing the rest of the
/// shell settings; falls back to the setting defaults before a data dir exists
#[tauri::command]
pub fn quick_panel_tray_defaults(app: AppHandle) -> serde_json::Value {
    let settings = match crate::gateway::resolve_data_dir(&app) {
        Ok(data_dir) => crate::settings::read(&data_dir),
        Err(_) => crate::settings::ShellSettings::default(),
    };
    tray_defaults_value(&settings)
}

/// Hide the panel and focus the requested main window target.
#[tauri::command]
pub async fn quick_panel_open_main(app: AppHandle, target: String) -> Result<(), String> {
    open_main(&app, &target)
}

/// Run the toggle on the main thread for debug selftests. Window creation on
/// macOS belongs on the main thread; the real tray callback already runs there.
#[cfg(debug_assertions)]
pub(super) fn toggle_on_main(app: &AppHandle) {
    let app_for_main = app.clone();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    if app
        .run_on_main_thread(move || {
            toggle(&app_for_main);
            let _ = done_tx.send(());
        })
        .is_ok()
    {
        let _ = done_rx.recv_timeout(std::time::Duration::from_secs(5));
    }
}

/// Debug selftest driving the real quick panel window through the same Rust
/// entry points the tray, IPC commands and window events use. Frontend state is
/// observed through the status fragment the page publishes in its URL.
#[cfg(debug_assertions)]
pub(super) fn run_selftest(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        use std::time::{Duration, Instant};
        let mut checks: Vec<(&'static str, bool, String)> = Vec::new();
        let Some(main) = super::window::main_window(&app) else {
            log::error!("[selftest][quick-panel] FAIL main-window-missing");
            log::info!("[selftest][quick-panel] DONE passed=0 failed=1");
            return;
        };
        let Some(port) = app.try_state::<crate::gateway::Gateway>().map(|gw| gw.port) else {
            log::error!("[selftest][quick-panel] FAIL gateway-missing");
            log::info!("[selftest][quick-panel] DONE passed=0 failed=1");
            return;
        };
        SELFTEST_IGNORE_FOCUS_LOSS.store(true, std::sync::atomic::Ordering::SeqCst);
        let panel = || window(&app);
        let visible_now = || panel().map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false);
        let main_visible = || main.is_visible().unwrap_or(false);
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
        let wait_main_visible = |want: bool, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                if main_visible() == want {
                    return true;
                }
                if Instant::now() >= deadline {
                    return main_visible() == want;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        let panel_fragment = || {
            panel()
                .and_then(|w| w.url().ok())
                .and_then(|u| u.fragment().map(str::to_string))
                .unwrap_or_default()
        };
        let main_fragment = || {
            main.url()
                .ok()
                .and_then(|u| u.fragment().map(str::to_string))
                .unwrap_or_default()
        };
        let wait_panel_fragment = |needle: &str, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                if panel_fragment().contains(needle) {
                    return true;
                }
                if Instant::now() >= deadline {
                    return panel_fragment().contains(needle);
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let wait_main_fragment = |needle: &str, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                if main_fragment().contains(needle) {
                    return true;
                }
                if Instant::now() >= deadline {
                    return main_fragment().contains(needle);
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let wait_panel_path = |path: &str, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                let ok = panel()
                    .and_then(|w| w.url().ok())
                    .map(|u| {
                        u.host_str() == Some("127.0.0.1")
                            && u.port() == Some(port)
                            && u.path() == path
                    })
                    .unwrap_or(false);
                if ok || Instant::now() >= deadline {
                    return ok;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let wait_main_path = |path: &str, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                let ok = main
                    .url()
                    .ok()
                    .map(|u| u.host_str() == Some("127.0.0.1") && u.path() == path)
                    .unwrap_or(false);
                if ok || Instant::now() >= deadline {
                    return ok;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        };

        // 1) Created on demand, bound to the actual gateway port and its page.
        let absent_before = panel().is_none();
        toggle_on_main(&app);
        let shown = wait_visible(true, 2000);
        // wry unwraps the WKWebView URL while the first load / navigation is
        // still attaching and has no URL yet, so let the window settle on the
        // gateway page before the selftest starts reading its URL.
        std::thread::sleep(Duration::from_millis(2200));
        let on_page = wait_panel_path(QUICK_PANEL_PAGE, 10000);
        let windows = app.webview_windows();
        let panel_windows = windows.keys().filter(|k| k.starts_with(QUICK_PANEL_WINDOW)).count();
        let created_detail = format!(
            "absent_before={absent_before} visible={} on_page={on_page} panel_windows={panel_windows} url={:?} port={port}",
            visible_now(),
            panel().and_then(|w| w.url().ok()).map(|u| u.to_string())
        );
        checks.push((
            "cold-window-created-on-demand",
            absent_before && shown && on_page && panel_windows == 1,
            created_detail,
        ));

        // 2) Hidden and reused: same single label, no second window is created.
        toggle_on_main(&app);
        let hidden = wait_visible(false, 1500);
        toggle_on_main(&app);
        let shown_again = wait_visible(true, 1500);
        let windows_after = app.webview_windows();
        let total_after = windows_after.len();
        let labels: Vec<String> = windows_after.keys().cloned().collect();
        checks.push((
            "hidden-window-is-reused",
            hidden && shown_again && total_after == 2 && windows_after.contains_key(QUICK_PANEL_WINDOW),
            format!("hidden={hidden} shown_again={shown_again} windows={total_after} labels={labels:?}"),
        ));

        // 3) Losing focus collapses the panel through the same handler the
        //    Focused(false) RunEvent dispatches to. The handler is invoked
        //    directly because a background-launched test process is never the
        //    active app.
        SELFTEST_IGNORE_FOCUS_LOSS.store(false, std::sync::atomic::Ordering::SeqCst);
        on_focus_lost(&app);
        SELFTEST_IGNORE_FOCUS_LOSS.store(true, std::sync::atomic::Ordering::SeqCst);
        let collapsed = wait_visible(false, 2000);
        checks.push((
            "focus-loss-collapses-panel",
            collapsed,
            format!("panel_visible={}", visible_now()),
        ));

        // 4) The main window may stay hidden; the panel still opens and its
        //    main-window entry restores the main window and hides the panel.
        let _ = wait_main_visible(true, 1500);
        std::thread::sleep(Duration::from_millis(80));
        super::window::hide_main_window(&app);
        let main_hidden = wait_main_visible(false, 1500);
        toggle_on_main(&app);
        let panel_visible = wait_visible(true, 1500);
        let main_still_hidden = !main_visible();
        let opened = open_main(&app, "dashboard").is_ok();
        let main_shown = wait_main_visible(true, 2000);
        let panel_gone = wait_visible(false, 1500);
        checks.push((
            "main-hidden-panel-still-opens",
            main_hidden && panel_visible && main_still_hidden && opened && main_shown && panel_gone,
            format!(
                "main_hidden={main_hidden} panel_visible={panel_visible} main_still_hidden={main_still_hidden} opened={opened} main_shown={main_shown} panel_gone={panel_gone}"
            ),
        ));

        // 5) Escape in the page invokes the narrow hide command.
        toggle_on_main(&app);
        let panel_visible = wait_visible(true, 1500);
        if panel_visible {
            std::thread::sleep(Duration::from_millis(150));
            if let Some(w) = panel() {
                let _ = w.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
            }
        }
        let escaped = wait_visible(false, 2000);
        checks.push((
            "escape-collapses-panel",
            panel_visible && escaped,
            format!(
                "panel_visible={panel_visible} hidden_after_escape={escaped} fragment={:?}",
                panel_fragment()
            ),
        ));

        // 6) A fresh signed-out session is reported as locked (expired login).
        toggle_on_main(&app);
        let locked = wait_panel_fragment("state=locked", 5000);
        checks.push((
            "signed-out-panel-reports-locked",
            locked,
            format!("fragment={:?}", panel_fragment()),
        ));

        // 7) Signing in through the same-origin login endpoint makes the next
        //    probe ready.
        let _ = wait_main_path("/login", 5000);
        std::thread::sleep(Duration::from_millis(250));
        let _ = main.eval(
            "fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'123456'})}).then(function(r){history.replaceState(null,'','#login='+r.status)}).catch(function(){history.replaceState(null,'','#login=error')})",
        );
        let logged_in = wait_main_fragment("login=200", 5000);
        hide(&app);
        let _ = wait_visible(false, 1000);
        toggle_on_main(&app);
        let _ = wait_visible(true, 1500);
        let ready = wait_panel_fragment("state=ready", 5000);
        checks.push((
            "login-turns-panel-ready",
            logged_in && ready,
            format!("logged_in={logged_in} fragment={:?}", panel_fragment()),
        ));

        // 8) Logging out invalidates the session; the next probe locks the
        //    panel again (and drops its data in the page).
        hide(&app);
        let _ = wait_visible(false, 1000);
        let _ = main.eval(
            "fetch('/api/auth/logout',{method:'POST'}).then(function(r){history.replaceState(null,'','#logout='+r.status)}).catch(function(){history.replaceState(null,'','#logout=error')})",
        );
        let logged_out = wait_main_fragment("logout=200", 5000);
        toggle_on_main(&app);
        let _ = wait_visible(true, 1500);
        let locked_again = wait_panel_fragment("state=locked", 5000);
        checks.push((
            "logout-turns-panel-locked",
            logged_out && locked_again,
            format!("logged_out={logged_out} fragment={:?}", panel_fragment()),
        ));

        // 8b) The narrow main-window entry command works through the real IPC
        //     path and collapses the panel.
        super::window::hide_main_window(&app);
        let _ = wait_main_visible(false, 1500);
        if let Some(w) = panel() {
            let _ = w.eval(
                "window.__TAURI_INTERNALS__.invoke('quick_panel_open_main',{target:'dashboard'}).catch(function(){history.replaceState(null,'','#open=error')})",
            );
        }
        let via_ipc_main = wait_main_visible(true, 2000);
        let via_ipc_panel_gone = wait_visible(false, 1500);
        checks.push((
            "main-entry-command-opens-main",
            via_ipc_main && via_ipc_panel_gone,
            format!("main_visible={} panel_visible={}", main_visible(), visible_now()),
        ));
        if !visible_now() {
            toggle_on_main(&app);
            let _ = wait_visible(true, 1500);
        }

        // 9) External and other-port navigations are rejected; the window
        //    stays on the actual gateway's quick panel page.
        let before = panel().and_then(|w| w.url().ok()).map(|u| u.to_string()).unwrap_or_default();
        if let Some(w) = panel() {
            let _ = w.navigate(tauri::Url::parse("https://example.invalid/quick-panel").unwrap());
            let _ = w.navigate(
                tauri::Url::parse(&format!("http://127.0.0.1:{}/quick-panel", port.wrapping_add(1)))
                    .unwrap(),
            );
        }
        std::thread::sleep(Duration::from_millis(400));
        let after = panel().and_then(|w| w.url().ok()).map(|u| u.to_string()).unwrap_or_default();
        let stayed = before.starts_with(&format!("http://127.0.0.1:{port}/quick-panel")) && after == before;
        checks.push((
            "external-navigation-rejected",
            stayed,
            format!("before={before:?} after={after:?}"),
        ));

        // 10) The minimal ACL rejects a main-window command from this window.
        if let Some(w) = panel() {
            let _ = w.eval(
                "window.__TAURI_INTERNALS__.invoke('shell_get_settings').then(function(){history.replaceState(null,'','#acl=leaked')}).catch(function(){history.replaceState(null,'','#acl=denied')})",
            );
        }
        let denied = wait_panel_fragment("acl=denied", 3000);
        checks.push((
            "minimal-acl-blocks-main-commands",
            denied,
            format!("fragment={:?}", panel_fragment()),
        ));

        // 11) Killing the gateway makes the next probe report offline.
        if let Some(gw) = app.try_state::<crate::gateway::Gateway>() {
            gw.kill();
        }
        hide(&app);
        let _ = wait_visible(false, 1000);
        toggle_on_main(&app);
        let _ = wait_visible(true, 1500);
        let offline = wait_panel_fragment("state=offline", 5000);
        checks.push((
            "offline-panel-falls-back",
            offline,
            format!("fragment={:?}", panel_fragment()),
        ));

        for (name, ok, detail) in &checks {
            if *ok {
                log::info!("[selftest][quick-panel] PASS {name} {detail}");
            } else {
                log::error!("[selftest][quick-panel] FAIL {name} {detail}");
            }
        }
        SELFTEST_IGNORE_FOCUS_LOSS.store(false, std::sync::atomic::Ordering::SeqCst);
        let passed = checks.iter().filter(|(_, ok, _)| *ok).count();
        let failed = checks.len() - passed;
        log::info!("[selftest][quick-panel] DONE passed={passed} failed={failed}");
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::i18n::Locale;
    use crate::shell::window::PanelOrigin;

    fn url(raw: &str) -> tauri::Url {
        tauri::Url::parse(raw).expect("test url")
    }

    #[test]
    fn navigation_allows_only_the_actual_gateway_quick_panel_page() {
        let origin = PanelOrigin::loopback(20129);
        assert!(navigation_allowed(&url("http://127.0.0.1:20129/quick-panel"), &origin));
        assert!(navigation_allowed(
            &url("http://127.0.0.1:20129/quick-panel?x=1#state=ready"),
            &origin
        ));
        assert!(!navigation_allowed(&url("http://127.0.0.1:20128/quick-panel"), &origin));
        assert!(!navigation_allowed(&url("http://127.0.0.1:20129/dashboard"), &origin));
        assert!(!navigation_allowed(&url("http://localhost:20129/quick-panel"), &origin));
        assert!(!navigation_allowed(&url("https://example.com/quick-panel"), &origin));
        assert!(!navigation_allowed(&url("http://127.0.0.1:20129/quick-panel/extra"), &origin));
    }

    #[test]
    fn controlled_fallback_page_only() {
        let origin = PanelOrigin::loopback(20129);
        assert!(navigation_allowed(&url("tauri://localhost/index.html"), &origin));
        assert!(navigation_allowed(&url("tauri://localhost"), &origin));
        assert!(navigation_allowed(&url("http://tauri.localhost/index.html"), &origin));
        assert!(navigation_allowed(&url("http://tauri.localhost/"), &origin));
        assert!(!navigation_allowed(&url("tauri://localhost/evil.html"), &origin));
        assert!(!navigation_allowed(&url("http://tauri.localhost/quick-panel.html"), &origin));
        assert!(!navigation_allowed(&url("tauri://evil.example/index.html"), &origin));
        assert!(!navigation_allowed(&url("file:///index.html"), &origin));
        assert!(!navigation_allowed(
            &url("http://tauri.localhost.evil.com/index.html"),
            &origin
        ));
    }

    #[test]
    fn window_spec_matches_the_base_panel_geometry() {
        let spec = window_spec();
        assert_eq!(spec.label, "quick-panel");
        assert_eq!(spec.width, 420.0);
        assert_eq!(spec.max_height, 680.0);
        assert!(spec.initial_height <= spec.max_height);
        assert!(spec.skip_taskbar, "the quick panel must not create a taskbar entry");
        assert!(!spec.resizable);
        assert!(!spec.decorations);
        assert!(!spec.visible_on_create);
    }

    #[test]
    fn quick_panel_init_script_sets_locale_and_has_no_main_ipc() {
        let js = init_script(Locale::ZhTw);
        assert!(js.contains("zh-TW"));
        assert!(js.contains("quickPanel"));
        assert!(!js.contains("__ORLAYA_APP_LOCALE__"));
        assert!(!js.contains("__ORLAYA_PLATFORM__"));
        assert!(!js.contains("shell_get_settings"));
        assert!(!js.contains("shell_context_menu"));
        assert!(!js.contains("invoke("));
    }

    #[test]
    fn quick_panel_capability_is_minimal() {
        let main = include_str!("../../src/main.rs");
        let start = main
            .find("fn add_quick_panel_capability")
            .expect("quick panel capability builder");
        let rest = &main[start..];
        let end = rest.find("\n}\n").expect("end of builder");
        let block = &rest[..end];
        assert!(block.contains("CapabilityBuilder::new(\"quick-panel\")"));
        assert!(block.contains(".local(false)"));
        assert!(block.contains(".window(shell::quick_panel::QUICK_PANEL_WINDOW)"));
        assert!(block.contains(".remote(format!(\"http://127.0.0.1:{port}\"))"));
        assert_eq!(block.matches(".permission(").count(), 3, "only three narrow permissions");
        assert!(block.contains("\"allow-quick-panel-hide\""));
        assert!(block.contains("\"allow-quick-panel-open-main\""));
        assert!(block.contains("\"allow-quick-panel-tray-defaults\""));
        for forbidden in [
            "allow-shell-get-settings",
            "allow-shell-set-settings",
            "allow-shell-check-update",
            "core:default",
            "allow-shell-context-menu",
        ] {
            assert!(!block.contains(forbidden), "quick panel must not get {forbidden}");
        }

        // The main window capability must not be widened with quick panel-only commands.
        let main_start = main.find("fn add_remote_panel_capability").unwrap();
        let main_block = main[main_start..].split("\n}\n").next().unwrap_or("");
        assert!(!main_block.contains("allow-quick-panel"));

        // The narrow commands are declared and wired, and the main window is not
        // granted them.
        let build = include_str!("../../build.rs");
        assert!(build.contains("\"quick_panel_hide\""));
        assert!(build.contains("\"quick_panel_open_main\""));
        assert!(build.contains("\"quick_panel_tray_defaults\""));
        assert!(main.contains("shell::quick_panel::quick_panel_hide"));
        assert!(main.contains("shell::quick_panel::quick_panel_open_main"));
        assert!(main.contains("shell::quick_panel::quick_panel_tray_defaults"));
        assert!(main.contains("add_quick_panel_capability(handle, port)"));
        assert!(main.contains("handle.manage(panel_guard)"));
    }

    #[test]
    fn run_event_routes_quick_panel_focus_loss_and_close() {
        let shell_mod = include_str!("mod.rs");
        assert!(shell_mod.contains("WindowEvent::Focused(false)"));
        assert!(shell_mod.contains("quick_panel::on_focus_lost"));
        assert!(shell_mod.contains("quick_panel::on_close_requested"));
    }

    #[test]
    fn tray_defaults_follow_the_shell_settings() {
        let mut settings = crate::settings::ShellSettings::default();
        assert_eq!(
            tray_defaults_value(&settings),
            serde_json::json!({ "source": "gateway", "period": "day" })
        );
        settings.tray_usage_source = "local".into();
        settings.tray_usage_period = "month".into();
        assert_eq!(
            tray_defaults_value(&settings),
            serde_json::json!({ "source": "local", "period": "month" })
        );
    }

    #[test]
    fn quick_panel_open_targets_are_allow_listed() {
        assert_eq!(main_window_path_for("dashboard"), Some("/dashboard"));
        assert_eq!(main_window_path_for("quota"), Some("/dashboard/quota-query"));
        assert_eq!(main_window_path_for("usage"), Some("/dashboard/usage"));
        assert_eq!(main_window_path_for("routing"), Some("/dashboard/usage?tab=details"));
        assert_eq!(main_window_path_for("login"), Some("/login"));
        assert_eq!(main_window_path_for("settings"), None);
        assert_eq!(main_window_path_for("../etc/passwd"), None);
        assert_eq!(main_window_path_for("https://evil.example/"), None);
        assert_eq!(main_window_path_for(""), None);
    }

    #[test]
    fn tray_gestures_drive_the_quick_panel() {
        let tray = include_str!("tray.rs");
        assert!(tray.contains("quick_panel::toggle(app)"));
        assert!(tray.contains("quick_panel::open_main_window(app)"));
        assert!(!tray.contains("on_timeout("), "the delayed single-click timer must be gone");
        assert!(!tray.contains("arm_single_click_timeout"));
    }

    #[test]
    fn menu_has_a_quick_panel_entry_for_platforms_without_tray_clicks() {
        let tray = include_str!("tray.rs");
        assert!(tray.contains("ID_QUICK_PANEL"));
        assert!(tray.contains("t.quick_panel"));
        let menus = include_str!("menus.rs");
        assert!(menus.contains("tray::ID_QUICK_PANEL"));
    }
}
