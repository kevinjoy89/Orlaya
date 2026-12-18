//! Restricted quick panel window: lifecycle, navigation policy and the narrow
//! commands its webview may invoke (window lifecycle plus read-only quota).
//!
//! The window is created on demand, hidden and reused. It shares the per-launch
//! gateway guard token and the actual gateway port with the main window, but
//! it has its own minimal ACL capability and its own navigation policy that
//! accepts only the controlled fallback page and the gateway's `/quick-panel`
//! page. Only the commands defined here are reachable from its webview.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

use super::i18n;
use super::quick_panel_placement::{self as placement, MonitorArea, PanelPlacement, Point, Rect};
use super::quick_panel_state::{PlacementIntent, QuickPanelMemory, QuickPanelPinState};
use super::window::PanelOrigin;
use super::ShellState;

/// Label of the quick panel window; also the key used by its capability.
pub const QUICK_PANEL_WINDOW: &str = "quick-panel";

/// Gateway page served for the quick panel shell.
pub const QUICK_PANEL_PAGE: &str = "/quick-panel";

/// Settings section the quick panel's settings entry opens in the main window.
///
/// The value is a contract with the panel: `ShellSettingsModal::SECTIONS`
/// registers the same key, and `shell:open-settings` carries it as
/// `{"section": "tray"}`.
pub const QUICK_PANEL_SETTINGS_SECTION: &str = "tray";

/// Evaluation that wakes the quick panel page after the window is revealed.
const SHOWN_EVAL: &str =
    "window.dispatchEvent(new Event('orlaya:quick-panel-shown'))";

/// Evaluation that tells the quick panel page it was hidden so dedicated polling stops.
const HIDDEN_EVAL: &str =
    "window.dispatchEvent(new Event('orlaya:quick-panel-hidden'))";

/// Managed in-memory runtime of the reused quick panel window.
struct QuickPanelRuntime {
    memory: Mutex<QuickPanelMemory>,
    dragging: AtomicBool,
    last_monitor_layout: Mutex<Option<Vec<MonitorSignature>>>,
}

type MonitorSignature = (i32, i32, u32, u32, i32, i32, u32, u32, u64);

impl QuickPanelRuntime {
    fn new() -> Self {
        Self {
            // The remembered height is the card height; the window adds the
            // shadow inset when it is laid out.
            memory: Mutex::new(QuickPanelMemory::new(window_spec().content_height)),
            dragging: AtomicBool::new(false),
            last_monitor_layout: Mutex::new(None),
        }
    }
}

fn runtime(app: &AppHandle) -> Option<tauri::State<'_, QuickPanelRuntime>> {
    app.try_state::<QuickPanelRuntime>()
}

fn memory_snapshot(app: &AppHandle) -> Option<QuickPanelMemory> {
    runtime(app)?.memory.lock().ok().map(|memory| memory.clone())
}

fn update_memory<T>(app: &AppHandle, apply: impl FnOnce(&mut QuickPanelMemory) -> T) -> Option<T> {
    let state = runtime(app)?;
    let mut memory = state.memory.lock().ok()?;
    Some(apply(&mut memory))
}

/// Whether the quick panel is currently pinned for this run.
///
/// Pinning is session-only state: it starts false on every launch and is not
/// written to the shell settings file. Other shell modules may query it to
/// decide whether the panel survives their own window transitions. The
/// monitor watcher thread also consults the same state through the runtime.
pub fn is_pinned(app: &AppHandle) -> bool {
    app.try_state::<QuickPanelRuntime>()
        .and_then(|state| state.memory.lock().ok().map(|memory| memory.pinned()))
        .unwrap_or(false)
}

/// Manage the session state and start the monitor-layout watcher. Safe to call
/// once from `shell::init`; repeated calls only ensure the state exists.
pub(super) fn init(app: &AppHandle) {
    if runtime(app).is_none() {
        app.manage(QuickPanelRuntime::new());
    }
    start_monitor_watch(app);
}

/// Pure description of the window the builder creates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct QuickPanelWindowSpec {
    pub label: &'static str,
    /// Logical width of the card the page renders.
    pub content_width: f64,
    /// Logical card height used before the first content report arrives.
    pub content_height: f64,
    /// Largest logical card height the panel may take.
    pub max_content_height: f64,
    /// Transparent surface the page paints the card shadow into, per side.
    pub shadow_margin: f64,
    /// Outer window width: the card plus two shadow insets.
    pub width: f64,
    /// Outer window height at first show: the default card plus two insets.
    pub initial_height: f64,
    /// Largest outer window height: the capped card plus two insets.
    pub max_height: f64,
    pub resizable: bool,
    pub decorations: bool,
    pub skip_taskbar: bool,
    pub visible_on_create: bool,
    /// Whether the window surface is transparent so the card shadow shows.
    pub transparent: bool,
}

/// The frozen foundation geometry for the quick panel.
///
/// The window is a transparent frame: the card keeps its 420 logical width, with
/// a 620 initial height and the 680 cap, while the window is
/// [`placement::PANEL_SHADOW_MARGIN`] larger on every side so the page can draw
/// the card shadow without it being clipped.
pub fn window_spec() -> QuickPanelWindowSpec {
    QuickPanelWindowSpec {
        label: QUICK_PANEL_WINDOW,
        content_width: placement::PANEL_WIDTH,
        content_height: placement::PANEL_DEFAULT_HEIGHT,
        max_content_height: placement::PANEL_MAX_HEIGHT,
        shadow_margin: placement::PANEL_SHADOW_MARGIN,
        width: placement::window_width(),
        initial_height: placement::window_initial_height(),
        max_height: placement::window_max_height(),
        resizable: false,
        decorations: false,
        // No separate taskbar entry on Windows/Linux; the macOS Dock is app
        // level and this window never changes the activation policy.
        skip_taskbar: true,
        visible_on_create: false,
        // The page owns the whole surface: it leaves the shadow inset empty and
        // paints the rounded, bordered card on top of it.
        transparent: true,
    }
}

/// Platform switches for the transparent window surface.
///
/// The quick panel is an undecorated, fully transparent frame, which needs two
/// native surface adjustments that differ per platform.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SurfaceFlags {
    /// Windows: set `WS_EX_NOREDIRECTIONBITMAP`. Without it the window keeps an
    /// opaque redirect surface until the webview paints, which shows up as a
    /// white flash on show and a white border around the frame.
    pub no_redirection_bitmap: bool,
    /// macOS and Windows: keep the native window shadow. The page paints the
    /// card shadow inside the transparent inset, so this stays off; the
    /// windowing layer turns a native shadow on for every window by default and
    /// it would draw a second shadow outside the inset.
    pub native_shadow: bool,
}

/// Surface flags for the current target.
///
/// Only Windows keeps a redirect surface that needs skipping, and no platform
/// should add a native shadow on top of the page-painted one.
pub fn surface_flags() -> SurfaceFlags {
    SurfaceFlags {
        no_redirection_bitmap: cfg!(windows),
        native_shadow: false,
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
    let flags = surface_flags();
    let builder = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App("index.html".into()))
        .title("Orlaya")
        .inner_size(spec.width, spec.initial_height)
        .max_inner_size(spec.width, spec.max_height)
        .resizable(spec.resizable)
        .decorations(spec.decorations)
        // Transparent surface: the page leaves the shadow inset empty and draws
        // the rounded card on top of it.
        .transparent(spec.transparent)
        .skip_taskbar(spec.skip_taskbar)
        .visible(spec.visible_on_create)
        .user_agent(&user_agent)
        .initialization_script(init_script(super::locale(app)))
        .on_navigation(quick_panel_navigation_policy(origin.clone()))
        .on_new_window(deny_new_window());
    // Windows paints an opaque surface for a transparent window until the
    // webview has a first frame, so the redirect bitmap has to be skipped there.
    #[cfg(windows)]
    let builder = builder.no_redirection_bitmap(flags.no_redirection_bitmap);
    // The page owns the only shadow: it draws it inside the transparent inset,
    // while a native window shadow would sit outside that inset and double it on
    // macOS (Windows would add a 1px white border to an undecorated window).
    let builder = builder.shadow(flags.native_shadow);
    let built = builder.build()?;
    // Apply the work-area placement before the window can become visible.
    layout_window(app, &built);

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

fn reveal(app: &AppHandle, window: &tauri::WebviewWindow) {
    layout_window(app, window);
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
            hide(app);
        } else {
            reveal(app, &existing);
        }
        return;
    }
    match ensure_window(app) {
        Ok(Some(created)) => reveal(app, &created),
        Ok(None) => log::warn!("快捷面板：网关或守卫令牌尚未就绪，无法创建窗口"),
        Err(e) => log::error!("创建快捷面板窗口失败：{e}"),
    }
}

/// Hide the quick panel without touching the main window.
pub(super) fn hide(app: &AppHandle) {
    if let Some(window) = window(app) {
        let _ = window.eval(HIDDEN_EVAL);
        if let Err(e) = window.hide() {
            log::warn!("隐藏快捷面板失败：{e}");
        }
    }
}

fn monitor_area(monitor: &tauri::Monitor) -> MonitorArea {
    let position = monitor.position();
    let size = monitor.size();
    let work = monitor.work_area();
    MonitorArea {
        bounds: Rect {
            x: position.x as f64,
            y: position.y as f64,
            width: size.width as f64,
            height: size.height as f64,
        },
        work_area: Rect {
            x: work.position.x as f64,
            y: work.position.y as f64,
            width: work.size.width as f64,
            height: work.size.height as f64,
        },
        scale_factor: monitor.scale_factor(),
    }
}

/// All current monitors in physical pixels, with the primary monitor first so
/// the planner's fallback index always points at the primary screen.
fn collect_monitors(app: &AppHandle) -> Vec<MonitorArea> {
    let Ok(available) = app.available_monitors() else {
        return Vec::new();
    };
    let mut monitors: Vec<MonitorArea> = available.iter().map(monitor_area).collect();
    if let Ok(Some(primary)) = app.primary_monitor() {
        let primary = monitor_area(&primary);
        if let Some(index) = monitors.iter().position(|monitor| {
            monitor.bounds == primary.bounds
                && (monitor.scale_factor - primary.scale_factor).abs() < 0.01
        }) {
            if index != 0 {
                let first = monitors.remove(index);
                monitors.insert(0, first);
            }
        }
    }
    monitors
}

fn monitor_signature(monitors: &[MonitorArea]) -> Vec<MonitorSignature> {
    monitors
        .iter()
        .map(|monitor| {
            (
                monitor.bounds.x.round() as i32,
                monitor.bounds.y.round() as i32,
                monitor.bounds.width.round() as u32,
                monitor.bounds.height.round() as u32,
                monitor.work_area.x.round() as i32,
                monitor.work_area.y.round() as i32,
                monitor.work_area.width.round() as u32,
                monitor.work_area.height.round() as u32,
                monitor.scale_factor.to_bits(),
            )
        })
        .collect()
}

/// The tray icon centre remembered from the last tray event, or the pointer
/// position when the panel is opened from a menu that has no tray rectangle.
fn effective_anchor(app: &AppHandle, memory: &QuickPanelMemory) -> Option<Point> {
    if let Some(anchor) = memory.anchor() {
        return Some(anchor);
    }
    app.cursor_position().ok().map(|position| Point {
        x: position.x,
        y: position.y,
    })
}

fn current_placement(window: &tauri::WebviewWindow) -> Option<PanelPlacement> {
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(PanelPlacement {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

/// Remember the tray icon rectangle so the next reveal lands on its monitor
/// and knows which edge hosts the menu bar or taskbar.
pub(super) fn record_tray_anchor(app: &AppHandle, rect: tauri::Rect) {
    if let Some(point) = tray_rect_center(&rect) {
        update_memory(app, |memory| memory.set_anchor(point));
    }
}

/// Tray rectangles arrive in physical pixels; their centre is the anchor the
/// planner uses to pick the icon's monitor and bar edge.
fn tray_rect_center(rect: &tauri::Rect) -> Option<Point> {
    let (tauri::Position::Physical(position), tauri::Size::Physical(size)) =
        (&rect.position, &rect.size)
    else {
        return None;
    };
    Some(Point {
        x: position.x as f64 + size.width as f64 / 2.0,
        y: position.y as f64 + size.height as f64 / 2.0,
    })
}

/// Arrange the window for the current state: an unpinned or never-dragged
/// pinned panel docks to the icon edge; a dragged pinned panel keeps its
/// session position clamped into the monitor work area. Also synchronises the
/// always-on-top flag with the pin state.
fn layout_window(app: &AppHandle, window: &tauri::WebviewWindow) {
    let Some(memory) = memory_snapshot(app) else {
        return;
    };
    let monitors = collect_monitors(app);
    if monitors.is_empty() {
        return;
    }
    let placed = match memory.intent() {
        PlacementIntent::Detached(x, y) => {
            placement::place_detached(&monitors, (x, y), memory.desired_height())
        }
        PlacementIntent::Docked => {
            let anchor = effective_anchor(app, &memory);
            let index = placement::monitor_for_point(&monitors, anchor);
            Some(placement::place_panel(
                &monitors[index],
                anchor,
                memory.desired_height(),
            ))
        }
    };
    let Some(placed) = placed else {
        return;
    };
    if let Err(e) = window.set_always_on_top(memory.pinned()) {
        log::warn!("设置快捷面板置顶状态失败：{e}");
    }
    if let Err(e) = window.set_size(PhysicalSize::new(placed.width, placed.height)) {
        log::warn!("设置快捷面板尺寸失败：{e}");
    }
    if let Err(e) = window.set_position(PhysicalPosition::new(placed.x, placed.y)) {
        log::warn!("设置快捷面板位置失败：{e}");
    }
    update_memory(app, |memory| memory.note_placement(placed.x, placed.y));
}

/// Watch monitor layout changes and restore the panel if it ends up outside
/// every remaining work area (for example after a display is disconnected).
fn start_monitor_watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        let quitting = app
            .try_state::<ShellState>()
            .map(|state| state.is_quitting())
            .unwrap_or(false);
        if quitting {
            break;
        }
        let Some(window) = window(&app) else {
            continue;
        };
        if !window.is_visible().unwrap_or(false) {
            continue;
        }
        let Some(state) = runtime(&app) else {
            continue;
        };
        if state.dragging.load(Ordering::SeqCst) {
            continue;
        }
        let monitors = collect_monitors(&app);
        if monitors.is_empty() {
            continue;
        }
        let signature = monitor_signature(&monitors);
        let changed = match state.last_monitor_layout.lock() {
            Ok(mut last) => {
                let changed = last.as_ref() != Some(&signature);
                if changed {
                    *last = Some(signature);
                }
                changed
            }
            Err(_) => false,
        };
        if changed {
            log::info!("显示器布局发生变化，重新定位快捷面板");
            layout_window(&app, &window);
            continue;
        }
        let Some(memory) = memory_snapshot(&app) else {
            continue;
        };
        let Some(current) = current_placement(&window) else {
            continue;
        };
        let visible = match memory.intent() {
            PlacementIntent::Detached(x, y) => {
                let detached = PanelPlacement {
                    x,
                    y,
                    width: current.width,
                    height: current.height,
                };
                placement::ensure_visible(&monitors, detached, memory.desired_height()).is_none()
            }
            PlacementIntent::Docked => {
                placement::ensure_visible(&monitors, current, memory.desired_height()).is_none()
            }
        };
        if !visible {
            log::info!("快捷面板超出当前显示器工作区，重新定位");
            layout_window(&app, &window);
        }
    });
}

/// Change the session pin state. Unpinning forgets any dragged position and
/// re-docks the panel beside the icon; pinning raises it above other windows.
pub(super) fn set_pinned(app: &AppHandle, pinned: bool) -> bool {
    if update_memory(app, |memory| memory.set_pinned(pinned)).is_none() {
        return pinned;
    }
    if let Some(window) = window(app) {
        if let Err(e) = window.set_always_on_top(pinned) {
            log::warn!("设置快捷面板置顶状态失败：{e}");
        }
        layout_window(app, &window);
    }
    pinned
}

/// Remember a user move of a pinned window for the rest of this run.
pub(super) fn on_window_moved(app: &AppHandle, position: PhysicalPosition<i32>) {
    if update_memory(app, |memory| memory.note_window_moved(position.x, position.y))
        .unwrap_or(false)
    {
        log::debug!("快捷面板已拖动到 ({}, {})", position.x, position.y);
    }
}

/// A display scale change while dragging is handled when the drag finishes;
/// otherwise keep the window at 420 logical pixels on the new monitor.
pub(super) fn on_scale_factor_changed(app: &AppHandle) {
    let Some(state) = runtime(app) else {
        return;
    };
    if state.dragging.load(Ordering::SeqCst) {
        return;
    }
    if let Some(window) = window(app) {
        layout_window(app, &window);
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
pub(super) static SELFTEST_IGNORE_FOCUS_LOSS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// How long a selftest waits for the page to answer a `location.href` probe.
///
/// The probe runs through `eval_with_callback`, which the runtime executes on
/// the main thread. A page that never answers must not stall a selftest
/// thread forever, so every read is bounded.
#[cfg(debug_assertions)]
const URL_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(400);

/// Extract the fragment from a page-reported href.
///
/// The selftests observe page state through the URL fragment the page writes
/// with `history.replaceState`, but they cannot ask the native webview for its
/// URL: wry 0.57's `url_from_webview` unwraps a nil `WKWebView.URL()` and the
/// resulting panic happens on the main thread, where tao stops the event loop
/// and takes the whole process down. Parsing the href the page reports keeps
/// the observation inside the page.
#[cfg(debug_assertions)]
fn fragment_from_href(href: &str) -> String {
    match tauri::Url::parse(href) {
        Ok(url) => url.fragment().map(str::to_string).unwrap_or_default(),
        Err(_) => String::new(),
    }
}

/// Read the page's own `location.href` without touching the native URL getter.
///
/// Returns `None` when the window is gone, the evaluation fails, or the page
/// does not answer within [`URL_PROBE_TIMEOUT`].
#[cfg(debug_assertions)]
fn page_href(window: &tauri::WebviewWindow) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let script = "location.href";
    window
        .eval_with_callback(script, move |value| {
            let _ = tx.send(value);
        })
        .ok()?;
    let raw = rx.recv_timeout(URL_PROBE_TIMEOUT).ok()?;
    // The callback receives the JSON-serialized result, so a string answer
    // arrives quoted and an empty result arrives as an empty string
    let parsed: serde_json::Value = serde_json::from_str(&raw).ok()?;
    parsed.as_str().map(str::to_string)
}

/// Fragment the page currently publishes, read from the page itself.
#[cfg(debug_assertions)]
fn page_fragment(window: &tauri::WebviewWindow) -> String {
    page_href(window)
        .map(|href| fragment_from_href(&href))
        .unwrap_or_default()
}

/// Focus loss of the floating window: a pinned window stays visible so the
/// user can keep watching it while working elsewhere; an unpinned one collapses.
pub(super) fn on_focus_lost(app: &AppHandle) {
    if is_pinned(app) {
        return;
    }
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
///
/// The settings entry collapses an unpinned panel but keeps a pinned one on
/// screen: pinning means "stay visible while I work elsewhere", so opening the
/// main window must not contradict it. The other targets always collapse the
/// panel because they navigate the main window away from the current view.
pub(super) fn open_main(app: &AppHandle, target: &str) -> Result<(), String> {
    if target == "settings" {
        if !is_pinned(app) {
            hide(app);
        }
        super::commands::open_settings(app, Some(QUICK_PANEL_SETTINGS_SECTION));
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

/// Shape the values the quick panel follows by default
///
/// The tray defaults and the panel preferences live in the same shell settings
/// file, so one read-only answer carries both. The panel window cannot invoke
/// `shell_get_settings` (its ACL grants only the narrow panel commands), which
/// is why `quick_panel_tray_defaults` exists.
fn tray_defaults_value(settings: &crate::settings::ShellSettings) -> serde_json::Value {
    serde_json::json!({
        "source": settings.tray_usage_source,
        "period": settings.tray_usage_period,
        "autoRefresh": settings.quick_panel_auto_refresh,
        "refreshInterval": settings.quick_panel_refresh_interval,
        "defaultPage": settings.quick_panel_default_page,
        "rememberPage": settings.quick_panel_remember_page,
    })
}

/// Return the tray defaults and the panel preferences without exposing the rest
/// of the shell settings; falls back to the setting defaults before a data dir
/// exists
#[tauri::command]
pub fn quick_panel_tray_defaults(app: AppHandle) -> serde_json::Value {
    let settings = match crate::gateway::resolve_data_dir(&app) {
        Ok(data_dir) => crate::settings::read(&data_dir),
        Err(_) => crate::settings::ShellSettings::default(),
    };
    tray_defaults_value(&settings)
}

/// Read the session-only pin flag.
#[tauri::command]
pub fn quick_panel_pin_state(app: AppHandle) -> QuickPanelPinState {
    QuickPanelPinState {
        pinned: is_pinned(&app),
    }
}

/// Pin or unpin the quick panel for this run and return the resulting state.
#[tauri::command]
pub fn quick_panel_set_pinned(app: AppHandle, pinned: bool) -> QuickPanelPinState {
    QuickPanelPinState {
        pinned: set_pinned(&app, pinned),
    }
}

/// Begin a native window drag; only a pinned panel can be dragged.
#[tauri::command]
pub fn quick_panel_start_drag(app: AppHandle) -> Result<(), String> {
    if !is_pinned(&app) {
        return Err("Quick panel is not pinned".to_string());
    }
    let Some(window) = window(&app) else {
        return Err("Quick panel window is not open".to_string());
    };
    if let Some(state) = runtime(&app) {
        state.dragging.store(true, Ordering::SeqCst);
    }
    let result = window
        .start_dragging()
        .map_err(|e| format!("start dragging failed: {e}"));
    if let Some(state) = runtime(&app) {
        state.dragging.store(false, Ordering::SeqCst);
    }
    if result.is_ok() {
        if let Ok(position) = window.outer_position() {
            update_memory(&app, |memory| {
                memory.note_window_moved(position.x, position.y)
            });
        }
        layout_window(&app, &window);
    }
    result
}

/// Accept a content height report from the page and resize the window within
/// the 160..=680 logical range and the available work area.
#[tauri::command]
pub fn quick_panel_set_content_height(app: AppHandle, height: f64) -> Result<(), String> {
    if !height.is_finite() || height <= 0.0 {
        return Err("Quick panel content height must be a positive finite number".to_string());
    }
    let changed = update_memory(&app, |memory| memory.set_desired_height(height)).unwrap_or(false);
    if changed {
        if let Some(window) = window(&app) {
            layout_window(&app, &window);
        }
    }
    Ok(())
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
        let panel_fragment = || panel().map(|w| page_fragment(&w)).unwrap_or_default();
        let main_fragment = || page_fragment(&main);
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
                    .and_then(|w| page_href(&w))
                    .and_then(|href| tauri::Url::parse(&href).ok())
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
                let ok = page_href(&main)
                    .and_then(|href| tauri::Url::parse(&href).ok())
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
        let cold_start = Instant::now();
        toggle_on_main(&app);
        let shown = wait_visible(true, 2000);
        let cold_visible_ms = cold_start.elapsed().as_millis();
        let on_page = wait_panel_path(QUICK_PANEL_PAGE, 10000);
        let cold_page_ms = cold_start.elapsed().as_millis();
        let windows = app.webview_windows();
        let panel_windows = windows.keys().filter(|k| k.starts_with(QUICK_PANEL_WINDOW)).count();
        let created_detail = format!(
            "absent_before={absent_before} visible={} on_page={on_page} panel_windows={panel_windows} href={:?} port={port}",
            visible_now(),
            panel().and_then(|w| page_href(&w))
        );
        checks.push((
            "cold-window-created-on-demand",
            absent_before && shown && on_page && panel_windows == 1,
            created_detail,
        ));

        // 2) Hidden and reused: same single label, no second window is created.
        toggle_on_main(&app);
        let hidden = wait_visible(false, 1500);
        let warm_start = Instant::now();
        toggle_on_main(&app);
        let shown_again = wait_visible(true, 1500);
        let warm_visible_ms = warm_start.elapsed().as_millis();
        // The acceptance budget covers "visible and able to take input", so the
        // cold path is measured up to the page URL and the warm path up to the
        // window becoming visible again.
        log::info!(
            "[selftest][quick-panel] TIMING cold_visible={cold_visible_ms}ms cold_page={cold_page_ms}ms warm_visible={warm_visible_ms}ms"
        );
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
        let before = panel().and_then(|w| page_href(&w)).unwrap_or_default();
        if let Some(w) = panel() {
            let _ = w.navigate(tauri::Url::parse("https://example.invalid/quick-panel").unwrap());
            let _ = w.navigate(
                tauri::Url::parse(&format!("http://127.0.0.1:{}/quick-panel", port.wrapping_add(1)))
                    .unwrap(),
            );
        }
        std::thread::sleep(Duration::from_millis(400));
        let after = panel().and_then(|w| page_href(&w)).unwrap_or_default();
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

/// Debug selftest driving the real window through pin, drag, content-height
/// and work-area placement changes. Every check reads the actual window state
/// (outer position/size, always-on-top, visibility) or the real page DOM.
#[cfg(debug_assertions)]
pub(super) fn run_pin_selftest(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        use std::time::{Duration, Instant};
        let mut checks: Vec<(&'static str, bool, String)> = Vec::new();
        let Some(port) = app.try_state::<crate::gateway::Gateway>().map(|gw| gw.port) else {
            log::error!("[selftest][quick-panel-pin] FAIL gateway-missing");
            log::info!("[selftest][quick-panel-pin] DONE passed=0 failed=1");
            return;
        };
        SELFTEST_IGNORE_FOCUS_LOSS.store(true, std::sync::atomic::Ordering::SeqCst);
        let panel = || window(&app);
        let visible_now = || panel().map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false);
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
        let fragment = || panel().map(|w| page_fragment(&w)).unwrap_or_default();
        let wait_fragment = |needle: &str, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                if fragment().contains(needle) {
                    return true;
                }
                if Instant::now() >= deadline {
                    return fragment().contains(needle);
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let set_probe = |body: &str| {
            if let Some(w) = panel() {
                let script = format!(
                    "(function(){{try{{var value=(function(){{{body}}})();history.replaceState(null,'','#probe='+encodeURIComponent(String(value)))}}catch(e){{history.replaceState(null,'','#probe=error')}}}})()"
                );
                let _ = w.eval(script);
            }
        };
        let wait_probe = |want: &str, ms: u64| -> bool { wait_fragment(&format!("probe={want}"), ms) };
        let wait_pinned = |want: bool, ms: u64| -> bool {
            let deadline = Instant::now() + Duration::from_millis(ms);
            loop {
                if is_pinned(&app) == want {
                    return true;
                }
                if Instant::now() >= deadline {
                    return is_pinned(&app) == want;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        let wait_panel_path = || -> bool {
            let deadline = Instant::now() + Duration::from_millis(10000);
            loop {
                let ok = panel()
                    .and_then(|w| page_href(&w))
                    .and_then(|href| tauri::Url::parse(&href).ok())
                    .map(|u| {
                        u.host_str() == Some("127.0.0.1")
                            && u.port() == Some(port)
                            && u.path() == QUICK_PANEL_PAGE
                    })
                    .unwrap_or(false);
                if ok || Instant::now() >= deadline {
                    return ok;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let geometry = || -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>, f64)> {
            let w = panel()?;
            let position = w.outer_position().ok()?;
            let size = w.outer_size().ok()?;
            let scale = w.scale_factor().ok()?;
            Some((position, size, scale))
        };

        // Open the reused panel on demand and wait for the React page to mount.
        toggle_on_main(&app);
        let shown = wait_visible(true, 2500);
        let on_page = wait_panel_path();
        let mut pin_ready = false;
        if shown && on_page {
            std::thread::sleep(Duration::from_millis(900));
            let deadline = Instant::now() + Duration::from_millis(5000);
            while Instant::now() < deadline {
                set_probe("return document.querySelector('[data-testid=\"qp-pin\"]') ? 'pin-ready' : 'wait';");
                if wait_probe("pin-ready", 600) {
                    pin_ready = true;
                    break;
                }
            }
        }
        checks.push((
            "pin-control-renders-in-real-panel",
            shown && on_page && pin_ready,
            format!("shown={shown} on_page={on_page} pin_ready={pin_ready}"),
        ));

        // Pin the anchor to a deterministic point on the current monitor's bar
        // edge so cursor movement during the selftest cannot change placement.
        std::thread::sleep(Duration::from_millis(350));
        let monitors = collect_monitors(&app);
        let Some((_, _, scale)) = geometry() else {
            log::error!("[selftest][quick-panel-pin] FAIL geometry-unavailable");
            log::info!("[selftest][quick-panel-pin] DONE passed=0 failed=1");
            return;
        };
        let anchor_monitor = panel()
            .and_then(|w| w.current_monitor().ok().flatten())
            .map(|m| monitor_area(&m))
            .or_else(|| monitors.first().copied());
        let fixed_anchor = anchor_monitor.map(|m| {
            let bar_y = if m.work_area.y > m.bounds.y + 2.0 {
                (m.bounds.y + m.work_area.y) / 2.0
            } else {
                m.work_area.bottom() - 12.0 * scale
            };
            Point {
                x: m.work_area.right() - 80.0 * scale,
                y: bar_y,
            }
        });
        if let Some(anchor) = fixed_anchor {
            update_memory(&app, |memory| memory.set_anchor(anchor));
            if let Some(w) = panel() {
                layout_window(&app, &w);
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        let Some((position, size, scale)) = geometry() else {
            log::error!("[selftest][quick-panel-pin] FAIL geometry-unavailable");
            log::info!("[selftest][quick-panel-pin] DONE passed=0 failed=1");
            return;
        };
        let current_monitor = panel()
            .and_then(|w| w.current_monitor().ok().flatten())
            .map(|m| monitor_area(&m));
        // The page reports and draws the card; the window adds the shadow inset
        // on every side, so compare the card rectangle, not the outer window.
        let window_width = size.width as f64 / scale;
        let window_height = size.height as f64 / scale;
        let card_width = placement::content_extent(window_width);
        let card_height = placement::content_extent(window_height);
        let fits = current_monitor
            .map(|m| {
                let eps = 4.0;
                position.x as f64 >= m.work_area.x - eps
                    && position.y as f64 >= m.work_area.y - eps
                    && (position.x as f64 + size.width as f64) <= m.work_area.right() + eps
                    && (position.y as f64 + size.height as f64) <= m.work_area.bottom() + eps
            })
            .unwrap_or(false);
        let width_ok = (card_width - placement::PANEL_WIDTH).abs() <= 1.5
            || (card_width < placement::PANEL_WIDTH && fits);
        let height_ok = card_height <= placement::PANEL_MAX_HEIGHT + 1.5
            && card_height >= placement::PANEL_MIN_HEIGHT - 1.0;
        let matches_plan = match (current_monitor, fixed_anchor, memory_snapshot(&app)) {
            (Some(monitor), Some(anchor), Some(memory)) => {
                let planned = placement::place_panel(&monitor, Some(anchor), memory.desired_height());
                (position.x - planned.x).abs() <= 2
                    && (position.y - planned.y).abs() <= 2
                    && (size.width as i64 - planned.width as i64).abs() <= 2
                    && (size.height as i64 - planned.height as i64).abs() <= 2
            }
            _ => false,
        };
        checks.push((
            "geometry-matches-work-area",
            width_ok && height_ok && fits && matches_plan,
            format!(
                "pos=({},{}) size={}x{} scale={scale} window={window_width:.1}x{window_height:.1} card={card_width:.1}x{card_height:.1} fits={fits} matches_plan={matches_plan} anchor={fixed_anchor:?} work={:?}",
                position.x, position.y, size.width, size.height, current_monitor.map(|m| m.work_area)
            ),
        ));

        // Content height: a tall probe grows the window to the cap, removing
        // it shrinks the window back to its natural height.
        let work = current_monitor.map(|m| m.work_area).or_else(|| monitors.first().map(|m| m.work_area));
        let cap_card = work
            .map(|w| placement::max_content_height(w.height as f64 / scale))
            .unwrap_or(placement::PANEL_MAX_HEIGHT);
        let cap_logical = placement::window_height_for_content(cap_card);
        let initial_height = window_height;
        set_probe("var main=document.querySelector('.qp-main');if(!main)return 'no-main';var d=document.createElement('div');d.id='__qp_selftest_tall';d.style.height='1200px';d.style.minHeight='1200px';d.style.flex='0 0 auto';main.appendChild(d);return 'added';");
        let tall_added = wait_probe("added", 1500);
        let mut grown = false;
        let deadline = Instant::now() + Duration::from_millis(3000);
        let mut grown_height = 0.0;
        while Instant::now() < deadline {
            if let Some((_, s, sc)) = geometry() {
                grown_height = s.height as f64 / sc;
                if grown_height >= cap_logical - 2.0 {
                    grown = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        set_probe("var d=document.getElementById('__qp_selftest_tall');if(d)d.remove();return 'removed';");
        let mut shrunk = false;
        let mut shrunk_height = grown_height;
        let deadline = Instant::now() + Duration::from_millis(3000);
        while Instant::now() < deadline {
            if let Some((_, s, sc)) = geometry() {
                shrunk_height = s.height as f64 / sc;
                if (shrunk_height - initial_height).abs() <= 3.0 {
                    shrunk = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        checks.push((
            "content-height-adapts-and-caps",
            tall_added && grown && shrunk,
            format!(
                "added={tall_added} initial={initial_height:.1} grown={grown_height:.1} cap={cap_logical:.1} shrunk={shrunk_height:.1} grown_ok={grown} shrunk_ok={shrunk}"
            ),
        ));

        // Pin through the real DOM button: command, capability, state and
        // always-on-top all follow the click.
        set_probe("var b=document.querySelector('[data-testid=\"qp-pin\"]');if(!b)return 'missing';b.click();return 'clicked';");
        let pinned = wait_pinned(true, 2500);
        let topmost = panel().and_then(|w| w.is_always_on_top().ok()).unwrap_or(false);
        let mut pressed = false;
        let deadline = Instant::now() + Duration::from_millis(2500);
        while Instant::now() < deadline {
            set_probe("var b=document.querySelector('[data-testid=\"qp-pin\"]');return b ? b.getAttribute('aria-pressed') : 'missing';");
            if wait_probe("true", 500) {
                pressed = true;
                break;
            }
        }
        checks.push((
            "pin-button-pins-panel-above-others",
            pinned && topmost && pressed,
            format!("pinned={pinned} always_on_top={topmost} aria_pressed={pressed}"),
        ));

        // Losing focus must not collapse a pinned panel.
        SELFTEST_IGNORE_FOCUS_LOSS.store(false, std::sync::atomic::Ordering::SeqCst);
        on_focus_lost(&app);
        std::thread::sleep(Duration::from_millis(350));
        let survives_focus_loss = visible_now();
        checks.push((
            "pinned-focus-loss-keeps-panel-visible",
            survives_focus_loss,
            format!("visible_after_focus_loss={survives_focus_loss}"),
        ));

        // Dragging is emulated by moving the real window: the Moved event must
        // be recorded as the session drag position and survive hide/show.
        let (before_pos, _, current_scale) = geometry().unwrap_or((position, size, scale));
        let drag_monitor = current_monitor.or_else(|| monitors.first().copied());
        let drag_target = drag_monitor.map(|m| {
            let wx = m.work_area.x as f64;
            let wy = m.work_area.y as f64;
            let ww = m.work_area.width as f64;
            let wh = m.work_area.height as f64;
            let tx = (wx + 48.0 * current_scale).min(wx + ww - 480.0 * current_scale).max(wx + 10.0 * current_scale);
            let ty = (wy + 84.0 * current_scale).min(wy + wh - 360.0 * current_scale).max(wy + 10.0 * current_scale);
            (tx.round() as i32, ty.round() as i32)
        });
        let mut drag_moved = false;
        let mut drag_recorded = false;
        if let (Some((tx, ty)), Some(w)) = (drag_target, panel()) {
            let _ = w.set_position(PhysicalPosition::new(tx, ty));
            std::thread::sleep(Duration::from_millis(400));
            let recorded = memory_snapshot(&app).and_then(|m| m.dragged_position());
            drag_recorded = recorded.map(|(rx, ry)| (rx - tx).abs() <= 2 && (ry - ty).abs() <= 2).unwrap_or(false);
            drag_moved = (tx - before_pos.x).abs() > 20 || (ty - before_pos.y).abs() > 20;
        }
        toggle_on_main(&app);
        let hidden_after_drag = wait_visible(false, 2000);
        toggle_on_main(&app);
        let shown_again = wait_visible(true, 2000);
        std::thread::sleep(Duration::from_millis(350));
        let kept_position = match (geometry(), drag_target) {
            (Some((p, _, _)), Some((tx, ty))) => (p.x - tx).abs() <= 3 && (p.y - ty).abs() <= 3,
            _ => false,
        };
        checks.push((
            "pinned-drag-position-survives-hide-show",
            drag_moved && drag_recorded && hidden_after_drag && shown_again && kept_position,
            format!(
                "before=({},{}) target={drag_target:?} recorded={drag_recorded} hidden={hidden_after_drag} shown_again={shown_again} kept={kept_position} now={:?}",
                before_pos.x, before_pos.y, geometry().map(|(p, _, _)| (p.x, p.y))
            ),
        ));

        // Escape still collapses a pinned panel, and reopening keeps it pinned
        // at the dragged position.
        if let Some(w) = panel() {
            let _ = w.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
        }
        let hidden_by_escape = wait_visible(false, 2000);
        toggle_on_main(&app);
        let reopened = wait_visible(true, 2000);
        std::thread::sleep(Duration::from_millis(350));
        let still_at_drag = match (geometry(), drag_target) {
            (Some((p, _, _)), Some((tx, ty))) => (p.x - tx).abs() <= 3 && (p.y - ty).abs() <= 3,
            _ => false,
        };
        checks.push((
            "escape-still-collapses-pinned",
            hidden_by_escape && reopened && still_at_drag,
            format!("hidden={hidden_by_escape} reopened={reopened} still_at_drag={still_at_drag}"),
        ));

        // Clicking the tray icon again still collapses (same toggle path).
        toggle_on_main(&app);
        let hidden_by_toggle = wait_visible(false, 2000);
        toggle_on_main(&app);
        let reshown = wait_visible(true, 2000);
        checks.push((
            "tray-toggle-still-collapses-pinned",
            hidden_by_toggle && reshown,
            format!("hidden={hidden_by_toggle} reshown={reshown}"),
        ));

        // Unpin through the DOM button: always-on-top drops, the dragged
        // position is forgotten and the panel docks back beside the icon.
        set_probe("var b=document.querySelector('[data-testid=\"qp-pin\"]');if(!b)return 'missing';b.click();return 'clicked';");
        let unpinned = wait_pinned(false, 2500);
        std::thread::sleep(Duration::from_millis(450));
        let top_after_unpin = panel().and_then(|w| w.is_always_on_top().ok()).unwrap_or(true);
        let redocked = geometry().map(|(p, _, _)| (p.x, p.y));
        let expected_docked = (|| {
            let memory = memory_snapshot(&app)?;
            let monitors = collect_monitors(&app);
            if monitors.is_empty() {
                return None;
            }
            let anchor = effective_anchor(&app, &memory);
            let index = placement::monitor_for_point(&monitors, anchor);
            let placed = placement::place_panel(&monitors[index], anchor, memory.desired_height());
            Some((placed.x, placed.y))
        })();
        let docked_ok = match (redocked, expected_docked, drag_target) {
            (Some(now), Some(expected), Some(dragged)) => {
                (now.0 - expected.0).abs() <= 3
                    && (now.1 - expected.1).abs() <= 3
                    && ((now.0 - dragged.0).abs() > 10 || (now.1 - dragged.1).abs() > 10)
            }
            _ => false,
        };
        checks.push((
            "unpin-redocks-and-drops-topmost",
            unpinned && !top_after_unpin && docked_ok,
            format!(
                "unpinned={unpinned} always_on_top={top_after_unpin} now={redocked:?} expected={expected_docked:?} dragged={drag_target:?}"
            ),
        ));

        // Focus loss now collapses the unpinned panel again.
        on_focus_lost(&app);
        let collapsed_unpinned = wait_visible(false, 2000);
        checks.push((
            "unpinned-focus-loss-hides-panel",
            collapsed_unpinned,
            format!("hidden={collapsed_unpinned}"),
        ));

        // Simulate a display disconnect: pin, move the window far outside all
        // monitors, then run the layout pass the monitor watcher uses.
        toggle_on_main(&app);
        let reopened_for_rescue = wait_visible(true, 2000);
        if let Some(w) = panel() {
            let _ = w.eval("document.querySelector('[data-testid=\"qp-pin\"]') && document.querySelector('[data-testid=\"qp-pin\"]').click()");
        }
        let pinned_for_rescue = wait_pinned(true, 2500);
        let far = monitors
            .iter()
            .map(|m| m.bounds.right())
            .fold(f64::MIN, f64::max)
            + 2600.0;
        let offscreen_before = if let Some(w) = panel() {
            let _ = w.set_position(PhysicalPosition::new(far.round() as i32, 120));
            std::thread::sleep(Duration::from_millis(350));
            w.outer_position().ok()
        } else {
            None
        };
        if let Some(w) = panel() {
            layout_window(&app, &w);
        }
        std::thread::sleep(Duration::from_millis(400));
        let rescued = geometry().map(|(p, s, _)| {
            let inside = monitors.iter().any(|m| {
                let eps = 4.0;
                p.x as f64 >= m.work_area.x - eps
                    && p.y as f64 >= m.work_area.y - eps
                    && p.x as f64 + s.width as f64 <= m.work_area.right() + eps
                    && p.y as f64 + s.height as f64 <= m.work_area.bottom() + eps
            });
            (inside, p, s)
        });
        let rescued_ok = reopened_for_rescue && pinned_for_rescue && rescued.map(|(inside, _, _)| inside).unwrap_or(false);
        checks.push((
            "offscreen-window-restored-to-a-work-area",
            rescued_ok,
            format!(
                "reopened={reopened_for_rescue} pinned={pinned_for_rescue} offscreen_before={offscreen_before:?} rescued={rescued:?}"
            ),
        ));

        // Simulated work areas from the real monitors: edge anchors must always
        // stay inside the real work area at the reported scale factors.
        let mut simulated_fits = !monitors.is_empty();
        let mut simulated_detail = format!("monitors={} ", monitors.len());
        for monitor in &monitors {
            let anchors = [
                Point { x: monitor.bounds.x + 20.0, y: monitor.bounds.y + 12.0 },
                Point { x: monitor.bounds.right() - 40.0, y: monitor.bounds.y + 12.0 },
                Point { x: monitor.bounds.right() - 40.0, y: monitor.bounds.bottom() - 16.0 },
                Point { x: monitor.bounds.x + 12.0, y: monitor.bounds.y + monitor.bounds.height / 2.0 },
            ];
            for anchor in anchors {
                for desired in [220.0_f64, 680.0, 1200.0] {
                    let placed = placement::place_panel(monitor, Some(anchor), desired);
                    let eps = 2.0;
                    let fits = placed.x as f64 >= monitor.work_area.x - eps
                        && placed.y as f64 >= monitor.work_area.y - eps
                        && placed.x as f64 + placed.width as f64 <= monitor.work_area.right() + eps
                        && placed.y as f64 + placed.height as f64 <= monitor.work_area.bottom() + eps;
                    if !fits {
                        simulated_fits = false;
                        simulated_detail.push_str(&format!(
                            " bad={placed:?} anchor=({:.0},{:.0}) work={:?} scale={} ",
                            anchor.x, anchor.y, monitor.work_area, monitor.scale_factor
                        ));
                    }
                }
            }
        }
        checks.push((
            "real-monitor-work-area-placement-fits",
            simulated_fits,
            simulated_detail,
        ));

        for (name, ok, detail) in &checks {
            if *ok {
                log::info!("[selftest][quick-panel-pin] PASS {name} {detail}");
            } else {
                log::error!("[selftest][quick-panel-pin] FAIL {name} {detail}");
            }
        }
        SELFTEST_IGNORE_FOCUS_LOSS.store(false, std::sync::atomic::Ordering::SeqCst);
        let passed = checks.iter().filter(|(_, ok, _)| *ok).count();
        let failed = checks.len() - passed;
        log::info!("[selftest][quick-panel-pin] DONE passed={passed} failed={failed}");
    });
}

/// Debug selftest driving the panel's settings entry through the real IPC
/// command and the real `shell:open-settings` event.
///
/// It checks the three things the settings hand-off promises: an unpinned
/// panel collapses, a pinned panel stays, and the main window receives
/// `shell:open-settings` with `section=tray`. The section is observed from the
/// main window itself (a listener written into the page fragment), not from
/// Rust-side bookkeeping, so a broken event payload cannot pass.
#[cfg(debug_assertions)]
pub(super) fn run_settings_selftest(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        use std::time::{Duration, Instant};
        let mut checks: Vec<(&'static str, bool, String)> = Vec::new();
        let Some(main) = super::window::main_window(&app) else {
            log::error!("[selftest][quick-panel-settings] FAIL main-window-missing");
            log::info!("[selftest][quick-panel-settings] DONE passed=0 failed=1");
            return;
        };
        let Some(port) = app.try_state::<crate::gateway::Gateway>().map(|gw| gw.port) else {
            log::error!("[selftest][quick-panel-settings] FAIL gateway-missing");
            log::info!("[selftest][quick-panel-settings] DONE passed=0 failed=1");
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
        let main_fragment = || page_fragment(&main);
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
        let wait_panel_path = || -> bool {
            let deadline = Instant::now() + Duration::from_millis(10000);
            loop {
                let ok = panel()
                    .and_then(|w| page_href(&w))
                    .and_then(|href| tauri::Url::parse(&href).ok())
                    .map(|u| {
                        u.host_str() == Some("127.0.0.1")
                            && u.port() == Some(port)
                            && u.path() == QUICK_PANEL_PAGE
                    })
                    .unwrap_or(false);
                if ok || Instant::now() >= deadline {
                    return ok;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let panel_fragment = || panel().map(|w| page_fragment(&w)).unwrap_or_default();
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
        // Listen for `shell:open-settings` inside the main window and publish
        // the received section through the page fragment. The shim already
        // subscribes for the real UI; this probe is a second, independent
        // observer of the same event.
        let install_section_probe = || {
            let script = "(function(){var i=window.__TAURI_INTERNALS__;if(!i||typeof i.invoke!=='function'){history.replaceState(null,'','#settings-section=no-ipc');return}var h=i.transformCallback(function(m){var p=(m&&m.payload)||{};var s=typeof p.section==='string'?p.section:'none';history.replaceState(null,'','#settings-section='+encodeURIComponent(s))});i.invoke('plugin:event|listen',{event:'shell:open-settings',target:{kind:'Any'},handler:h}).catch(function(){history.replaceState(null,'','#settings-section=listen-failed')})})()";
            let _ = main.eval(script);
        };
        let clear_section_probe = || {
            let _ = main.eval("history.replaceState(null,'','#settings-section=idle')");
        };
        // The real click path: the panel page invokes the narrow command.
        let click_settings_entry = || {
            if let Some(w) = panel() {
                let _ = w.eval(
                    "window.__TAURI_INTERNALS__.invoke('quick_panel_open_main',{target:'settings'}).catch(function(){history.replaceState(null,'','#settings=error')})",
                );
            }
        };

        // Warm the panel and wait for its page so the IPC command is available.
        toggle_on_main(&app);
        let shown = wait_visible(true, 2500);
        let on_page = wait_panel_path();
        let mut pin_control = false;
        if shown && on_page {
            std::thread::sleep(Duration::from_millis(600));
            install_section_probe();
            std::thread::sleep(Duration::from_millis(300));
            // Probe readiness through the page DOM instead of sleeping longer.
            let deadline = Instant::now() + Duration::from_millis(5000);
            while Instant::now() < deadline {
                if let Some(w) = panel() {
                    let _ = w.eval(
                        "(function(){var b=document.querySelector('[data-testid=\"qp-pin\"]');history.replaceState(null,'','#pin='+(b?'ready':'wait'))})()",
                    );
                }
                if wait_panel_fragment("pin=ready", 200) {
                    pin_control = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        checks.push((
            "settings-entry-is-reachable",
            shown && on_page && pin_control,
            format!("shown={shown} on_page={on_page} pin_control={pin_control}"),
        ));

        // 1) Unpinned: opening settings collapses the panel, shows the main
        //    window and lands the modal on the tray section.
        set_pinned(&app, false);
        clear_section_probe();
        std::thread::sleep(Duration::from_millis(120));
        click_settings_entry();
        let panel_gone = wait_visible(false, 2500);
        let main_shown = wait_main_visible(true, 2500);
        let section = wait_main_fragment("settings-section=tray", 4000);
        checks.push((
            "unpinned-settings-entry-collapses-panel",
            panel_gone && main_shown && section,
            format!(
                "panel_visible={} main_visible={} fragment={:?}",
                visible_now(),
                main_visible(),
                main_fragment()
            ),
        ));

        // 2) Pinned: the same entry keeps the panel on screen.
        toggle_on_main(&app);
        let shown_again = wait_visible(true, 2500);
        let pinned = set_pinned(&app, true);
        clear_section_probe();
        std::thread::sleep(Duration::from_millis(120));
        click_settings_entry();
        let main_shown_pinned = wait_main_visible(true, 2500);
        let section_pinned = wait_main_fragment("settings-section=tray", 4000);
        // Give the focus-loss handler a chance to run before reading visibility.
        std::thread::sleep(Duration::from_millis(250));
        let still_visible = visible_now();
        checks.push((
            "pinned-settings-entry-keeps-panel",
            shown_again && pinned && main_shown_pinned && section_pinned && still_visible,
            format!(
                "shown={shown_again} pinned={pinned} main_visible={} panel_visible={} fragment={:?}",
                main_visible(),
                still_visible,
                main_fragment()
            ),
        ));

        // 3) Main window hidden: the entry has to reveal it and still land on
        //    the tray section, because the panel is meant to work while the
        //    main window stays in the background.
        set_pinned(&app, false);
        super::window::hide_main_window(&app);
        let hidden_first = wait_main_visible(false, 2500);
        // The pinned case above leaves the panel on screen, so collapse it
        // first and reopen it through the same toggle path the tray uses.
        hide(&app);
        let _ = wait_visible(false, 1500);
        toggle_on_main(&app);
        let shown_for_hidden_case = wait_visible(true, 2500);
        clear_section_probe();
        std::thread::sleep(Duration::from_millis(120));
        click_settings_entry();
        let revealed = wait_main_visible(true, 4000);
        let section_from_hidden = wait_main_fragment("settings-section=tray", 4000);
        let panel_gone_hidden = wait_visible(false, 2500);
        checks.push((
            "hidden-main-window-lands-on-the-tray-section",
            hidden_first && shown_for_hidden_case && revealed && section_from_hidden && panel_gone_hidden,
            format!(
                "hidden_first={hidden_first} panel_shown={shown_for_hidden_case} revealed={revealed} panel_gone={panel_gone_hidden} fragment={:?}",
                main_fragment()
            ),
        ));

        // Leave the shell in its normal session state for later scenarios.
        set_pinned(&app, false);
        SELFTEST_IGNORE_FOCUS_LOSS.store(false, std::sync::atomic::Ordering::SeqCst);
        for (name, ok, detail) in &checks {
            if *ok {
                log::info!("[selftest][quick-panel-settings] PASS {name} {detail}");
            } else {
                log::error!("[selftest][quick-panel-settings] FAIL {name} {detail}");
            }
        }
        let passed = checks.iter().filter(|(_, ok, _)| *ok).count();
        let failed = checks.len() - passed;
        log::info!("[selftest][quick-panel-settings] DONE passed={passed} failed={failed}");
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::i18n::Locale;
    use crate::shell::window::PanelOrigin;

    /// Source text with normalized line endings, so assertions over the shipped
    /// code behave the same on a CRLF checkout
    fn source_text(text: &'static str) -> String {
        text.replace("\r\n", "\n")
    }

    fn url(raw: &str) -> tauri::Url {
        tauri::Url::parse(raw).expect("test url")
    }

    /// Selftest observations read page state from the URL fragment, but wry
    /// 0.57's URL getter unwraps a nil `WKWebView.URL()` on the main thread and
    /// tao stops the event loop on any main-thread panic. A window that has not
    /// attached a URL yet would therefore kill the process instead of failing
    /// one check, which is exactly what made the settings scenario flaky. Every
    /// selftest must ask the page for `location.href` instead.
    #[test]
    fn selftests_never_read_the_native_url_getter() {
        let source = source_text(include_str!("quick_panel.rs"));
        for entry in [
            "fn run_selftest",
            "fn run_pin_selftest",
            "fn run_settings_selftest",
        ] {
            let start = source
                .find(entry)
                .unwrap_or_else(|| panic!("{entry} must exist in quick_panel.rs"));
            let rest = &source[start..];
            let end = rest.find("\n}\n").unwrap_or(rest.len());
            let body = &rest[..end];
            assert!(
                !body.contains(".url()"),
                "{entry} must not call the native URL getter"
            );
        }
    }

    /// The page reports its own URL, so the fragment has to be parsed from the
    /// reported href rather than from a native URL object.
    #[test]
    fn page_fragment_comes_from_the_reported_href() {
        assert_eq!(
            fragment_from_href("http://127.0.0.1:20128/quick-panel#state=ready"),
            "state=ready"
        );
        assert_eq!(
            fragment_from_href("http://127.0.0.1:20128/quick-panel#settings-section=tray"),
            "settings-section=tray"
        );
        assert_eq!(fragment_from_href("http://127.0.0.1:20128/login"), "");
        assert_eq!(fragment_from_href("http://127.0.0.1:20128/quick-panel#"), "");
        assert_eq!(fragment_from_href(""), "");
        assert_eq!(fragment_from_href("not a url"), "");
    }

    /// Reading the page URL has a hard deadline so a hung renderer cannot stall
    /// a selftest thread forever.
    #[test]
    fn page_url_probe_has_a_bounded_timeout() {
        assert!(URL_PROBE_TIMEOUT >= std::time::Duration::from_millis(50));
        assert!(URL_PROBE_TIMEOUT <= std::time::Duration::from_millis(1000));
    }

    #[test]
    fn tray_rect_center_becomes_the_anchor_point() {
        let physical = tauri::Rect {
            position: tauri::Position::Physical(PhysicalPosition::new(100, 20)),
            size: tauri::Size::Physical(PhysicalSize::new(30, 10)),
        };
        assert_eq!(
            tray_rect_center(&physical),
            Some(Point { x: 115.0, y: 25.0 })
        );
        let logical = tauri::Rect {
            position: tauri::Position::Logical(tauri::LogicalPosition::new(1.0, 2.0)),
            size: tauri::Size::Logical(tauri::LogicalSize::new(3.0, 4.0)),
        };
        assert_eq!(tray_rect_center(&logical), None);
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
    fn window_spec_is_a_transparent_frame_around_the_panel_card() {
        let spec = window_spec();
        assert_eq!(spec.label, "quick-panel");
        assert_eq!(spec.content_width, 420.0);
        assert_eq!(spec.content_height, placement::PANEL_DEFAULT_HEIGHT);
        assert_eq!(spec.max_content_height, 680.0);
        assert_eq!(spec.shadow_margin, 24.0);
        assert!(spec.transparent, "the card shadow needs a transparent surface");
        assert_eq!(spec.width, spec.content_width + 2.0 * spec.shadow_margin);
        assert_eq!(spec.initial_height, spec.content_height + 2.0 * spec.shadow_margin);
        assert_eq!(spec.max_height, spec.max_content_height + 2.0 * spec.shadow_margin);
        assert!(spec.initial_height <= spec.max_height);
        assert!(spec.skip_taskbar, "the quick panel must not create a taskbar entry");
        assert!(!spec.resizable);
        assert!(!spec.decorations);
        assert!(!spec.visible_on_create);
    }

    /// The page paints the card shadow inside the transparent inset, so the
    /// native window shadow has to stay off: the windowing layer enables one on
    /// every window by default and it would double the card shadow outside the
    /// inset. The builder call reads the flag, so asserting the flag and the
    /// source call together keeps the surface configured.
    #[test]
    fn the_transparent_surface_switches_off_the_native_window_shadow() {
        let flags = surface_flags();
        assert!(
            !flags.native_shadow,
            "the page must paint the only card shadow"
        );
        let source = source_text(include_str!("quick_panel.rs"));
        let code = source.split("#[cfg(test)]").next().unwrap();
        let builder = code
            .split("fn ensure_window")
            .nth(1)
            .expect("ensure_window must exist in quick_panel.rs");
        assert!(
            builder.contains(".shadow(flags.native_shadow)"),
            "the window builder must apply the native shadow flag: {builder}"
        );
    }

    /// Windows keeps an opaque redirect surface for a transparent window until
    /// the webview paints its first frame, which flashes white. The flag is only
    /// true on Windows and its builder call stays behind a Windows gate, so
    /// every other target keeps its normal surface.
    #[test]
    fn windows_transparent_path_skips_the_redirection_bitmap() {
        assert_eq!(
            surface_flags().no_redirection_bitmap,
            cfg!(windows),
            "only Windows needs WS_EX_NOREDIRECTIONBITMAP"
        );
        let source = source_text(include_str!("quick_panel.rs"));
        let code = source.split("#[cfg(test)]").next().unwrap();
        let builder = code
            .split("fn ensure_window")
            .nth(1)
            .expect("ensure_window must exist in quick_panel.rs");
        let gate = builder
            .find("#[cfg(windows)]")
            .expect("the redirection bitmap call must stay Windows gated");
        let call = builder
            .find("no_redirection_bitmap(flags.no_redirection_bitmap)")
            .expect("the Windows transparent path must skip the redirection bitmap");
        assert!(
            call > gate,
            "the redirection bitmap call must follow its Windows gate"
        );
    }

    /// The selftest reads the card cap and the window/card conversion from the
    /// placement module. Restating the arithmetic here is what made the asserted
    /// cap disagree with the runtime one.
    #[test]
    fn selftest_reads_the_shared_window_geometry() {
        let source = source_text(include_str!("quick_panel.rs"));
        let code = source.split("#[cfg(test)]").next().unwrap();
        let start = code
            .find("fn run_pin_selftest")
            .expect("run_pin_selftest must exist in quick_panel.rs");
        let rest = &code[start..];
        let end = rest.find("\n}\n").unwrap_or(rest.len());
        let body = &rest[..end];
        assert!(body.contains("placement::max_content_height("));
        assert!(body.contains("placement::window_height_for_content("));
        assert!(body.contains("placement::content_extent("));
        assert!(
            !body.contains("2.0 * placement::PANEL_SHADOW_MARGIN"),
            "the selftest must not repeat the window/card arithmetic"
        );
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
        let main = source_text(include_str!("../../src/main.rs"));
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
        // Seven narrow panel permissions, the read-only local quota snapshot and
        // the three anomaly-notification commands (read preference, ask for the
        // OS permission, report one observation)
        assert_eq!(block.matches(".permission(").count(), 11, "the panel permission set is a closed list");
        for allowed in [
            "\"allow-quick-panel-hide\"",
            "\"allow-quick-panel-open-main\"",
            "\"allow-quick-panel-tray-defaults\"",
            "\"allow-quick-panel-pin-state\"",
            "\"allow-quick-panel-set-pinned\"",
            "\"allow-quick-panel-start-drag\"",
            "\"allow-quick-panel-set-content-height\"",
            "\"allow-local-agent-quota-snapshot\"",
            "\"allow-quick-panel-notify-preference\"",
            "\"allow-quick-panel-notify-request-permission\"",
            "\"allow-quick-panel-notify-alert\"",
        ] {
            assert!(block.contains(allowed), "quick panel needs {allowed}");
        }
        for forbidden in [
            "allow-shell-get-settings",
            "allow-shell-set-settings",
            "allow-shell-check-update",
            "core:default",
            "allow-shell-context-menu",
            "allow-local-agent-checkin",
            "allow-local-agent-consume-codex-reset-credit",
            "allow-local-agent-workbuddy-oauth-start",
            "allow-local-agent-minimax-oauth-start",
            "\"allow-local-agent-quota\"",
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
        for command in [
            "quick_panel_hide",
            "quick_panel_open_main",
            "quick_panel_tray_defaults",
            "quick_panel_pin_state",
            "quick_panel_set_pinned",
            "quick_panel_start_drag",
            "quick_panel_set_content_height",
        ] {
            assert!(build.contains(&format!("\"{command}\"")), "build.rs must declare {command}");
            assert!(main.contains(&format!("shell::quick_panel::{command}")), "handler must register {command}");
        }
        assert!(main.contains("add_quick_panel_capability(handle, port)"));
        assert!(main.contains("handle.manage(panel_guard)"));
    }

    #[test]
    fn run_event_routes_quick_panel_focus_loss_and_close() {
        let shell_mod = include_str!("mod.rs");
        assert!(shell_mod.contains("WindowEvent::Focused(false)"));
        assert!(shell_mod.contains("quick_panel::on_focus_lost"));
        assert!(shell_mod.contains("quick_panel::on_close_requested"));
        assert!(shell_mod.contains("WindowEvent::Moved(position)"));
        assert!(shell_mod.contains("quick_panel::on_window_moved"));
        assert!(shell_mod.contains("quick_panel::on_scale_factor_changed"));
        assert!(shell_mod.contains("quick_panel::init(app)"));
    }

    #[test]
    fn tray_defaults_follow_the_shell_settings() {
        let mut settings = crate::settings::ShellSettings::default();
        assert_eq!(
            tray_defaults_value(&settings),
            serde_json::json!({
                "source": "gateway",
                "period": "day",
                "autoRefresh": true,
                "refreshInterval": "30s",
                "defaultPage": "overview",
                "rememberPage": false,
            })
        );
        settings.tray_usage_source = "local".into();
        settings.tray_usage_period = "month".into();
        settings.quick_panel_auto_refresh = false;
        settings.quick_panel_refresh_interval = "15s".into();
        settings.quick_panel_default_page = "quota".into();
        settings.quick_panel_remember_page = true;
        assert_eq!(
            tray_defaults_value(&settings),
            serde_json::json!({
                "source": "local",
                "period": "month",
                "autoRefresh": false,
                "refreshInterval": "15s",
                "defaultPage": "quota",
                "rememberPage": true,
            })
        );
    }

    #[test]
    fn panel_preferences_come_from_the_shell_settings_file() {
        // The read-only command must serve the same values the main window
        // wrote, without exposing any other shell setting
        let dir = std::env::temp_dir().join(format!("orlaya-qp-prefs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(
            crate::settings::settings_path(&dir),
            serde_json::json!({
                "quickPanelAutoRefresh": false,
                "quickPanelRefreshInterval": "15s",
                "quickPanelDefaultPage": "routing",
                "quickPanelRememberPage": true,
                "closeAction": "quit",
            })
            .to_string(),
        )
        .expect("write settings");

        let settings = crate::settings::read(&dir);
        assert!(!settings.quick_panel_auto_refresh);
        assert_eq!(settings.quick_panel_refresh_interval, "15s");
        assert_eq!(settings.quick_panel_default_page, "routing");
        assert!(settings.quick_panel_remember_page);

        let value = tray_defaults_value(&settings);
        assert_eq!(value["autoRefresh"], serde_json::json!(false));
        assert_eq!(value["refreshInterval"], serde_json::json!("15s"));
        assert_eq!(value["defaultPage"], serde_json::json!("routing"));
        assert_eq!(value["rememberPage"], serde_json::json!(true));
        assert!(value.get("closeAction").is_none(), "no unrelated setting leaks");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn panel_preferences_fall_back_to_defaults_for_unusable_values() {
        // The shell settings normalize already replaces an absent, wrongly typed
        // or out-of-range value; the panel answer must show those defaults
        let dir = std::env::temp_dir().join(format!("orlaya-qp-prefs-bad-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(
            crate::settings::settings_path(&dir),
            serde_json::json!({
                "quickPanelAutoRefresh": "yes",
                "quickPanelRefreshInterval": "45s",
                "quickPanelDefaultPage": "settings",
                "quickPanelRememberPage": 1,
            })
            .to_string(),
        )
        .expect("write settings");

        let value = tray_defaults_value(&crate::settings::read(&dir));
        assert_eq!(value["autoRefresh"], serde_json::json!(true));
        assert_eq!(value["refreshInterval"], serde_json::json!("30s"));
        assert_eq!(value["defaultPage"], serde_json::json!("overview"));
        assert_eq!(value["rememberPage"], serde_json::json!(false));
        let _ = std::fs::remove_dir_all(&dir);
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

    /// The quick panel settings entry must land on the dedicated tray section.
    ///
    /// A bare `open_settings(app, None)` would open the modal on whatever
    /// section the user last visited, which hides the tray controls the panel
    /// is pointing at. The section string is a contract shared with
    /// `ShellSettingsModal::SECTIONS`, so it is guarded here as source text.
    #[test]
    fn quick_panel_settings_entry_targets_the_tray_section() {
        let full = source_text(include_str!("quick_panel.rs"));
        let code = full.split("#[cfg(test)]").next().unwrap();
        let start = code.find("pub(super) fn open_main(").expect("open_main definition");
        let block = &code[start..];
        let end = block.find("\n}\n").expect("end of open_main");
        let body = &block[..end];
        assert!(
            body.contains("open_settings(app, Some(QUICK_PANEL_SETTINGS_SECTION))"),
            "the quick panel settings entry must open the tray section: {body}"
        );
        assert!(
            !body.contains("open_settings(app, None)"),
            "the quick panel settings entry must not open the default section"
        );
        assert_eq!(
            QUICK_PANEL_SETTINGS_SECTION, "tray",
            "the section name is a contract with the settings modal"
        );
        // An unpinned panel collapses on the hand-off; a pinned one stays.
        assert!(
            body.contains("if !is_pinned(app)"),
            "only an unpinned panel may collapse when settings opens: {body}"
        );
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
