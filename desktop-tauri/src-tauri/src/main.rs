//! Orlaya 桌面壳层入口（Tauri v2）。
//!
//! 启动序列（每一步都刻意可观测）：
//!   1. 生成**本次启动的随机**面板守卫令牌（`guard.rs`）
//!   2. Find an available port and start the Node.js gateway sidecar (`gateway.rs`)
//!   3. 窗口先指向本地兜底页并**隐藏**（不闪白屏、不显示加载失败）
//!   4. 后台线程等网关就绪 → `navigate` 到面板 → `show`
//!   5. `RunEvent::Exit` → kill 网关子进程（孤儿回收，见 `gateway.rs` 顶部注释）
//!
//! 开发期捷径：设 `ORLAYA_PANEL_URL` 可跳过 sidecar 直接指向已在运行的网关实例。

// Windows release 版**必须**是 GUI 子系统。缺了这句，链接出来的 exe 带「控制台」子系统标记，
// 用户双击 / 装完启动时 Windows 会额外分配一个 CMD 窗口（标题就是 exe 全路径，内容是本文件
// 日志实现打到 stderr 的壳层日志）——即用户实测的「运行时会多出一个 CMD 窗口」。
// 用 `not(debug_assertions)` 门控（Tauri 官方模板同款）：debug 构建（`tauri dev`、
// `verify-shell.mjs` 起的 target/debug/Orlaya）保持控制台子系统，日志照旧在终端里可见。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod gateway;
mod guard;
mod legacy_cleanup;
mod local_agent_quota;
mod settings;
mod shell;
mod shortcut_spec;
mod speedtest;
mod updater;

use tauri::ipc::CapabilityBuilder;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

use gateway::Gateway;
use guard::PanelGuard;

/// 给面板（**远端 origin**）按**实际端口**动态加 capability。
///
/// 为什么不能写死在配置文件里：`pickPort` 扫完 50 个端口后会回落 **OS 临时端口**
/// （`desktop/main.js:151-159`），端口无上界——写死 20128 的话，一旦漂移，更新通道与设置读写
/// 会被 ACL 拒绝，而且**不报错到面板**（表现为功能无声消失）。
///
/// 依据（tag tauri-v2.12.1）：`Manager::add_capability`（`tauri/src/lib.rs:840-848`，
/// `dynamic-acl` feature，默认开启）；远端匹配走 IPC 请求的 `Origin` 头
/// （`tauri/src/ipc/authority.rs:462-479`）。详见 `capabilities/README.md`。
fn add_remote_panel_capability(app: &tauri::AppHandle, port: u16) -> tauri::Result<()> {
    app.add_capability(
        CapabilityBuilder::new("remote-panel")
            // 只对远端 origin 生效。不加这句会连带把 Local 也授出去
            // （resolved.rs:280 的 `if capability.local { contexts.push(Local) }`）
            .local(false)
            .window("main")
            .remote(format!("http://127.0.0.1:{port}"))
            // 事件：面板只订阅（更新 4 个事件 + shell:open-settings），unlisten 也要放行
            .permission("core:event:allow-listen")
            .permission("core:event:allow-unlisten")
            // 更新器 5 条
            .permission("allow-shell-check-update")
            .permission("allow-shell-download-update")
            .permission("allow-shell-cancel-download")
            .permission("allow-shell-install-update")
            .permission("allow-shell-ignore-version")
            // shell commands: 4
            .permission("allow-shell-get-settings")
            .permission("allow-shell-set-settings")
            .permission("allow-shell-context-menu")
            .permission("allow-tray-usage-refresh")
            // speedtest 2 条
            .permission("allow-speedtest-run")
            .permission("allow-speedtest-abort")
            .permission("allow-local-agent-quota-snapshot")
            .permission("allow-local-agent-quota")
            .permission("allow-local-agent-checkin")
            .permission("allow-local-agent-consume-codex-reset-credit")
            .permission("allow-local-agent-workbuddy-oauth-start")
            .permission("allow-local-agent-workbuddy-oauth-poll")
            .permission("allow-local-agent-workbuddy-oauth-status")
            .permission("allow-local-agent-workbuddy-oauth-disconnect")
            .permission("allow-local-agent-workbuddy-set-mode")
            .permission("allow-local-agent-minimax-oauth-start")
            .permission("allow-local-agent-minimax-oauth-poll")
            .permission("allow-local-agent-minimax-oauth-status")
            .permission("allow-local-agent-minimax-oauth-disconnect")
            .permission("allow-local-agent-minimax-set-mode"),
    )
}

/// Capability of the restricted quick panel window.
///
/// The quick panel is a remote-origin page just like the main window, but it
/// receives only eight narrow commands: hide, hand off to the main window,
/// read the tray data source and period, read or change the session pin, start
/// a pinned drag, report content height and read the read-only local-agent
/// quota snapshot. They are bound to the quick-panel window label and to the
/// actual gateway port of this launch; no settings, updater, speedtest,
/// check-in or context-menu command is reachable from it.
fn add_quick_panel_capability(app: &tauri::AppHandle, port: u16) -> tauri::Result<()> {
    app.add_capability(
        CapabilityBuilder::new("quick-panel")
            .local(false)
            .window(shell::quick_panel::QUICK_PANEL_WINDOW)
            .remote(format!("http://127.0.0.1:{port}"))
            .permission("allow-quick-panel-hide")
            .permission("allow-quick-panel-open-main")
            .permission("allow-quick-panel-tray-defaults")
            .permission("allow-local-agent-quota-snapshot")
            .permission("allow-quick-panel-pin-state")
            .permission("allow-quick-panel-set-pinned")
            .permission("allow-quick-panel-start-drag")
            .permission("allow-quick-panel-set-content-height")
            .permission("allow-quick-panel-notify-preference")
            .permission("allow-quick-panel-notify-request-permission")
            .permission("allow-quick-panel-notify-alert"),
    )
}

/// 壳层日志：不引第三方日志后端，`log` 门面 + 这里的极简实现直接打 stderr。
struct StderrLogger;

impl log::Log for StderrLogger {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        eprintln!("[Orlaya] {} {}", record.level(), record.args());
    }
    fn flush(&self) {}
}

static LOGGER: StderrLogger = StderrLogger;

fn main() {
    let _ = log::set_logger(&LOGGER);
    log::set_max_level(log::LevelFilter::Info);

    tauri::Builder::default()
        // single-instance 必须最先注册（Tauri 文档要求），回调里聚焦已有窗口
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            shell::on_second_instance(app, argv, cwd)
        }))
        // 开机自启：macOS 走 LaunchAgent；--from-autostart 用于复刻 Electron 的 openAsHidden
        // 语义（插件本身没有「隐藏启动」开关，只能自己解析 argv）
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--from-autostart"]),
        ))
        .plugin(tauri_plugin_shell::init())
        // Global shortcut: the handler is attached per registration
        // (`shell::shortcut`), so the plugin is built with no shortcuts and no
        // global handler - a global handler would also fire for combinations
        // the user never bound.
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        // 原生对话框：供 shell 的「检查更新…」结果提示（updater 保持无 UI）
        .plugin(tauri_plugin_dialog::init())
        // System notifications for the quick panel anomaly alerts. The plugin
        // owns the per-platform API; the shell decides *what* to send and
        // whether the permission allows it (see shell::notify).
        .plugin(tauri_plugin_notification::init())
        // ⚠️ 全应用**只能有一处** invoke_handler：tauri-2.12.1/src/app.rs:1727 是
        // `self.invoke_handler = Box::new(..)`（**覆盖式**）——shell 与 updater 各调一次，
        // 后一个会把前一批命令整批静默丢掉（面板只看到 Command not found）。因此在这里合并。
        .invoke_handler(tauri::generate_handler![
            // ⚠️ 必须写**命令定义所在的模块**路径（x::commands::y），不能写 re-export 路径（x::y）。
            // 依据：tauri-macros-2.7.1/src/command/handler.rs:163-171 会把路径最后一段换成
            // __cmd__<name>，而伴生宏定义在命令所在模块里。实测：定义处路径通过，re-export 报 E0433。
            shell::commands::shell_get_settings,
            shell::commands::shell_set_settings,
            shell::commands::shell_context_menu,
            shell::commands::tray_usage_refresh,
            shell::quick_panel::quick_panel_hide,
            shell::quick_panel::quick_panel_open_main,
            shell::quick_panel::quick_panel_tray_defaults,
            shell::quick_panel::quick_panel_pin_state,
            shell::quick_panel::quick_panel_set_pinned,
            shell::quick_panel::quick_panel_start_drag,
            shell::quick_panel::quick_panel_set_content_height,
            shell::notify::quick_panel_notify_preference,
            shell::notify::quick_panel_notify_request_permission,
            shell::notify::quick_panel_notify_alert,
            updater::commands::shell_check_update,
            updater::commands::shell_download_update,
            updater::commands::shell_cancel_download,
            updater::commands::shell_install_update,
            updater::commands::shell_ignore_version,
            speedtest::commands::speedtest_run,
            speedtest::commands::speedtest_abort,
            local_agent_quota::commands::local_agent_quota_snapshot,
            local_agent_quota::commands::local_agent_quota,
            local_agent_quota::commands::local_agent_checkin,
            local_agent_quota::commands::local_agent_consume_codex_reset_credit,
            local_agent_quota::commands::local_agent_workbuddy_oauth_start,
            local_agent_quota::commands::local_agent_workbuddy_oauth_poll,
            local_agent_quota::commands::local_agent_workbuddy_oauth_status,
            local_agent_quota::commands::local_agent_workbuddy_oauth_disconnect,
            local_agent_quota::commands::local_agent_workbuddy_set_mode,
            local_agent_quota::commands::local_agent_minimax_oauth_start,
            local_agent_quota::commands::local_agent_minimax_oauth_poll,
            local_agent_quota::commands::local_agent_minimax_oauth_status,
            local_agent_quota::commands::local_agent_minimax_oauth_disconnect,
            local_agent_quota::commands::local_agent_minimax_set_mode,
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // Remove Tunnel/Tailscale leftovers from older builds before any gateway starts.
            if let Err(e) = legacy_cleanup::run(&handle) {
                log::warn!("旧版 Tunnel/Tailscale 残留清理失败（忽略）：{e}");
            }

            // 开发期捷径：直接指向已有网关，不拉 sidecar。
            // Only effective in debug builds: a release build that honoured
            // this variable would let anyone who can influence the process
            // environment point the window at their own origin - and pick up
            // the remote capability for it (IPC wide open on a loopback port).
            let panel_url_override = if cfg!(debug_assertions) {
                std::env::var("ORLAYA_PANEL_URL").ok()
            } else {
                None
            };
            if let Some(url) = panel_url_override {
                let parsed: tauri::Url = url
                    .parse()
                    .map_err(|e| format!("ORLAYA_PANEL_URL 不是合法 URL（{url}）：{e}"))?;
                log::info!("跳过 sidecar，直接指向 {parsed}");
                // dev 捷径同样要加远端 capability，否则面板在 dev 下 IPC 全被拒
                if let Some(p) = parsed.port() {
                    add_remote_panel_capability(&handle, p)?;
                }
                let panel_port = parsed.port().unwrap_or(80);
                let panel_origin =
                    shell::PanelOrigin::new(parsed.host_str().unwrap_or("127.0.0.1"), panel_port);
                WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed))
                    .title("Orlaya")
                    .inner_size(1360.0, 900.0)
                    .min_inner_size(900.0, 600.0)
                    // 面板桥：window.orlayaShell（shell 与 updater 各注入一份，靠 Object.assign 合并）
                    // 应用语言在这里就烘进脚本：dev 捷径下 `shell::init` 没跑、
                    // `ShellState` 不存在，所以要读**即时判定**而非缓存。
                    .initialization_script(shell::shim_script(shell::app_locale_now(&handle)))
                    .initialization_script(updater::shim_js())
                    // 下载处理器：不挂的话 WKWebView 会**静默取消**下载 —— 面板「导出配置」
                    // 会变成"界面提示成功、文件不存在"。详见 shell::window::download_handler。
                    .on_download(shell::download_handler())
                    // 新窗口处理器：不挂的话 `target="_blank"` 外链**点击毫无反应**
                    // （wry 默认 SetHandled(true) 却不建窗）。详见 shell::window::new_window_handler。
                    .on_new_window(shell::new_window_handler(
                        handle.clone(),
                        panel_origin.clone(),
                    ))
                    // Navigation allow-list: the guard token rides in the UA,
                    // so the window must not navigate outside the panel origin.
                    .on_navigation(shell::navigation_policy(panel_origin))
                    .build()
                    .map_err(|e| e.to_string())?;
                return Ok(());
            }

            // wave 2 的模块入口：都不得阻塞启动
            shell::init(&handle)?;
            updater::init(&handle)?;

            if let Err(e) = start_gateway_and_window(&handle) {
                log::error!("启动网关/窗口失败：{e}");
                handle.exit(1);
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("构建 Orlaya 失败")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(gw) = app.try_state::<Gateway>() {
                    gw.kill();
                }
            }
        });

    /// Starts the gateway and the main window.
    ///
    /// Kept as a separate function so the startup sequence has a single error-handling path.
    fn start_gateway_and_window(handle: &tauri::AppHandle) -> Result<(), String> {
        let panel_guard = PanelGuard::generate();
        let gw = gateway::spawn(handle, &panel_guard)?;
        let port = gw.port;
        // 必须在窗口 build() 之前加：面板是远端 origin，权限按实际端口给
        add_remote_panel_capability(handle, port).map_err(|e| e.to_string())?;
        // The restricted quick panel capability is bound to the same actual port.
        add_quick_panel_capability(handle, port).map_err(|e| e.to_string())?;
        let pid = gw.pid();
        handle.manage(gw);
        // The quick panel is created on demand and needs the same per-launch
        // guard user agent as the main window; keep the guard in managed state.
        let ua_for_window = panel_guard.user_agent();
        handle.manage(panel_guard);
        log::info!("网关 pid={pid:?} port={port}");

        let panel_origin = shell::PanelOrigin::loopback(port);
        let window =
            WebviewWindowBuilder::new(handle, "main", WebviewUrl::App("index.html".into()))
                .title("Orlaya")
                .inner_size(1360.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .visible(false)
                // 守卫令牌经 UA 覆盖该窗口的所有请求（导航、子资源、fetch）
                .user_agent(&ua_for_window)
                // 面板桥：与上面那条捷径**必须都挂**，漏一个「软件更新」整段就从 UI 消失
                // 语言用**缓存值**（`shell::init` 已跑过，判定结果就在 ShellState 里）。
                .initialization_script(shell::shim_script(shell::locale(handle)))
                .initialization_script(updater::shim_js())
                // 下载处理器：同上，两个窗口都要挂
                .on_download(shell::download_handler())
                // 新窗口处理器：同上，两个窗口都要挂（漏一个，dev 捷径下外链就又是「点了没反应」）
                .on_new_window(shell::new_window_handler(
                    handle.clone(),
                    panel_origin.clone(),
                ))
                // Navigation allow-list: every navigation outside the panel
                // origin is rejected (the guard token rides in the UA).
                .on_navigation(shell::navigation_policy(panel_origin))
                .build()
                .map_err(|e| e.to_string())?;

        // 等就绪 → 导航到面板 → 显示。放在后台线程，别卡事件循环。
        let ua = ua_for_window;
        std::thread::spawn(move || {
            if gateway::wait_ready(port, &ua) {
                let panel: tauri::Url = format!("http://127.0.0.1:{port}")
                    .parse()
                    .expect("panel url");
                if let Err(e) = window.navigate(panel) {
                    log::error!("导航到面板失败：{e}");
                }
                // 开机自启时只驻留托盘，不弹窗（对齐 Electron 的 openAsHidden 语义）
                if shell::opened_at_login() {
                    log::info!("开机自启：窗口保持隐藏，驻留托盘");
                } else if let Err(e) = window.show() {
                    log::error!("显示窗口失败：{e}");
                }
            } else {
                // 就绪失败也要让用户看到东西，否则是「点了没反应」——比错误页更糟。
                log::error!("网关未就绪，仍显示兜底页");
                let _ = window.show();
            }
        });

        Ok(())
    }
}
