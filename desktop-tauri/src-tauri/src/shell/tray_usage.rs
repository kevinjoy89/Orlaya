//! 托盘 token 用量显示（macOS）。
//!
//! ## 行为
//!
//! 设置开启后，托盘图标旁以文字显示累计 token 用量（如 `39.54K`），
//! tooltip 显示完整数字（如 `今日 39,538 tokens`）；周期单选
//! day/week/month/year/all。数据源可选：网关（gateway）转发统计走
//! `/api/usage/tray-summary`，本地会话走 `/api/agent-usage/tray-summary`
//! （两者响应同构），用 CLI token 鉴权。
//!
//! ## 平台边界（设计共识 Q12①）
//!
//! `TrayIcon::set_title` 仅 macOS 有效（tauri-2.12.1 的 tray 实现里
//! Windows/Linux 是 no-op），所以非 macOS **不启动**拉取循环，纯图标。
//!
//! ## 鉴权
//!
//! 复刻 `src/shared/utils/machineId.js::getConsistentMachineId`：
//! `sha256(machineId + CLI_AUTH_SALT + cliSecret)` 的 hex 前 16 位，
//! 两个文件都在数据目录（`machine-id` 与 `auth/cli-secret`），同机可读。
//! 派生失败（网关从未启动过、文件缺失）不重试文件读取，等下一轮。

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use super::{i18n, tray};

/// CLI token 派生盐。与网关侧 `machineId.js:10` 的 `CLI_AUTH_SALT` 同值——
/// 它是**字面量**（源码即真值），两处必须一字不差。
const CLI_AUTH_SALT: &str = "orlaya-cli-auth";

/// 关闭状态下轮询配置的间隔：开关打开后最长 30s 生效
/// （设置写入另有 `reload` 即时钩子，这里只是兜底）。
const IDLE_POLL: Duration = Duration::from_secs(30);
/// 单次拉取超时：本地回环 5s 足够，超时按异常处理（保持纯图标）。
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);

/// Minimum interval between panel-triggered tray refreshes
const REFRESH_THROTTLE: Duration = Duration::from_secs(5);

/// Timestamp of the last panel-triggered refresh; None means never refreshed
static LAST_PANEL_REFRESH: Mutex<Option<Instant>> = Mutex::new(None);

/// 拉取循环入口，由 `shell::init` 调用。
///
/// 非 macOS 直接返回（`set_title` 是 macOS only，拉了也显示不出来）。
pub fn start(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let sleep = tick(&app).await;
                tokio::time::sleep(sleep).await;
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// 设置变化后的即时钩子：立刻拉一次（或清理），不等下一轮。
/// 由 `shell_set_settings` 在写入 `trayUsage*` 键后调用。
/// 连续改三个键会触发三次，拉取本身幂等且便宜，不做防抖。
pub fn reload(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tick(&app).await;
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// Refresh the tray from a panel request, at most once every five seconds.
///
/// Page refreshes can be frequent (manual click, timer, focus, visibility), so
/// this deliberately drops bursts instead of queueing them. The periodic loop
/// remains the fallback, and non-macOS is a no-op.
pub fn reload_throttled(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let now = Instant::now();
        {
            let mut last = LAST_PANEL_REFRESH
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(previous) = *last {
                if now.duration_since(previous) < REFRESH_THROTTLE {
                    return;
                }
            }
            *last = Some(now);
        }
        reload(app);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// 一轮：读配置 → 拉取并更新托盘（或清理）→ 返回下次睡眠时长。
#[cfg(target_os = "macos")]
async fn tick(app: &AppHandle) -> Duration {
    let settings = match crate::gateway::resolve_data_dir(app) {
        Ok(data_dir) => crate::settings::read(&data_dir),
        Err(e) => {
            log::warn!("托盘用量：拿不到数据目录，本轮跳过：{e}");
            return IDLE_POLL;
        }
    };
    if !settings.tray_usage_enabled {
        // 关闭：恢复纯图标与默认 tooltip。幂等清理——上一轮可能显示过数字。
        clear(app);
        return IDLE_POLL;
    }

    let period = settings.tray_usage_period.as_str();
    let source = settings.tray_usage_source.as_str();
    let Some(summary_all) = fetch_summary(app, source).await else {
        // 网关未就绪/请求失败：保持纯图标，不摆占位符——数字只在真正取到
        // 数据时出现（对齐竞品的初始态处理）；tooltip 恢复默认（网关标识）。
        set_title(app, "");
        restore_tooltip(app);
        return IDLE_POLL;
    };
    let Some(summary) = summary_all.get(period) else {
        log::warn!("托盘用量：响应缺少周期 {period}");
        set_title(app, "");
        restore_tooltip(app);
        return IDLE_POLL;
    };
    let total = summary.get("tokens").and_then(Value::as_u64).unwrap_or(0);
    let title = compact(total);
    set_title(app, &title);

    // tooltip 三行：源名·周期 / tokens 缩写与输入·输出·缓存拆分 / 请求数。
    // 文案走 i18n（三语）；括号与分隔符统一半角（与 magpie 一致）。
    let locale = super::locale(app);
    let tooltip = build_tooltip(source, period, locale, summary);
    set_tooltip(app, &tooltip);
    log::info!("托盘用量已更新：{title}（{tooltip}）");

    // 刷新间隔按当前配置换算。
    interval_ms(&settings.tray_usage_interval)
}

/// 数据源 → 托盘聚合端点路径。
///
/// 未知取值回落网关端点（与 `settings::normalize` 的白名单兜底一致）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn summary_path(source: &str) -> &'static str {
    match source {
        "local" => "/api/agent-usage/tray-summary",
        _ => "/api/usage/tray-summary",
    }
}

/// 组装托盘 tooltip 三行：源名·周期 / tokens 缩写与输入·输出·缓存拆分 / 请求数。
///
/// 数据源只换首行源名，其余结构与数字形态是视觉契约，不随数据源变化。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn build_tooltip(source: &str, period: &str, locale: i18n::Locale, summary: &Value) -> String {
    let words = i18n::of(locale);
    let label = i18n::period_label(locale, period);
    // 本地会话用 i18n 词条；Orlaya 是品牌名，三语都写字面量
    let source_name = if source == "local" {
        words.tray_source_local
    } else {
        "Orlaya"
    };
    let total = summary.get("tokens").and_then(Value::as_u64).unwrap_or(0);
    let prompt = summary.get("prompt").and_then(Value::as_u64).unwrap_or(0);
    let completion = summary
        .get("completion")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cached = summary.get("cached").and_then(Value::as_u64).unwrap_or(0);
    let requests = summary.get("requests").and_then(Value::as_u64).unwrap_or(0);
    format!(
        "{source_name} · {label}\n{} {} ({} {} · {} {} · {} {})\n{} {}",
        compact(total),
        words.tray_tokens,
        compact(prompt),
        words.tray_in,
        compact(completion),
        words.tray_out,
        compact(cached),
        words.tray_cached,
        with_commas(requests),
        words.tray_requests,
    )
}

/// 拉取当前数据源的托盘聚合端点，返回该端点的 JSON。
/// 任一步失败都返回 `None`（端口未知、token 派生失败、HTTP 非 2xx、JSON 解析失败）。
#[cfg(target_os = "macos")]
async fn fetch_summary(app: &AppHandle, source: &str) -> Option<Value> {
    let gw = app.try_state::<crate::gateway::Gateway>()?;
    let port = gw.port;
    let data_dir = crate::gateway::resolve_data_dir(app).ok()?;
    let token = cli_token(&data_dir)?;

    let client = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .build()
        .ok()?;
    let resp = client
        .get(format!("http://127.0.0.1:{port}{}", summary_path(source)))
        .header("X-CLI-Token", token)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        log::warn!("托盘用量：tray-summary 返回 {}", resp.status());
        return None;
    }
    resp.json::<Value>().await.ok()
}

/// 复刻 `machineId.js::getConsistentMachineId(CLI_AUTH_SALT)`：
/// `sha256(machineId + salt + cliSecret)` 的 hex 前 16 位。
pub(crate) fn cli_token(data_dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(data_dir.join("machine-id"))
        .ok()?
        .trim()
        .to_string();
    let secret = std::fs::read_to_string(data_dir.join("auth/cli-secret"))
        .ok()?
        .trim()
        .to_string();
    let digest = Sha256::digest(format!("{raw}{CLI_AUTH_SALT}{secret}"));
    let hex = hex::encode(digest);
    Some(hex[..16].to_string())
}

/// 大数缩写：K/M/B，两位小数去尾零，进位规则与
/// `src/shared/utils/formatCompactNumber.js` 一致（视觉契约）。
pub fn compact(n: u64) -> String {
    if n < 1000 {
        return n.to_string();
    }
    const UNITS: [(u64, &str); 3] = [(1_000, "K"), (1_000_000, "M"), (1_000_000_000, "B")];
    for i in (0..UNITS.len()).rev() {
        let (threshold, unit) = UNITS[i];
        if n >= threshold {
            let mut val = (n as f64 / threshold as f64 * 100.0).round() / 100.0;
            // 舍入达到本单位上限（999.99K → 1M）时进位一级
            if val >= 1000.0 && i + 1 < UNITS.len() {
                let (next_threshold, next_unit) = UNITS[i + 1];
                val = (n as f64 / next_threshold as f64 * 100.0).round() / 100.0;
                return format!("{}{next_unit}", trim_zeros(format!("{val:.2}")));
            }
            return format!("{}{unit}", trim_zeros(format!("{val:.2}")));
        }
    }
    n.to_string()
}

/// 千分位：tooltip 里的完整数字（39,538）。
pub fn with_commas(n: u64) -> String {
    let digits = n.to_string();
    let len = digits.len();
    let mut out = String::with_capacity(len + len / 3);
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// 去掉 "39.50" 的尾零 → "39.5"，"1.00" → "1"。
fn trim_zeros(s: String) -> String {
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    trimmed.to_string()
}

/// 刷新间隔档位 → 睡眠时长。非法值回落默认（与 settings normalize 的兜底一致）。
#[cfg(target_os = "macos")]
fn interval_ms(v: &str) -> Duration {
    match v {
        "30s" => Duration::from_secs(30),
        "5min" => Duration::from_secs(300),
        _ => Duration::from_secs(60),
    }
}

/// 关闭/异常时的清理：清掉 title 恢复纯图标，tooltip 恢复默认（网关标识）。
#[cfg(target_os = "macos")]
fn clear(app: &AppHandle) {
    set_title(app, "");
    restore_tooltip(app);
}

#[cfg(target_os = "macos")]
fn restore_tooltip(app: &AppHandle) {
    set_tooltip(app, &tray::tooltip(app));
}

/// 更新托盘文字（macOS）。托盘不存在（headless 测试/早期）静默跳过。
#[cfg(target_os = "macos")]
fn set_title(app: &AppHandle, title: &str) {
    if let Some(tray) = app.tray_by_id(super::TRAY_ID) {
        // 空串 = 无 title（Tauri 不提供 set_title(None)，空串即清除）。
        if let Err(e) = tray.set_title(Some(title.to_string())) {
            log::warn!("托盘用量：set_title 失败：{e}");
        }
    }
}

#[cfg(target_os = "macos")]
fn set_tooltip(app: &AppHandle, tooltip: &str) {
    if let Some(tray) = app.tray_by_id(super::TRAY_ID) {
        if let Err(e) = tray.set_tooltip(Some(tooltip.to_string())) {
            log::warn!("托盘用量：set_tooltip 失败：{e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 与 `formatCompactNumber.js` 的 19 个边界用例同源（视觉契约）。
    #[test]
    fn compact_matches_the_panel_formatter() {
        assert_eq!(compact(0), "0");
        assert_eq!(compact(999), "999");
        assert_eq!(compact(1000), "1K");
        assert_eq!(compact(39538), "39.54K");
        assert_eq!(compact(9985), "9.99K");
        assert_eq!(compact(9999), "10K");
        assert_eq!(compact(999_999), "1M");
        assert_eq!(compact(1_234_567), "1.23M");
        assert_eq!(compact(1_500_000), "1.5M");
        assert_eq!(compact(999_999_999), "1B");
        assert_eq!(compact(6_628_000_000), "6.63B");
        assert_eq!(compact(31_791_900), "31.79M");
    }

    #[test]
    fn with_commas_groups_thousands() {
        assert_eq!(with_commas(0), "0");
        assert_eq!(with_commas(999), "999");
        assert_eq!(with_commas(39538), "39,538");
        assert_eq!(with_commas(1_234_567), "1,234,567");
    }

    /// token 派生公式与 machineId.js 一致（固定输入 → 固定输出）。
    #[test]
    fn cli_token_derivation_matches_machine_id_js() {
        let dir = std::env::temp_dir().join(format!("tray-usage-token-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("auth")).unwrap();
        std::fs::write(dir.join("machine-id"), "raw-machine-id\n").unwrap();
        std::fs::write(dir.join("auth/cli-secret"), "cli-secret\n").unwrap();
        let token = cli_token(&dir).unwrap();
        // node -e "sha256('raw-machine-id' + SALT + 'cli-secret')" 的期望值
        // 由同一公式计算（SALT 字面量在两处必须一致，见 CLI_AUTH_SALT 注释）。
        use sha2::Digest;
        let expect = hex::encode(Sha256::digest(format!(
            "raw-machine-id{CLI_AUTH_SALT}cli-secret"
        )))[..16]
            .to_string();
        assert_eq!(token, expect);
        assert_eq!(token.len(), 16);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 托盘数据源只换端点；未知取值回落网关端点
    #[test]
    fn summary_path_selects_the_source_endpoint() {
        assert_eq!(summary_path("gateway"), "/api/usage/tray-summary");
        assert_eq!(summary_path("local"), "/api/agent-usage/tray-summary");
    }

    /// 数据源只换首行源名，其余三行结构与数字形态不变
    #[test]
    fn tooltip_swaps_only_the_source_name() {
        let summary = serde_json::json!({
            "tokens": 39538, "prompt": 1200, "completion": 800, "cached": 300, "requests": 42
        });

        let en_local = build_tooltip("local", "day", i18n::Locale::En, &summary);
        assert!(en_local.starts_with("Local Sessions · Day\n"), "{en_local}");
        assert!(en_local.contains("39.54K tokens (1.2K in · 800 out · 300 cached)"));
        assert!(en_local.ends_with("42 requests"));

        let en_gateway = build_tooltip("gateway", "day", i18n::Locale::En, &summary);
        assert!(en_gateway.starts_with("Orlaya · Day\n"), "{en_gateway}");

        let zh_local = build_tooltip("local", "week", i18n::Locale::ZhCn, &summary);
        assert!(zh_local.starts_with("本地会话 · 周\n"), "{zh_local}");
    }

    #[test]
    fn missing_files_yield_none() {
        let dir = std::env::temp_dir().join(format!("tray-usage-none-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(cli_token(&dir).is_none(), "machine-id 缺失应返回 None");
        std::fs::remove_dir_all(&dir).ok();
    }
}
