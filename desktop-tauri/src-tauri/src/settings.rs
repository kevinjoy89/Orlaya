//! 壳层设置：持久化与取值校验。
//!
//! **唯一实现**——shell 与 updater 都走这里（由 Lead 持有）。为什么不让两边各写一份：
//! 它们读写的是同一个 `<dataDir>/shell-settings.json`，两份实现 = 两个写者 = 互相丢键。
//!
//! 移植自 `desktop/settings.js`，**行为逐条对齐**（包括几处看起来可以"改进"的地方）：
//!   - 落盘位置：`<dataDir>/shell-settings.json`（与 `.gateway.pid` 同类，不塞进网关 sqlite）；
//!   - 取值校验：非法/缺失**一律回退默认，绝不抛**（文件缺失=升级路径、文件损坏=同款 fail-safe）；
//!   - 写盘：`JSON.stringify(next, null, 2) + "\n"` → 2 空格缩进 + **尾换行**；
//!   - **未知键会被丢弃**（`normalize` 只保留 6 个已知键）。这是原实现的既有行为，照抄——
//!     虽然"保留未知键"看起来更稳，但迁移期的验收标准是与 Electron 版**逐项对齐**，
//!     行为变更要单独评估，不能顺手改。
//!   - **不存开机自启**：那是系统状态，真相源是登录项；存副本只会产生
//!     「文件说开着、系统说关着」这类没有仲裁规则的不一致。
//!
//! ## `locale`
//!
//! 用户**显式选择**的语言，是「应用语言」优先级链的第一级（ADR 0008）。
//! 缺省 / 空串 / 不受支持的值一律表示**未选择**，由 `shell::app_locale_now` 回落到系统语言。
//!
//! 为什么存在壳层设置而不是 cookie：壳层必须在**面板存在之前**就知道语言
//!（它要渲染原生菜单），而 cookie 只有面板起来后才存在。cookie 因此降级为
//! 「壳层注入给面板的派生态」。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SETTINGS_FILE_NAME: &str = "shell-settings.json";

/// 关窗行为三档（与 `desktop/settings.js:24` 一致）。
///   quit — 关窗即退出；dock — 隐藏到托盘、保留 Dock 图块；tray — 隐藏到托盘并隐藏 Dock 图块
pub const CLOSE_ACTIONS: [&str; 3] = ["quit", "dock", "tray"];
pub const DEFAULT_CLOSE_ACTION: &str = "dock";

/// 受支持的语言集合。与面板侧 `src/i18n/config.js` 的 `LOCALES`
/// （除英文外）以及 `public/i18n/literals/` 下的字典一一对应，
/// 三处不一致会让同一台机器上的菜单与面板显示不同语言。
pub const SUPPORTED_LOCALES: [&str; 3] = ["en", "zh-CN", "zh-TW"];

/// 托盘用量展示周期（自然周期单选，与面板 General 分段选项一一对应）。
pub const TRAY_USAGE_PERIODS: [&str; 5] = ["day", "week", "month", "year", "all"];
pub const DEFAULT_TRAY_USAGE_PERIOD: &str = "day";

/// 托盘用量刷新间隔档位（面板发字符串，拉取线程换算毫秒）。
pub const TRAY_USAGE_INTERVALS: [&str; 3] = ["30s", "1min", "5min"];
pub const DEFAULT_TRAY_USAGE_INTERVAL: &str = "1min";

/// 托盘用量数据源（面板「托盘数据源」分段选项一一对应）。
///   gateway — 网关转发统计；local — 本机 Agent 会话事件合计
pub const TRAY_USAGE_SOURCES: [&str; 2] = ["gateway", "local"];
pub const DEFAULT_TRAY_USAGE_SOURCE: &str = "gateway";

/// Menu bar metric: what the tray title shows on macOS. The first value is the
/// icon-only mode, so an install that never chose a metric keeps the plain icon
/// it had before this key existed.
///   icon        - no title, the template icon alone (the historical default);
///   tokens      - total token count for the period and source below;
///   cost        - reference cost in the global display currency;
///   requests    - request count for the period and source below;
///   lowestQuota - lowest remaining quota percentage in the watch scope
pub const TRAY_METRICS: [&str; 5] = ["icon", "tokens", "cost", "requests", "lowestQuota"];
pub const DEFAULT_TRAY_METRIC: &str = "icon";

/// Tray left-click action, the persisted key behind "restore single-click to
/// the main window".
///   quickPanel - toggle the quick panel (default, the existing behaviour);
///   mainWindow - open the main window directly
pub const TRAY_LEFT_CLICK_ACTIONS: [&str; 2] = ["quickPanel", "mainWindow"];
pub const DEFAULT_TRAY_LEFT_CLICK_ACTION: &str = "quickPanel";

/// Page the quick panel opens on; values match the panel's section keys.
pub const QUICK_PANEL_DEFAULT_PAGES: [&str; 4] = ["overview", "quota", "usage", "routing"];
pub const DEFAULT_QUICK_PANEL_DEFAULT_PAGE: &str = "overview";

/// Quick panel auto-refresh interval steps; the page converts them to
/// milliseconds itself.
pub const QUICK_PANEL_REFRESH_INTERVALS: [&str; 3] = ["15s", "30s", "60s"];
pub const DEFAULT_QUICK_PANEL_REFRESH_INTERVAL: &str = "30s";

/// Quick panel preference defaults. Kept as constants so "auto-refresh on,
/// page not remembered" is expressed once; both `Default` and `normalize`
/// read them.
pub const DEFAULT_QUICK_PANEL_REMEMBER_PAGE: bool = false;
pub const DEFAULT_QUICK_PANEL_AUTO_REFRESH: bool = true;

/// The global shortcut that toggles the quick panel. An empty string means
/// "not bound", which is the default: a global shortcut owns its combination
/// for the whole machine, so it must be an explicit user choice.
pub const DEFAULT_QUICK_PANEL_SHORTCUT: &str = "";

/// Quick panel anomaly notifications. Off by default: an OS notification is
/// intrusive and survives outside the app, so it has to be an explicit choice.
pub const DEFAULT_QUICK_PANEL_NOTIFICATIONS: bool = false;

/// Whether the OS notification permission prompt has already been shown.
///
/// Recorded so a refusal is not re-prompted on every launch: macOS ignores the
/// repeat prompt, so asking again would look like the switch does nothing.
pub const DEFAULT_QUICK_PANEL_NOTIFY_PERMISSION_ASKED: bool = false;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellSettings {
    #[serde(rename = "closeAction")]
    pub close_action: String,
    #[serde(rename = "checkUpdates")]
    pub check_updates: bool,
    #[serde(rename = "lastCheckAt")]
    pub last_check_at: Option<String>,
    #[serde(rename = "lastCheckResult")]
    pub last_check_result: Option<Value>,
    #[serde(rename = "ignoredVersion")]
    pub ignored_version: Option<String>,
    /// 用户显式选择的语言；`None` = 未选择（回落系统语言）。
    #[serde(rename = "locale")]
    pub locale: Option<String>,
    /// 托盘是否显示 token 用量（仅 macOS 生效，见 `shell::tray_usage`）。
    #[serde(rename = "trayUsageEnabled")]
    pub tray_usage_enabled: bool,
    /// 托盘用量展示周期：day/week/month/year/all。
    #[serde(rename = "trayUsagePeriod")]
    pub tray_usage_period: String,
    /// 托盘用量刷新间隔：30s/1min/5min。
    #[serde(rename = "trayUsageInterval")]
    pub tray_usage_interval: String,
    /// 托盘用量数据源：gateway/local（托盘数字显示哪一份统计）。
    #[serde(rename = "trayUsageSource")]
    pub tray_usage_source: String,
    /// Menu bar metric: icon/tokens/cost/requests/lowestQuota (see `TRAY_METRICS`).
    #[serde(rename = "trayMetric")]
    pub tray_metric: String,
    /// 本机 Agent 用量采集开关（默认开，见 `shell::agent_usage`；只读本机日志，
    /// 上报网关聚合，ADR-0012）。
    #[serde(rename = "agentUsageEnabled")]
    pub agent_usage_enabled: bool,
    /// Tray left-click action: quickPanel/mainWindow.
    #[serde(rename = "trayLeftClickAction")]
    pub tray_left_click_action: String,
    /// Quick panel page to open on: overview/quota/usage/routing.
    #[serde(rename = "quickPanelDefaultPage")]
    pub quick_panel_default_page: String,
    /// Whether to reopen the last quick panel page (default false).
    #[serde(rename = "quickPanelRememberPage")]
    pub quick_panel_remember_page: bool,
    /// Whether the quick panel refreshes itself (default true).
    #[serde(rename = "quickPanelAutoRefresh")]
    pub quick_panel_auto_refresh: bool,
    /// Quick panel auto-refresh interval: 15s/30s/60s.
    #[serde(rename = "quickPanelRefreshInterval")]
    pub quick_panel_refresh_interval: String,
    /// Global shortcut that toggles the quick panel, in canonical form
    /// (`Ctrl+Shift+O`); an empty string means unbound.
    #[serde(rename = "quickPanelShortcut")]
    pub quick_panel_shortcut: String,
    /// Whether anomaly notifications are delivered by the OS (default false).
    #[serde(rename = "quickPanelNotifications")]
    pub quick_panel_notifications: bool,
    /// Whether the OS notification permission prompt has already been shown.
    #[serde(rename = "quickPanelNotifyPermissionAsked")]
    pub quick_panel_notify_permission_asked: bool,
}

impl Default for ShellSettings {
    fn default() -> Self {
        Self {
            close_action: DEFAULT_CLOSE_ACTION.to_string(),
            check_updates: true,
            last_check_at: None,
            last_check_result: None,
            ignored_version: None,
            locale: None,
            tray_usage_enabled: false,
            tray_usage_period: DEFAULT_TRAY_USAGE_PERIOD.to_string(),
            tray_usage_interval: DEFAULT_TRAY_USAGE_INTERVAL.to_string(),
            tray_usage_source: DEFAULT_TRAY_USAGE_SOURCE.to_string(),
            tray_metric: DEFAULT_TRAY_METRIC.to_string(),
            agent_usage_enabled: true,
            tray_left_click_action: DEFAULT_TRAY_LEFT_CLICK_ACTION.to_string(),
            quick_panel_default_page: DEFAULT_QUICK_PANEL_DEFAULT_PAGE.to_string(),
            quick_panel_remember_page: DEFAULT_QUICK_PANEL_REMEMBER_PAGE,
            quick_panel_auto_refresh: DEFAULT_QUICK_PANEL_AUTO_REFRESH,
            quick_panel_refresh_interval: DEFAULT_QUICK_PANEL_REFRESH_INTERVAL.to_string(),
            quick_panel_shortcut: DEFAULT_QUICK_PANEL_SHORTCUT.to_string(),
            quick_panel_notifications: DEFAULT_QUICK_PANEL_NOTIFICATIONS,
            quick_panel_notify_permission_asked: DEFAULT_QUICK_PANEL_NOTIFY_PERMISSION_ASKED,
        }
    }
}

/// Validate one enumerated setting: illegal or missing values fall back to
/// `default`.
///
/// The helper exists so a new enum key needs one constant and one call instead
/// of repeating read-string / filter-against-allow-list / fall-back / to_string
/// every time.
fn enum_value(map: &serde_json::Map<String, Value>, key: &str, allowed: &[&str], default: &str) -> String {
    map.get(key)
        .and_then(Value::as_str)
        .filter(|s| allowed.contains(s))
        .unwrap_or(default)
        .to_string()
}

/// Validate one boolean setting: illegal or missing values fall back to
/// `default`.
fn bool_value(map: &serde_json::Map<String, Value>, key: &str, default: bool) -> bool {
    map.get(key).and_then(Value::as_bool).unwrap_or(default)
}

/// Canonical form of the global quick panel shortcut, or unbound.
///
/// A stored value that does not parse (hand-edited file, a key this platform
/// cannot register) reads back as unbound rather than as a binding the user
/// would see in the panel but that never fires.
fn canonical_shortcut(map: &serde_json::Map<String, Value>) -> String {
    map.get("quickPanelShortcut")
        .and_then(Value::as_str)
        .and_then(|raw| crate::shortcut_spec::canonicalize(raw).ok().flatten())
        .unwrap_or_else(|| DEFAULT_QUICK_PANEL_SHORTCUT.to_string())
}

/// Derive the metric from a file that predates `trayMetric`.
///
/// `trayUsageEnabled: true` used to mean "show the token count", so it maps to
/// `tokens`; everything else (missing, false, wrong type) maps to `icon`, which
/// is what those files actually displayed.
fn legacy_tray_metric(map: &serde_json::Map<String, Value>) -> String {
    match map.get("trayUsageEnabled").and_then(Value::as_bool) {
        Some(true) => "tokens".to_string(),
        _ => DEFAULT_TRAY_METRIC.to_string(),
    }
}

pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join(SETTINGS_FILE_NAME)
}

/// 读原始 JSON；文件缺失或损坏 → 空对象（不抛）。
fn read_raw(data_dir: &Path) -> Value {
    match std::fs::read_to_string(settings_path(data_dir)) {
        Ok(text) => serde_json::from_str::<Value>(&text).unwrap_or(Value::Null),
        Err(_) => Value::Null,
    }
}

/// 取值校验：非法/缺失一律回退默认。对应 `desktop/settings.js:44-63` 的 `normalize`。
pub fn normalize(raw: &Value) -> ShellSettings {
    let base = ShellSettings::default();
    let Value::Object(map) = raw else {
        return base;
    };
    let mut next = ShellSettings {
        close_action: map
            .get("closeAction")
            .and_then(Value::as_str)
            .filter(|s| CLOSE_ACTIONS.contains(s))
            .unwrap_or(DEFAULT_CLOSE_ACTION)
            .to_string(),
        check_updates: map.get("checkUpdates").and_then(Value::as_bool).unwrap_or(base.check_updates),
        last_check_at: map
            .get("lastCheckAt")
            .and_then(Value::as_str)
            .map(str::to_string),
        last_check_result: map
            .get("lastCheckResult")
            .filter(|v| v.is_object())
            .cloned(),
        ignored_version: map
            .get("ignoredVersion")
            .and_then(Value::as_str)
            .map(str::to_string),
        // 只有**受支持**的语言才算一次显式选择：空串（面板选「跟随系统」时发的值）、
        // 已废弃的语言（如旧版本留下的 `nl`）都归一为 None = 未选择，
        // 由优先级链回落到系统语言（ADR 0008）。
        locale: map
            .get("locale")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| SUPPORTED_LOCALES.contains(s))
            .map(str::to_string),
        // Derived from `tray_metric` below rather than read directly: the
        // metric is the single source of truth, and the legacy boolean is only
        // an input when the metric key is missing.
        tray_usage_enabled: false,
        tray_usage_period: map
            .get("trayUsagePeriod")
            .and_then(Value::as_str)
            .filter(|s| TRAY_USAGE_PERIODS.contains(s))
            .unwrap_or(DEFAULT_TRAY_USAGE_PERIOD)
            .to_string(),
        tray_usage_interval: map
            .get("trayUsageInterval")
            .and_then(Value::as_str)
            .filter(|s| TRAY_USAGE_INTERVALS.contains(s))
            .unwrap_or(DEFAULT_TRAY_USAGE_INTERVAL)
            .to_string(),
        tray_usage_source: map
            .get("trayUsageSource")
            .and_then(Value::as_str)
            .filter(|s| TRAY_USAGE_SOURCES.contains(s))
            .unwrap_or(DEFAULT_TRAY_USAGE_SOURCE)
            .to_string(),
        // A file written before `trayMetric` existed only has the boolean
        // toggle, so the metric is derived from it: on means the token count it
        // used to show, off means the plain icon. The toggle is then derived
        // back from the metric so older readers (and the panel's existing
        // switch) keep seeing the truth.
        tray_metric: map
            .get("trayMetric")
            .and_then(Value::as_str)
            .filter(|s| TRAY_METRICS.contains(s))
            .map(str::to_string)
            .unwrap_or_else(|| legacy_tray_metric(map)),
        agent_usage_enabled: map
            .get("agentUsageEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(base.agent_usage_enabled),
        tray_left_click_action: enum_value(
            map,
            "trayLeftClickAction",
            &TRAY_LEFT_CLICK_ACTIONS,
            DEFAULT_TRAY_LEFT_CLICK_ACTION,
        ),
        quick_panel_default_page: enum_value(
            map,
            "quickPanelDefaultPage",
            &QUICK_PANEL_DEFAULT_PAGES,
            DEFAULT_QUICK_PANEL_DEFAULT_PAGE,
        ),
        quick_panel_remember_page: bool_value(
            map,
            "quickPanelRememberPage",
            base.quick_panel_remember_page,
        ),
        quick_panel_auto_refresh: bool_value(
            map,
            "quickPanelAutoRefresh",
            base.quick_panel_auto_refresh,
        ),
        quick_panel_refresh_interval: enum_value(
            map,
            "quickPanelRefreshInterval",
            &QUICK_PANEL_REFRESH_INTERVALS,
            DEFAULT_QUICK_PANEL_REFRESH_INTERVAL,
        ),
        // Canonicalise instead of merely accepting the raw string: two
        // spellings of the same combination must compare equal, otherwise
        // "did the binding change?" answers wrong and the panel shows a stale
        // value. Unparsable input falls back to unbound, never to a guess.
        quick_panel_shortcut: canonical_shortcut(map),
        quick_panel_notifications: bool_value(
            map,
            "quickPanelNotifications",
            base.quick_panel_notifications,
        ),
        quick_panel_notify_permission_asked: bool_value(
            map,
            "quickPanelNotifyPermissionAsked",
            base.quick_panel_notify_permission_asked,
        ),
    };
    next.tray_usage_enabled = next.tray_metric != "icon";
    next
}

/// 读设置。文件缺失（升级路径）或损坏 → 默认值，**永不抛**。
pub fn read(data_dir: &Path) -> ShellSettings {
    normalize(&read_raw(data_dir))
}

/// 合并 patch 后归一化并落盘，返回落盘后的完整设置。
///
/// 写盘失败只记日志、不抛——与原实现一致（`desktop/settings.js:84-88`）：设置读写不该
/// 因为磁盘问题把壳层带崩。
pub fn write(data_dir: &Path, patch: Value) -> ShellSettings {
    let mut merged = read_raw(data_dir);
    if !merged.is_object() {
        merged = Value::Object(serde_json::Map::new());
    }
    if let (Value::Object(dst), Value::Object(src)) = (&mut merged, &patch) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    // The legacy toggle and the metric are one decision stored twice, so a
    // patch that moves the toggle has to move the metric with it. Without this
    // the derived toggle would snap back on the next read and the existing
    // switch would appear broken. An explicit `trayMetric` in the same patch
    // always wins, which is why the check looks at the patch and not at the
    // merged object (the merged object always carries the stored metric).
    let patch_toggle = patch.get("trayUsageEnabled").and_then(Value::as_bool);
    let patch_metric = patch.get("trayMetric").and_then(Value::as_str);
    if patch_metric.is_none() {
        if let (Value::Object(map), Some(toggle)) = (&mut merged, patch_toggle) {
            // Only lift icon-only back to tokens; a specific metric the user
            // picked must survive a redundant toggle write.
            let current = map.get("trayMetric").and_then(Value::as_str).unwrap_or("");
            if !toggle {
                map.insert("trayMetric".into(), Value::String("icon".into()));
            } else if current.is_empty() || current == "icon" {
                map.insert("trayMetric".into(), Value::String("tokens".into()));
            }
        }
    }
    let next = normalize(&merged);
    let text = format!(
        "{}\n",
        serde_json::to_string_pretty(&next).unwrap_or_else(|_| "{}".to_string())
    );
    if let Err(e) = std::fs::create_dir_all(data_dir) {
        log::error!("[shell-settings] 创建数据目录失败：{e}");
        return next;
    }
    if let Err(e) = std::fs::write(settings_path(data_dir), text) {
        log::error!("[shell-settings] 写 {} 失败：{e}", settings_path(data_dir).display());
    }
    next
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("orlaya-settings-{name}"));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn defaults_match_the_js_implementation() {
        let s = ShellSettings::default();
        assert_eq!(s.close_action, "dock");
        assert!(s.check_updates);
        assert!(s.last_check_at.is_none() && s.last_check_result.is_none() && s.ignored_version.is_none());
        assert!(s.locale.is_none(), "默认未选择语言");
    }

    #[test]
    fn normalize_falls_back_on_garbage_and_never_throws() {
        for bad in [json!(null), json!("x"), json!(1), json!([]), json!({})] {
            let s = normalize(&bad);
            assert_eq!(s.close_action, "dock");
            assert!(s.check_updates);
        }
        // 非法 closeAction 回退默认；类型不对的字段也回退
        let s = normalize(&json!({"closeAction": "nope", "checkUpdates": "yes", "lastCheckAt": 5}));
        assert_eq!(s.close_action, "dock");
        assert!(s.check_updates);
        assert!(s.last_check_at.is_none());
    }

    #[test]
    fn read_of_missing_file_is_default() {
        let d = tmp("missing");
        assert_eq!(read(&d).close_action, "dock");
    }

    #[test]
    fn read_of_corrupt_file_is_default() {
        let d = tmp("corrupt");
        std::fs::write(settings_path(&d), "{ not json").unwrap();
        assert_eq!(read(&d).close_action, "dock");
    }

    #[test]
    fn write_merges_patch_and_keeps_other_keys() {
        let d = tmp("merge");
        write(&d, json!({"closeAction": "tray", "ignoredVersion": "0.3.7"}));
        let s = write(&d, json!({"checkUpdates": false}));
        assert_eq!(s.close_action, "tray", "patch 不应覆盖未提及的键");
        assert_eq!(s.ignored_version.as_deref(), Some("0.3.7"));
        assert!(!s.check_updates);
    }

    #[test]
    fn file_format_is_two_space_indent_with_trailing_newline() {
        let d = tmp("format");
        write(&d, json!({"closeAction": "quit"}));
        let text = std::fs::read_to_string(settings_path(&d)).unwrap();
        assert!(
            text.ends_with("\n"),
            "必须有尾换行（对齐 Electron 版 settings.js:82 —— 该文件已随 Phase 6 删除，见 git 历史 f36b73fc）"
        );
        assert!(text.contains("\n  \"closeAction\""), "必须是 2 空格缩进");
    }

    #[test]
    fn unknown_keys_are_dropped_like_the_js_implementation() {
        let d = tmp("unknown");
        std::fs::write(settings_path(&d), r#"{"closeAction":"tray","futureKey":42}"#).unwrap();
        write(&d, json!({"checkUpdates": true}));
        let text = std::fs::read_to_string(settings_path(&d)).unwrap();
        assert!(!text.contains("futureKey"), "原实现只保留已知键，照抄");
        assert!(text.contains("\"closeAction\": \"tray\""), "已知键要保留");
    }

    /// `locale` 是**受支持语言才算选择**：空串与已废弃语言一律归一为 None。
    ///
    /// 这一条守的是优先级链的前提（ADR 0008）——若 `nl` 被当成「显式选择」，
    /// 用户升级后会在系统是中文时看到英文界面（字典已删，fetch 404 后静默回落英文）。
    #[test]
    fn locale_only_accepts_supported_languages() {
        for ok in ["en", "zh-CN", "zh-TW"] {
            assert_eq!(
                normalize(&json!({"locale": ok})).locale.as_deref(),
                Some(ok),
                "{ok} 是受支持语言，应被保留"
            );
        }
        for bad in ["", "  ", "nl", "ja", "fa", "id", "tl", "zh", "EN"] {
            assert_eq!(
                normalize(&json!({"locale": bad})).locale,
                None,
                "{bad:?} 不该算一次显式选择"
            );
        }
        // 类型不对也回退「未选择」，不抛
        assert_eq!(normalize(&json!({"locale": 42})).locale, None);
        assert_eq!(normalize(&json!({"locale": null})).locale, None);
        // 首尾空白容忍（面板发的是干净值，但手改文件不该因此失效）
        assert_eq!(
            normalize(&json!({"locale": " zh-CN "})).locale.as_deref(),
            Some("zh-CN")
        );
    }

    /// `locale` 要能跨写盘往返保留（面板改语言 → 壳层重启后仍生效）。
    #[test]
    fn locale_roundtrips_through_disk() {
        let d = tmp("locale-roundtrip");
        write(&d, json!({"locale": "zh-TW"}));
        assert_eq!(read(&d).locale.as_deref(), Some("zh-TW"));
        // 改回「跟随系统」= 空串 → 落盘为 null（未选择）
        write(&d, json!({"locale": ""}));
        assert_eq!(read(&d).locale, None);
        // 与其它键互不干扰
        write(&d, json!({"closeAction": "tray", "locale": "en"}));
        let s = read(&d);
        assert_eq!(s.close_action, "tray");
        assert_eq!(s.locale.as_deref(), Some("en"));
    }

    #[test]
    fn roundtrip_preserves_every_known_key() {
        let d = tmp("roundtrip");
        let patch = json!({
            "closeAction": "tray", "checkUpdates": false,
            "lastCheckAt": "2026-10-08T00:00:00Z",
            "lastCheckResult": {"updateAvailable": false},
            "ignoredVersion": "9.9.9"
        });
        let written = write(&d, patch);
        let back = read(&d);
        assert_eq!(written.close_action, back.close_action);
        assert_eq!(back.close_action, "tray");
        assert!(!back.check_updates);
        assert_eq!(back.last_check_at.as_deref(), Some("2026-10-08T00:00:00Z"));
        assert_eq!(back.last_check_result.unwrap()["updateAvailable"], json!(false));
        assert_eq!(back.ignored_version.as_deref(), Some("9.9.9"));
    }

    /// 托盘用量四键：非法取值回退默认，合法取值跨写盘往返保留。
    #[test]
    fn tray_usage_keys_fall_back_and_roundtrip() {
        // 非法类型/取值回退默认
        let s = normalize(&json!({
            "trayUsageEnabled": "yes",
            "trayUsagePeriod": "hour",
            "trayUsageInterval": "10min",
            "trayUsageSource": "quantum",
        }));
        assert!(!s.tray_usage_enabled);
        assert_eq!(s.tray_usage_period, "day");
        assert_eq!(s.tray_usage_interval, "1min");
        assert_eq!(s.tray_usage_source, "gateway");

        // 合法取值全部保留并写盘往返
        let d = tmp("tray-usage-roundtrip");
        write(&d, json!({
            "trayUsageEnabled": true,
            "trayUsagePeriod": "week",
            "trayUsageInterval": "5min",
            "trayUsageSource": "local",
        }));
        let s = read(&d);
        assert!(s.tray_usage_enabled);
        assert_eq!(s.tray_usage_period, "week");
        assert_eq!(s.tray_usage_interval, "5min");
        assert_eq!(s.tray_usage_source, "local");
        // Current `gateway` value is accepted as-is.
        write(&d, json!({"trayUsageSource": "gateway"}));
        assert_eq!(read(&d).tray_usage_source, "gateway");
    }
}
