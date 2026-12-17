//! 壳层设置**契约**的补充测试（被测对象是 `crate::settings`，只测不改）。
//!
//! ## 为什么这个模块存在
//!
//! `tests/unit/desktop-shell-settings.test.js` 有 **15 个 case**，而 `src/settings.rs` 只有
//! **8 个单测**——task-11 要求逐条对账（表见 `docs/plans/2026-10-08-r1-coverage.md`）。
//! 逐条比完之后有 7 个 case 在 Rust 侧没有**等价断言**：有的只是"大体覆盖"，
//! 有的是实现里有、但没人测过（目录创建、落盘规范化、路径形状、默认值形状）。
//!
//! 它们没有被补进 `src/settings.rs` 的原因很实际：task-11 的写域是
//! `desktop-tauri/src-tauri/src/shell/**`，`settings.rs` 由 Lead 持有。
//! 而放在这里也说得通——这些语义正是**壳层依赖的契约**：
//! `closeAction` 三档喂给关窗拦截（`mod.rs::current_close_action`），
//! 读写形状喂给 `shell_set_settings` 命令（`commands.rs`）。
//!
//! 用例名里的 `js_case_NN` 直接对应 JS 文件里第 N 个 `it(...)`（自上而下计数），
//! 便于将来有人对着旧文件复核。

#![cfg(test)]

use serde_json::json;

use crate::settings::{
    normalize, read, settings_path, write, ShellSettings, CLOSE_ACTIONS, DEFAULT_CLOSE_ACTION,
    SETTINGS_FILE_NAME,
};

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("orlaya-shell-settings-contract-{name}"));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// JS case 2：默认值**形状固定**——新增键必须显式登记，不能悄悄长出来。
/// The JS suite deep-compares every key with `toEqual`; the Rust equivalent is
/// "serializing yields exactly these keys with the right values".
///
/// ⚠️ 键数从 6 变 9 是本仓新增的 `locale`（见 `settings.rs` 头注）与
/// 托盘用量三键 `trayUsageEnabled` / `trayUsagePeriod` / `trayUsageInterval`；
/// 9 变 10 是本机 Agent 用量开关 `agentUsageEnabled`（默认 true）；
/// 10 变 11 是托盘用量数据源 `trayUsageSource`（默认 gateway）。
/// 11 -> 16 adds the tray and quick panel preferences: `trayLeftClickAction`,
/// `quickPanelDefaultPage`, `quickPanelRememberPage`, `quickPanelAutoRefresh`
/// and `quickPanelRefreshInterval`.
/// 16 -> 17 adds the menu bar metric `trayMetric`, which now also decides
/// `trayUsageEnabled`.
/// 17 -> 18 adds the global quick panel shortcut `quickPanelShortcut` (empty
/// string = unbound, which is the default).
/// 18 -> 20 adds the anomaly notification switch `quickPanelNotifications`
/// (default off) and the prompt record `quickPanelNotifyPermissionAsked`.
/// 它们与 `commands.rs::settings_payload` 额外插入的 `launchAtLogin` / `appVersion` / `platform` 不同——
/// 那三个是**载荷**字段，不落盘。
#[test]
fn js_case_02_default_shape_is_exactly_the_twenty_known_keys() {
    let value = serde_json::to_value(ShellSettings::default()).unwrap();
    let map = value.as_object().expect("设置必须是 JSON 对象");
    let mut keys: Vec<&str> = map.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "agentUsageEnabled",
            "checkUpdates",
            "closeAction",
            "ignoredVersion",
            "lastCheckAt",
            "lastCheckResult",
            "locale",
            "quickPanelAutoRefresh",
            "quickPanelDefaultPage",
            "quickPanelNotifications",
            "quickPanelNotifyPermissionAsked",
            "quickPanelRefreshInterval",
            "quickPanelRememberPage",
            "quickPanelShortcut",
            "trayLeftClickAction",
            "trayMetric",
            "trayUsageEnabled",
            "trayUsageInterval",
            "trayUsagePeriod",
            "trayUsageSource"
        ],
        "the key set must be exactly these 20 (an extra key is unregistered; a missing one reads as undefined in the panel)"
    );
    assert_eq!(map["closeAction"], json!("dock"));
    assert_eq!(map["checkUpdates"], json!(true));
    assert_eq!(map["lastCheckAt"], json!(null));
    assert_eq!(map["lastCheckResult"], json!(null));
    assert_eq!(map["ignoredVersion"], json!(null));
    assert_eq!(map["locale"], json!(null), "默认未选择语言");
    assert_eq!(map["trayMetric"], json!("icon"), "默认仅图标，与既有 trayUsageEnabled=false 等价");
    assert_eq!(map["trayUsageEnabled"], json!(false), "托盘用量默认关闭");
    assert_eq!(map["trayUsagePeriod"], json!("day"));
    assert_eq!(map["trayUsageInterval"], json!("1min"));
    assert_eq!(
        map["trayUsageSource"],
        json!("gateway"),
        "托盘数据源默认网关统计（gateway）"
    );
    assert_eq!(map["agentUsageEnabled"], json!(true), "Agent 用量采集默认开启");
    assert_eq!(
        map["trayLeftClickAction"],
        json!("quickPanel"),
        "the tray left click toggles the panel by default (existing behaviour)"
    );
    assert_eq!(map["quickPanelDefaultPage"], json!("overview"));
    assert_eq!(map["quickPanelRememberPage"], json!(false));
    assert_eq!(map["quickPanelAutoRefresh"], json!(true));
    assert_eq!(map["quickPanelRefreshInterval"], json!("30s"));
    assert_eq!(
        map["quickPanelShortcut"],
        json!(""),
        "the global shortcut starts unbound"
    );
    assert_eq!(
        map["quickPanelNotifications"],
        json!(false),
        "OS notifications stay off until the user turns them on"
    );
    assert_eq!(
        map["quickPanelNotifyPermissionAsked"],
        json!(false),
        "a fresh install has never shown the permission prompt"
    );
}

/// Tray left-click action: two accepted values, illegal or missing input falls
/// back to `quickPanel`.
///
/// This is the persisted key behind "restore single-click to the main window";
/// the default keeps the existing toggle-the-panel behaviour.
#[test]
fn tray_left_click_action_falls_back_and_roundtrips() {
    assert_eq!(
        normalize(&json!({})).tray_left_click_action,
        "quickPanel",
        "the default keeps the existing toggle-the-panel behaviour"
    );
    assert_eq!(
        normalize(&json!({ "trayLeftClickAction": "mainWindow" })).tray_left_click_action,
        "mainWindow"
    );
    for bad in [json!("nope"), json!(1), json!(null), json!([])] {
        assert_eq!(
            normalize(&json!({ "trayLeftClickAction": bad })).tray_left_click_action,
            "quickPanel",
            "trayLeftClickAction={bad} must fall back to the default"
        );
    }
    let d = tmp("tray-left-click-roundtrip");
    write(&d, json!({"trayLeftClickAction": "mainWindow"}));
    assert_eq!(read(&d).tray_left_click_action, "mainWindow");
    let _ = std::fs::remove_dir_all(&d);
}

/// The four quick panel preferences: default page, remember last page,
/// auto-refresh and refresh interval.
///
/// The defaults are deliberately overview / off / on / 30s: the first open
/// lands on the overview and a single visit never rewrites the user's default.
#[test]
fn quick_panel_preference_keys_fall_back_and_roundtrip() {
    let defaults = normalize(&json!({}));
    assert_eq!(defaults.quick_panel_default_page, "overview");
    assert!(!defaults.quick_panel_remember_page);
    assert!(defaults.quick_panel_auto_refresh);
    assert_eq!(defaults.quick_panel_refresh_interval, "30s");

    let bad = normalize(&json!({
        "quickPanelDefaultPage": "bogus",
        "quickPanelRememberPage": "yes",
        "quickPanelAutoRefresh": 1,
        "quickPanelRefreshInterval": "5s",
    }));
    assert_eq!(bad.quick_panel_default_page, "overview");
    assert!(!bad.quick_panel_remember_page);
    assert!(bad.quick_panel_auto_refresh);
    assert_eq!(bad.quick_panel_refresh_interval, "30s");

    // Every accepted value must survive; the allow-list matches the panel sections
    for page in ["overview", "quota", "usage", "routing"] {
        assert_eq!(
            normalize(&json!({"quickPanelDefaultPage": page})).quick_panel_default_page,
            page
        );
    }
    for interval in ["15s", "30s", "60s"] {
        assert_eq!(
            normalize(&json!({"quickPanelRefreshInterval": interval})).quick_panel_refresh_interval,
            interval
        );
    }

    let d = tmp("quick-panel-prefs-roundtrip");
    write(&d, json!({
        "quickPanelDefaultPage": "quota",
        "quickPanelRememberPage": true,
        "quickPanelAutoRefresh": false,
        "quickPanelRefreshInterval": "60s",
    }));
    let back = read(&d);
    assert_eq!(back.quick_panel_default_page, "quota");
    assert!(back.quick_panel_remember_page);
    assert!(!back.quick_panel_auto_refresh);
    assert_eq!(back.quick_panel_refresh_interval, "60s");
    let _ = std::fs::remove_dir_all(&d);
}

/// Legacy upgrade: a file holding only the previous 11 keys must still read,
/// fill the new keys with defaults, and keep every old value after a write.
///
/// This guards the real upgrade path: the user's `shell-settings.json` was
/// written by the previous version, and the first read by a new version must
/// not fail or erase old values just because keys are missing.
#[test]
fn legacy_eleven_key_file_upgrades_without_losing_values() {
    let d = tmp("legacy-upgrade");
    let legacy = json!({
        "closeAction": "tray",
        "checkUpdates": false,
        "lastCheckAt": "2026-10-08T00:00:00Z",
        "lastCheckResult": {"updateAvailable": false},
        "ignoredVersion": "0.9.9",
        "locale": "zh-CN",
        "trayUsageEnabled": true,
        "trayUsagePeriod": "month",
        "trayUsageInterval": "5min",
        "trayUsageSource": "local",
        "agentUsageEnabled": false,
    });
    std::fs::write(settings_path(&d), legacy.to_string()).unwrap();

    // Read: every old value survives, the new keys take their defaults
    let before = read(&d);
    assert_eq!(before.close_action, "tray");
    assert!(!before.check_updates);
    assert_eq!(before.last_check_at.as_deref(), Some("2026-10-08T00:00:00Z"));
    assert_eq!(before.ignored_version.as_deref(), Some("0.9.9"));
    assert_eq!(before.locale.as_deref(), Some("zh-CN"));
    assert!(before.tray_usage_enabled);
    assert_eq!(before.tray_usage_period, "month");
    assert_eq!(before.tray_usage_interval, "5min");
    assert_eq!(before.tray_usage_source, "local");
    assert!(!before.agent_usage_enabled);
    assert_eq!(before.tray_left_click_action, "quickPanel", "a missing new key takes its default");
    assert_eq!(before.quick_panel_default_page, "overview");
    assert!(!before.quick_panel_remember_page);
    assert!(before.quick_panel_auto_refresh);
    assert_eq!(before.quick_panel_refresh_interval, "30s");

    // Write back even a patch that only touches a new key: it lands on disk and nothing else is lost
    write(&d, json!({"trayLeftClickAction": "mainWindow"}));
    let text = std::fs::read_to_string(settings_path(&d)).unwrap();
    let after: serde_json::Value = serde_json::from_str(&text).unwrap();
    let map = after.as_object().expect("落盘必须是对象");
    for key in [
        "quickPanelDefaultPage",
        "quickPanelRememberPage",
        "quickPanelAutoRefresh",
        "quickPanelRefreshInterval",
        "trayLeftClickAction",
    ] {
        assert!(map.contains_key(key), "the new key {key} must appear on disk after a write");
    }
    assert_eq!(map["closeAction"], json!("tray"));
    assert_eq!(map["trayUsageSource"], json!("local"));
    assert_eq!(map["trayUsageInterval"], json!("5min"));
    assert_eq!(map["agentUsageEnabled"], json!(false));
    assert_eq!(map["trayLeftClickAction"], json!("mainWindow"));
    let _ = std::fs::remove_dir_all(&d);
}

/// JS case 3：更新器相关键**非法类型回退默认，不抛**。
#[test]
fn js_case_03_invalid_updater_key_types_fall_back() {
    let n = normalize(&json!({
        "checkUpdates": "yes",
        "ignoredVersion": 42,
        "lastCheckAt": 123,
        "lastCheckResult": "oops",
    }));
    assert!(n.check_updates, "checkUpdates 非 bool → 默认 true");
    assert_eq!(n.ignored_version, None);
    assert_eq!(n.last_check_at, None);
    assert_eq!(n.last_check_result, None);
}

/// JS case 4：更新器相关键**合法值原样保留**（`normalize` 这一层，不经过写盘）。
#[test]
fn js_case_04_valid_updater_values_are_preserved_by_normalize() {
    let raw = json!({
        "checkUpdates": false,
        "ignoredVersion": "0.3.4",
        "lastCheckAt": "2026-09-30T00:00:00.000Z",
        "lastCheckResult": {"updateAvailable": false},
    });
    let n = normalize(&raw);
    assert!(!n.check_updates);
    assert_eq!(n.ignored_version.as_deref(), Some("0.3.4"));
    assert_eq!(n.last_check_at.as_deref(), Some("2026-09-30T00:00:00.000Z"));
    assert_eq!(n.last_check_result.unwrap()["updateAvailable"], json!(false));
    // 未提及的 closeAction 保持默认
    assert_eq!(n.close_action, "dock");
}

/// JS case 5：三档取值全部合法 + 常量本身与 `/settings` 页面对齐。
#[test]
fn js_case_05_close_action_triple_matches_the_js_constants() {
    assert_eq!(CLOSE_ACTIONS, ["quit", "dock", "tray"]);
    assert_eq!(DEFAULT_CLOSE_ACTION, "dock");
    assert_eq!(SETTINGS_FILE_NAME, "shell-settings.json");
    for action in CLOSE_ACTIONS {
        assert_eq!(normalize(&json!({ "closeAction": action })).close_action, action);
    }
}

/// JS case 6：非法取值回退默认，不抛（含类型不对的 `42` 与 `null`）。
#[test]
fn js_case_06_invalid_close_action_values_fall_back() {
    for bad in [json!("nope"), json!(42), json!(null), json!([]), json!({})] {
        assert_eq!(
            normalize(&json!({ "closeAction": bad })).close_action,
            "dock",
            "closeAction={bad} 应回退默认"
        );
    }
    assert_eq!(normalize(&json!({ "closeAction": "QUIT" })).close_action, "dock", "大小写敏感");
}

/// JS case 7：非对象输入回退默认。
///
/// ⚠️ 与 JS 的一处**必然差异**：JS 里 `undefined` 是独立取值，Rust 的 `serde_json::Value`
/// 没有 undefined——文件读不出来时 `read_raw` 返回 `Value::Null`（`src/settings.rs:60-63`），
/// 所以 `null` 覆盖了 JS 的 `null` 与 `undefined` 两种输入。
#[test]
fn js_case_07_non_object_input_falls_back_to_defaults() {
    for bad in [json!(null), json!([]), json!("quit"), json!(7), json!(true)] {
        let n = normalize(&bad);
        assert_eq!(n.close_action, "dock", "非对象输入 {bad} 应整体回退默认");
        assert!(n.check_updates);
        assert_eq!(n.last_check_at, None);
    }
}

/// JS case 13：目录不存在时写入会创建它（`src/settings.rs:119` 的 `create_dir_all`）。
#[test]
fn js_case_13_write_creates_missing_nested_directory() {
    let base = tmp("mkdir");
    let nested = base.join("a").join("b");
    assert!(!nested.exists(), "前置：目录必须不存在");
    let written = write(&nested, json!({"closeAction": "quit"}));
    assert_eq!(written.close_action, "quit");
    assert_eq!(read(&nested).close_action, "quit", "写入后应能读回");
    let _ = std::fs::remove_dir_all(&base);
}

/// JS case 14：**落盘内容是规范化后的结果，不是原始输入**。
/// JS 用 `closeAction: "bogus"` 验；Rust 侧同样从磁盘原文读回来比对。
#[test]
fn js_case_14_on_disk_content_is_normalized_not_raw() {
    let d = tmp("normalized");
    write(&d, json!({"closeAction": "bogus"}));
    let text = std::fs::read_to_string(settings_path(&d)).unwrap();
    let on_disk: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(on_disk, serde_json::to_value(ShellSettings::default()).unwrap());
    assert!(!text.contains("bogus"), "非法输入不能原样落盘：{text}");
    let _ = std::fs::remove_dir_all(&d);
}

/// JS case 15：文件名固定在 dataDir 下（与 `.gateway.pid` 同类）。
#[test]
fn js_case_15_settings_path_is_fixed_under_data_dir() {
    assert_eq!(
        settings_path(std::path::Path::new("/tmp/x")),
        std::path::Path::new("/tmp/x/shell-settings.json")
    );
    // 数据目录解析（gateway::resolve_data_dir）与本函数的组合形状：`<DATA_DIR>/shell-settings.json`
    assert!(settings_path(std::path::Path::new("/tmp/x")).ends_with("shell-settings.json"));
}

/// **已知的行为差异（有意保留，不是遗漏）**：JS 的 `typeof [] === "object"` 会把**数组**当作
/// 合法的 `lastCheckResult` 保留；Rust 的 `Value::is_object()` 对数组为假 → 丢弃。
///
/// 保留理由：① `lastCheckResult` 的唯一写入方是更新器（写 `CheckResult` 对象），数组不可能出现；
/// ② 丢弃非法形状比原样保留更安全。**若要严格等价，需要改 `src/settings.rs`（Lead 持有）。**
/// 这条测试的作用是把这个差异**钉成显式的**，而不是让它潜伏成"以为对齐了"。
#[test]
fn known_divergence_js_accepts_array_last_check_result_rust_drops_it() {
    let n = normalize(&json!({"lastCheckResult": [1, 2, 3]}));
    assert_eq!(n.last_check_result, None, "Rust 丢弃数组（JS 会保留）");
}

/// The menu bar metric: five mutually exclusive choices behind one key.
///
/// The default is `tokens`, which is what the previous `trayUsageEnabled=true`
/// meant; a legacy file without `trayMetric` therefore keeps showing the token
/// count, and a legacy `trayUsageEnabled=false` maps to `icon` so an upgrading
/// user still sees no number. `trayUsageEnabled` stays in the key set because
/// the panel and older builds still read it, but it is now derived from
/// `trayMetric` rather than being the source of truth.
#[test]
fn tray_metric_defaults_from_the_legacy_toggle_and_roundtrips() {
    // No key at all: the toggle decides, and a fresh install is icon-only
    assert_eq!(normalize(&json!({})).tray_metric, "icon");
    assert_eq!(
        normalize(&json!({"trayUsageEnabled": true})).tray_metric,
        "tokens",
        "a legacy file with the toggle on keeps showing tokens"
    );
    assert_eq!(
        normalize(&json!({"trayUsageEnabled": false})).tray_metric,
        "icon",
        "a legacy file with the toggle off keeps showing the icon only"
    );

    // Every accepted value survives, and the toggle follows it
    for metric in ["icon", "tokens", "cost", "requests", "lowestQuota"] {
        let s = normalize(&json!({"trayMetric": metric}));
        assert_eq!(s.tray_metric, metric);
        assert_eq!(
            s.tray_usage_enabled,
            metric != "icon",
            "trayUsageEnabled is derived from trayMetric so older readers stay correct"
        );
    }

    // trayMetric wins over a contradicting legacy toggle
    let s = normalize(&json!({"trayMetric": "cost", "trayUsageEnabled": false}));
    assert_eq!(s.tray_metric, "cost");
    assert!(s.tray_usage_enabled);

    // Illegal or missing values fall back to the legacy derivation, never panic
    for bad in [json!("nope"), json!(1), json!(null), json!([]), json!("")] {
        let s = normalize(&json!({"trayMetric": bad, "trayUsageEnabled": true}));
        assert_eq!(s.tray_metric, "tokens", "trayMetric={bad} must fall back");
    }

    let d = tmp("tray-metric-roundtrip");
    write(&d, json!({"trayMetric": "lowestQuota"}));
    let back = read(&d);
    assert_eq!(back.tray_metric, "lowestQuota");
    assert!(back.tray_usage_enabled);
    let _ = std::fs::remove_dir_all(&d);
}

/// The legacy `trayUsageEnabled` toggle and the new `trayMetric` must never
/// disagree on disk.
///
/// `trayUsageEnabled` is derived from the metric now, so a write of the old
/// boolean has to move the metric with it; otherwise turning the existing
/// switch off would be undone by the next normalize and the switch would look
/// broken. Turning it on restores the token count, which is what the switch
/// always showed.
#[test]
fn legacy_toggle_writes_move_the_metric_with_them() {
    let d = tmp("legacy-toggle-bridge");

    // Off: the metric becomes icon, so the derived toggle reads false
    write(&d, json!({"trayMetric": "tokens"}));
    write(&d, json!({"trayUsageEnabled": false}));
    let off = read(&d);
    assert_eq!(off.tray_metric, "icon", "turning the old switch off must clear the metric");
    assert!(!off.tray_usage_enabled);

    // On: the metric becomes tokens again
    write(&d, json!({"trayUsageEnabled": true}));
    let on = read(&d);
    assert_eq!(on.tray_metric, "tokens");
    assert!(on.tray_usage_enabled);

    // Turning the switch on must not downgrade a metric the user picked
    for metric in ["cost", "requests", "lowestQuota"] {
        write(&d, json!({"trayMetric": metric}));
        write(&d, json!({"trayUsageEnabled": true}));
        assert_eq!(
            read(&d).tray_metric,
            metric,
            "an explicit metric survives a redundant toggle write"
        );
    }
    let _ = std::fs::remove_dir_all(&d);
}

/// Restart recovery: the metric must survive a fresh read of the file.
///
/// The tray reads the settings on every tick, so "restored after restart" is
/// exactly "normalize(file) still reports the chosen metric". This also pins the
/// icon-only case, where a previous version would have shown a number.
#[test]
fn every_metric_survives_a_restart() {
    let d = tmp("metric-restart");
    for metric in ["icon", "tokens", "cost", "requests", "lowestQuota"] {
        write(&d, json!({"trayMetric": metric}));
        // A restart is a fresh read from disk with no in-memory state
        assert_eq!(read(&d).tray_metric, metric, "{metric} must survive a restart");
    }
    let _ = std::fs::remove_dir_all(&d);
}

/// A user who never touches the new metric keeps the icon-only default.
///
/// The default matters: a fresh install must not start drawing a number in the
/// menu bar just because a new setting exists, and the panel switch that used to
/// control this still starts off.
#[test]
fn fresh_install_stays_icon_only() {
    let d = tmp("fresh-install");
    let settings = read(&d);
    assert_eq!(settings.tray_metric, "icon");
    assert!(!settings.tray_usage_enabled);
    let _ = std::fs::remove_dir_all(&d);
}

/// Quick panel notification preference: the switch and the permission flag.
///
/// Notifications default to off, which is what makes "no OS notification before
/// the user asks for one" a property of the defaults rather than of every call
/// site. `quickPanelNotifyPermissionAsked` records that the OS permission prompt
/// has already been shown, so a denial is not re-prompted on every launch -
/// macOS ignores repeat prompts, and asking again would look like a no-op.
#[test]
fn quick_panel_notification_keys_default_off_and_roundtrip() {
    let defaults = normalize(&json!({}));
    assert!(
        !defaults.quick_panel_notifications,
        "notifications must stay off until the user turns them on"
    );
    assert!(
        !defaults.quick_panel_notify_permission_asked,
        "a fresh install has never prompted for the permission"
    );

    // Only an explicit boolean true turns the switch on
    for bad in [json!("yes"), json!(1), json!(null), json!([])] {
        assert!(
            !normalize(&json!({ "quickPanelNotifications": bad })).quick_panel_notifications,
            "quickPanelNotifications={bad} must fall back to off"
        );
    }
    assert!(
        normalize(&json!({ "quickPanelNotifications": true })).quick_panel_notifications,
        "an explicit true must be honoured"
    );

    let d = tmp("quick-panel-notifications-roundtrip");
    write(&d, json!({
        "quickPanelNotifications": true,
        "quickPanelNotifyPermissionAsked": true,
    }));
    let back = read(&d);
    assert!(back.quick_panel_notifications);
    assert!(back.quick_panel_notify_permission_asked);
    let _ = std::fs::remove_dir_all(&d);
}

/// The notification preference must be writable from the panel and the
/// permission flag must not be: only the shell knows whether it prompted.
#[test]
fn quick_panel_notification_writable_keys_are_exactly_the_user_switch() {
    assert!(
        super::commands::is_writable_setting_key("quickPanelNotifications"),
        "the settings switch must be writable from the panel"
    );
    assert!(
        !super::commands::is_writable_setting_key("quickPanelNotifyPermissionAsked"),
        "the prompt record is shell state and must not be renderer-writable"
    );
}
