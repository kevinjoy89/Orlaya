//! 壳层 IPC：设置读写 + 右键菜单。
//!
//! ## 与 `desktop/preload.js` 的对应
//!
//! Electron 版的面板桥是 `preload.js:10-25` 的 `window.orlayaShell`；Tauri 版用一份
//! 注入脚本（`shell/shim.js`，由 main.rs 挂到建窗处）复刻同一组方法名。命令名刻意
//! 对齐 Electron 的 IPC 通道名（`shell:get-settings` → `shell_get_settings`）：
//!   - `shell_get_settings`  ↔ `preload.js:12` / `main.js:679-684`
//!   - `shell_set_settings`  ↔ `preload.js:14-15` / `main.js:686-698`
//!   - `shell_context_menu`  ↔ `main.js:521-545`（Tauri 没有 context-menu 事件，见 `menus.rs`）
//!
//! ⚠️ **远端 origin 的命令必须进 capability**：面板是 `http://127.0.0.1:<port>`（远端 origin），
//! 而 `tauri-2.12.1/src/webview/mod.rs:2066-2073` 的注释原文写明：远端 origin 的 IPC
//! **一律走 ACL 检查**，且 `allow-$command` 只有在 `build.rs` 的 `AppManifest::commands()`
//! 里声明过才会生成。两个命令已在 build.rs；`shell_context_menu` **待 Lead 补声明**。

use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use tauri_plugin_autostart::ManagerExt;

use super::{window, ShellState};

/// 设置读取：`{...shell-settings.json, launchAtLogin, appVersion}`
/// （对齐 `main.js:679-684`；开机自启的真相源是系统登录项，不存文件）。
#[tauri::command]
pub async fn shell_get_settings(app: AppHandle) -> Result<Value, String> {
    settings_payload(&app)
}

/// The settings keys the panel may write.
///
/// `lastCheckAt` / `lastCheckResult` are the **updater's cache**, written by
/// the shell itself. Letting the renderer write those two keys would let it
/// replace the update result with an object it crafted (download URL, asset
/// file name), and the updater would then write the downloaded bytes to an
/// arbitrary path and hand them to the system to open - arbitrary file write
/// plus arbitrary file execution. The writable keys therefore have to be an
/// explicit allow-list, not "everything except the updater cache".
const WRITABLE_SETTING_KEYS: &[&str] = &[
    "closeAction",
    "checkUpdates",
    "ignoredVersion",
    "locale",
    "trayUsageEnabled",
    "trayUsagePeriod",
    "trayUsageInterval",
    "trayUsageSource",
    "trayMetric",
    "agentUsageEnabled",
    "trayLeftClickAction",
    "quickPanelDefaultPage",
    "quickPanelRememberPage",
    "quickPanelAutoRefresh",
    "quickPanelRefreshInterval",
    "quickPanelShortcut",
    // The notification switch is a user preference. The prompt record
    // (`quickPanelNotifyPermissionAsked`) is deliberately absent: only the
    // shell knows whether it has shown the OS permission prompt.
    "quickPanelNotifications",
];

/// Whether the panel may write this settings key.
///
/// Exposed so the contract tests can assert both directions of the allow-list
/// without duplicating it.
///
/// @param key Settings key the panel wants to write
/// @return True when the key is renderer-writable
pub fn is_writable_setting_key(key: &str) -> bool {
    WRITABLE_SETTING_KEYS.contains(&key)
}

/// 设置写入：`launchAtLogin` 写系统登录项，其余键写 `<dataDir>/shell-settings.json`，
/// 返回写入后的完整设置（对齐 `main.js:686-698`）。
#[tauri::command]
pub async fn shell_set_settings(
    app: AppHandle,
    key: String,
    value: Value,
) -> Result<Value, String> {
    // 先取出判据：`key` 在下面会被移进 patch，之后再比较就是借用已移动的值（E0382）。
    let is_locale = key == "locale";
    let is_tray_usage = key == "trayUsageEnabled"
        || key == "trayUsagePeriod"
        || key == "trayUsageInterval"
        || key == "trayUsageSource"
        || key == "trayMetric";
    let is_agent_usage = key == "agentUsageEnabled";
    let is_shortcut = key == "quickPanelShortcut";
    if key == "launchAtLogin" {
        set_autostart(&app, value.as_bool() == Some(true))?;
    } else if !is_writable_setting_key(&key) {
        // Unknown keys are rejected: the updater cache (lastCheckAt /
        // lastCheckResult) and friends may only be written by the shell.
        return Err(format!("Unsupported settings key: {key}"));
    } else if is_shortcut {
        // The shortcut is applied to the system before it is persisted: a
        // combination the OS refuses must not be written, otherwise the next
        // launch reads a binding that never fires and the panel shows a lie.
        let raw = value.as_str().unwrap_or_default().to_string();
        let canonical = super::shortcut::apply_setting(&app, &raw).map_err(|e| e.to_json())?;
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        let mut patch = Map::new();
        patch.insert(key, Value::String(canonical));
        crate::settings::write(&data_dir, Value::Object(patch));
    } else {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        let mut patch = Map::new();
        patch.insert(key, value);
        // 唯一实现对：`crate::settings`（Lead 持有，行为逐条对齐 desktop/settings.js）。
        crate::settings::write(&data_dir, Value::Object(patch));
    }
    // 对齐 main.js:692 的 `updateTrayMenu()`：设置变化后刷新托盘（幂等、便宜）。
    //
    // `locale` 走另一条路：它要重算**应用语言**（显式选择 > 系统语言 > 英文），
    // 再同时刷新托盘与（macOS 的）应用菜单——只刷托盘会让应用菜单停在旧语言。
    // `trayUsage*` 再走一条：立即拉一次用量（或清理显示），不等轮询兜底。
    if is_locale {
        super::set_app_locale(&app);
    } else if is_shortcut {
        // Nothing to refresh: the shortcut has no menu or tray representation.
    } else if is_tray_usage {
        super::tray_usage::reload(&app);
        super::tray::refresh(&app);
    } else if is_agent_usage {
        super::agent_usage::reload(&app);
        super::tray::refresh(&app);
    } else {
        super::tray::refresh(&app);
    }
    settings_payload(&app)
}

/// Refreshes the tray usage cache after the usage-statistics setting changes.
///
/// The frontend does not wait for the result: a failed refresh must not undo a saved setting.
#[tauri::command]
pub fn tray_usage_refresh(app: tauri::AppHandle) {
    super::tray_usage::reload_throttled(&app);
}

/// 右键菜单：由注入脚本的 DOM `contextmenu` 监听 invoke 回来，参数是
/// `{ x, y, editable, selection, url }`。
///
/// **必须是 `async fn`**：`popup_menu_at` 会阻塞到菜单关闭（见 `menus.rs::popup`），
/// 同步命令跑在主线程上会把事件循环一起卡住。
#[tauri::command]
pub async fn shell_context_menu(
    window: WebviewWindow,
    x: f64,
    y: f64,
    editable: bool,
    selection: bool,
    url: String,
) -> Result<(), String> {
    super::menus::popup_context_menu(&window, x, y, editable, selection, &url)
        .map_err(|e| format!("弹出右键菜单失败：{e}"))
}

// 命令处理器**不在这里**：`Builder::invoke_handler` 是覆盖式（`tauri-2.12.1/src/app.rs:1727`
// 的 `self.invoke_handler = Box::new(..)`），所以 shell 与 updater 的命令在 `main.rs` 里合并成
// **单一** `generate_handler!`。注意那里必须写**命令定义所在模块的真实路径**
// （`shell::commands::shell_get_settings`）：`generate_handler!` 会把路径最后一段换成伴生宏
// `__cmd__<name>`（`tauri-macros-2.7.1/src/command/handler.rs:163-171`），而伴生宏定义在本模块，
// 用 `pub use` 转出后按路径引用会报 E0433——实测过。

/// 设置载荷：文件里的 6 个已知键 + 系统登录项状态 + 应用版本。
///
/// `locale` 已在 `ShellSettings` 里（用户显式选择的语言，`null` = 未选择）；
/// 面板读它来显示当前选项，无需单独注入。
pub fn settings_payload(app: &AppHandle) -> Result<Value, String> {
    let data_dir = crate::gateway::resolve_data_dir(app)?;
    let settings = crate::settings::read(&data_dir);
    let mut value =
        serde_json::to_value(&settings).map_err(|e| format!("序列化壳层设置失败：{e}"))?;
    let Some(map) = value.as_object_mut() else {
        return Err("壳层设置序列化结果不是对象".into());
    };
    map.insert("launchAtLogin".into(), Value::Bool(autostart_enabled(app)));
    // 运行平台：托盘文字仅 macOS 生效，面板据此置灰「托盘用量」整组。
    // 描述运行环境而非用户偏好，因此只作载荷字段注入，不落盘。
    map.insert(
        "platform".into(),
        Value::String(std::env::consts::OS.to_string()),
    );
    // The binding the shell actually holds, not the one on disk. A launch that
    // could not claim the stored combination (another application took it
    // while Orlaya was closed) keeps the file untouched but must not show a
    // shortcut that never fires - the panel would then report a feature that
    // does not exist.
    if let Some(manager) = app.try_state::<super::shortcut::ShortcutManager>() {
        map.insert(
            "quickPanelShortcut".into(),
            Value::String(manager.canonical()),
        );
    }
    // Live notification permission, so the settings section can show an honest
    // "blocked" hint instead of a switch that looks on while the OS drops every
    // notification. Payload-only: the value is the OS state, not a preference.
    if let Some(state) = app.try_state::<super::notify::NotificationState>() {
        let permission = state.0.permission();
        map.insert(
            "notifyPermission".into(),
            serde_json::to_value(permission).unwrap_or(Value::Null),
        );
    }
    let app_version = app.package_info().version.to_string();
    map.insert("appVersion".into(), Value::String(app_version.clone()));
    // 陈旧「有更新」的第二道防线（第一道在 `updater::checker` 的缓存失效里）
    sanitize_stale_update(&mut value, &app_version);
    Ok(value)
}

/// 抹掉 `lastCheckResult` 里**对当前应用版本已不成立**的 `updateAvailable`。
///
/// ## 为什么需要它（与 `checker.rs` 的缓存版本失效是两道独立防线）
///
/// 用户报告的历史问题：**升级到最新版后，之前提示的"可用更新"依然留着**——
/// 面板侧栏的红点、"有新版本可用"、版本卡片一直在，**只有手动点一次「检查更新」才消失**。
///
/// - **第一道防线**（`updater::checker`）：缓存命中必须同时满足"同一应用版本"，
///   于是启动 3s 后的静默检查会重算 → 覆盖掉旧结论。这解决了**开着自动检查**的用户。
/// - **但 `checkUpdates=false` 的用户根本不触发检查**，旧结论会一直挂着。
///   而这里是设置进面板的**唯一出口**，在此判定一次适用范围，两种情况就都堵住了。
///
/// 判据与缓存侧一致：结论里的 `current` 必须等于当前运行版本；不等（或字段缺失）
/// 就说明那个"可用更新"是针对**别的版本**说的，对现在不成立 → 一律报 `false`。
///
/// 返回是否发生了修正（便于日志与测试）。
pub fn sanitize_stale_update(settings: &mut Value, app_version: &str) -> bool {
    let Some(result) = settings
        .get_mut("lastCheckResult")
        .and_then(|v| v.as_object_mut())
    else {
        return false;
    };
    let conclusion_matches = result.get("current").and_then(|v| v.as_str()) == Some(app_version);
    if conclusion_matches {
        return false;
    }
    if result.get("updateAvailable").and_then(|v| v.as_bool()) != Some(true) {
        return false; // 本来就没说"有更新"，不用动
    }
    result.insert("updateAvailable".into(), Value::Bool(false));
    true
}

/// 对齐 `main.js:1464-1470` 的 `autostartEnabled()`（读失败一律 false）。
pub fn autostart_enabled(app: &AppHandle) -> bool {
    match app.autolaunch().is_enabled() {
        Ok(enabled) => enabled,
        Err(e) => {
            log::warn!("读取开机自启状态失败：{e}");
            false
        }
    }
}

/// 对齐 `main.js:1472-1478` 的 `setAutostart()`。
///
/// `openAsHidden` 的等价物在**注册侧**：`main.rs` 注册 autostart 插件时带了
/// `--from-autostart` 参数（插件没有"隐藏启动"开关，官方示例就是标记参数法，
/// 见 API notes §3）；启动侧由 `window::opened_at_login()` 判断。
fn set_autostart(app: &AppHandle, on: bool) -> Result<(), String> {
    let manager = app.autolaunch();
    let result = if on { manager.enable() } else { manager.disable() };
    result.map_err(|e| format!("设置开机自启失败：{e}"))
}

/// 打开设置模态框（`shell:open-settings`）。
///
/// Electron 版的 4 个 `webContents.send("shell:open-settings", …)` 落点
/// （`main.js:666, 671, 1726, 1804`）在 Rust 侧收敛成这一个函数：
///   - `:671`（窗口已存在、直接发）    → 本函数的面板已加载分支；
///   - `:666`（窗口刚建，等 did-finish-load 再发）→ `pending_open` + `on_page_load` 补发；
///   - `:1726/:1804`（smoke 测的两处直接发）→ 本函数就是那个可被自动化调用的入口
///     （`pub`，不依赖菜单点击）。
///
/// payload 与 Electron 一致：有分段时 `{"section": …}`，否则 `{}`
/// （`ShellSettingsHost.js:29` 读 `event.section`）。
pub fn open_settings(app: &AppHandle, section: Option<&str>) {
    window::show_window(app);
    let payload = match section {
        Some(section) => json!({ "section": section }),
        None => json!({}),
    };
    if panel_ready(app) {
        // 这条日志是**可观测性 + 自动化断言**共用的：verify-shell.mjs 的场景
        // `open-settings:updates` 就断言它（否则这条链路在日志里完全不可见）。
        log::info!("打开设置面板：section={section:?}（面板已就绪，直接投递）");
        emit_open_settings(app, &payload);
    } else {
        // 窗口还停在兜底页（网关未就绪）或面板尚未加载完：此时发了也无人监听。
        // 记 pending，`on_page_load` 收到 Finished 时补发（等价 Electron 的
        // `webContents.once("did-finish-load", …)`）。
        log::info!("面板尚未加载完成，shell:open-settings 暂存待补发");
        if let Some(state) = app.try_state::<ShellState>() {
            *state.pending_open.lock().expect("pending lock poisoned") = Some(payload);
        }
    }
}

/// page load Finished 时补发暂存的打开设置请求（由 `mod.rs` 的插件钩子调用）。
pub fn flush_pending_open_settings(app: &AppHandle, webview_label: &str) {
    if webview_label != window::MAIN_WINDOW || !panel_ready(app) {
        return;
    }
    let pending = app
        .try_state::<ShellState>()
        .and_then(|state| state.pending_open.lock().expect("pending lock poisoned").take());
    if let Some(payload) = pending {
        log::info!("面板加载完成，补发 shell:open-settings");
        emit_open_settings(app, &payload);
    }
}

fn emit_open_settings(app: &AppHandle, payload: &Value) {
    // 只发给主窗口（Electron 版也是 `mainWindow.webContents.send`）。
    if let Err(e) = app.emit_to(
        tauri::EventTarget::webview_window(window::MAIN_WINDOW),
        "shell:open-settings",
        payload.clone(),
    ) {
        log::warn!("发送 shell:open-settings 失败：{e}");
    }
}

/// 面板是否已经加载完成：用 URL 的 host 判定（兜底页走 `tauri://localhost` /
/// `http://tauri.localhost`，只有面板才是 `127.0.0.1`）。
pub(super) fn panel_ready(app: &AppHandle) -> bool {
    window::main_window(app)
        .and_then(|w| w.url().ok())
        .and_then(|url| url.host_str().map(|h| h == "127.0.0.1" || h == "localhost"))
        .unwrap_or(false)
}

/// 菜单/托盘的「检查更新…」（对齐 `main.js:1491, 1333, 1405` → `triggerUpdateCheck(true)`，
/// 其 `source` 默认值就是 `"menu"`，见 `main.js:814`）。
///
/// 三步，顺序不能反：
///   1. `dialogs::ensure_result_listener` —— 懒注册结果监听（`init` 时窗口还不存在，见 `dialogs` 头注）；
///   2. `dialogs::mark_menu_check_pending` —— 打上"这次的结果要弹窗"的标记；
///   3. 发 `shell:check-update-requested`（**应用内部事件**，`EventTarget::app()`，
///      只发给 Rust 侧 listener）→ updater 的 `listen_for_check_requests` 接住并跑检查。
///
/// **刻意不在这里 `open_settings("updates")`**：Electron 只在用户点了对话框里的
/// 「去设置」时才打开（`main.js:864-866`）。原先没有对话框时这里临时开了面板，
/// 现在改由 `dialogs::show` 的按钮回调负责。
pub fn request_update_check(app: &AppHandle) {
    super::dialogs::ensure_result_listener(app);
    super::dialogs::mark_menu_check_pending(app);
    if let Err(e) = app.emit_to(
        tauri::EventTarget::app(),
        "shell:check-update-requested",
        json!({ "force": true }),
    ) {
        log::warn!("发送 shell:check-update-requested 失败：{e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Every persisted shell setting must be reachable from the panel except
    /// the updater cache, which only the shell may write.
    ///
    /// This keeps `WRITABLE_SETTING_KEYS` in sync with `ShellSettings`: adding
    /// a key to the struct without adding it here would silently make the new
    /// setting read-only from the UI, and adding a key here that the struct
    /// drops would be a setting the panel writes but never reads back.
    #[test]
    fn writable_keys_cover_every_persisted_setting_except_the_updater_cache() {
        let value = serde_json::to_value(crate::settings::ShellSettings::default()).unwrap();
        let persisted: Vec<&str> = value
            .as_object()
            .expect("settings serialize to an object")
            .keys()
            .map(String::as_str)
            .collect();
        // The updater cache is shell-owned; the notification prompt record is
        // shell state too, because only the shell knows whether it prompted
        let shell_only = [
            "lastCheckAt",
            "lastCheckResult",
            "quickPanelNotifyPermissionAsked",
        ];
        for key in &persisted {
            if shell_only.contains(key) {
                assert!(
                    !WRITABLE_SETTING_KEYS.contains(key),
                    "{key} is the updater cache and must stay shell-only"
                );
                continue;
            }
            assert!(
                WRITABLE_SETTING_KEYS.contains(key),
                "{key} is persisted but not writable from the panel"
            );
        }
        for key in WRITABLE_SETTING_KEYS {
            assert!(
                persisted.contains(key),
                "{key} is writable but not part of ShellSettings"
            );
        }
    }

    /// The quick panel and tray settings this change adds must all be writable,
    /// otherwise the settings UI could display them but never save them.
    #[test]
    fn tray_and_quick_panel_keys_are_writable() {
        for key in [
            "trayLeftClickAction",
            "quickPanelDefaultPage",
            "quickPanelRememberPage",
            "quickPanelAutoRefresh",
            "quickPanelRefreshInterval",
        ] {
            assert!(
                WRITABLE_SETTING_KEYS.contains(&key),
                "{key} must be writable from the panel"
            );
        }
    }

    /// ★ 显示层防线：关闭自动检查的用户也要能看到旧结论失效。
    #[test]
    fn stale_update_claim_is_cleared() {
        let mut v = json!({
            "lastCheckResult": { "current": "0.3.7", "latest": "0.4.0", "updateAvailable": true }
        });
        assert!(
            sanitize_stale_update(&mut v, "0.4.0"),
            "结论是在 0.3.7 上得出的，对 0.4.0 不成立，应当被修正"
        );
        assert_eq!(v["lastCheckResult"]["updateAvailable"], json!(false));
        // 只动这一个字段：其余信息仍保留给面板显示"上次检查"用
        assert_eq!(v["lastCheckResult"]["latest"], json!("0.4.0"));
        assert_eq!(v["lastCheckResult"]["current"], json!("0.3.7"));
    }

    #[test]
    fn matching_version_is_left_untouched() {
        let mut v = json!({
            "lastCheckResult": { "current": "0.3.7", "latest": "0.4.0", "updateAvailable": true }
        });
        assert!(!sanitize_stale_update(&mut v, "0.3.7"));
        assert_eq!(
            v["lastCheckResult"]["updateAvailable"],
            json!(true),
            "同版本下的「有更新」是真的，绝不能抹掉"
        );
    }

    #[test]
    fn missing_or_unrelated_payloads_are_safe() {
        // 没有 lastCheckResult
        let mut a = json!({ "closeAction": "dock" });
        assert!(!sanitize_stale_update(&mut a, "0.4.0"));
        // 结论里缺 current（旧格式/手改）：宁可不改，也不误报有更新
        let mut b = json!({ "lastCheckResult": { "latest": "0.4.0", "updateAvailable": true } });
        assert!(sanitize_stale_update(&mut b, "0.4.0"));
        assert_eq!(b["lastCheckResult"]["updateAvailable"], json!(false));
        // 本来就没说有更新 → 无需改动（也不该报告"修正了"）
        let mut c = json!({ "lastCheckResult": { "current": "0.3.7", "updateAvailable": false } });
        assert!(!sanitize_stale_update(&mut c, "0.4.0"));
    }
}
