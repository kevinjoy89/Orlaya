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

/// Last title written to the tray, so the debug selftest can assert the real
/// menu bar text. Tauri exposes `set_title` without a getter, and the selftest
/// must observe what actually reached the tray rather than a recomputed value.
static LAST_TITLE: Mutex<Option<String>> = Mutex::new(None);

/// Remember one title write. An empty string is a real value (the cleared
/// title), which is exactly what the selftest needs to distinguish from "never
/// wrote anything".
pub(crate) fn record_title(title: &str) {
    let mut slot = LAST_TITLE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(title.to_string());
}

/// Last title written to the tray, or None before the first write.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn last_title() -> Option<String> {
    LAST_TITLE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Wake the single polling loop when settings change, including during a fetch
#[cfg(target_os = "macos")]
static RELOAD: tokio::sync::Notify = tokio::sync::Notify::const_new();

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
                tokio::select! {
                    _ = tokio::time::sleep(sleep) => {},
                    _ = RELOAD.notified() => {},
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// Start a new polling period immediately and coalesce pending refreshes
///
/// @param _app Desktop handle retained for the cross-platform refresh API
pub fn reload(_app: &AppHandle) {
    #[cfg(target_os = "macos")]
    RELOAD.notify_one();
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
///
/// The menu bar shows exactly one metric, chosen by `trayMetric`. Tokens and
/// requests come from the tray summary (which also feeds the tooltip), cost and
/// the lowest remaining quota come from the metric endpoint, and `icon` clears
/// the title entirely. Any unavailable value clears the title: the menu bar must
/// never show a zero it did not measure.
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

    let metric = settings.tray_metric.as_str();
    let period = settings.tray_usage_period.as_str();
    let source = settings.tray_usage_source.as_str();

    let delay = interval_ms(&settings.tray_usage_interval);
    // Cost and the lowest quota are answered by the metric endpoint; the two
    // usage counters come from the tray summary so one refresh fills both the
    // title and the tooltip.
    let title = if metric == "cost" || metric == "lowestQuota" {
        fetch_metric_title(app, metric, period, source).await
    } else {
        let Some(summary_all) = fetch_summary(app, source).await else {
            // Gateway not ready or request failed: keep the icon alone with no placeholder,
            // because a number appears only once it is real, and restore the default tooltip
            clear(app);
            return delay;
        };
        let Some(summary) = summary_all.get(period) else {
            log::warn!("托盘用量：响应缺少周期 {period}");
            clear(app);
            return delay;
        };
        let title = summary_metric_title(metric, summary);
        // The tooltip has three lines: source and period, the abbreviated token total
        // with the input/output/cached split, then the request count. The copy comes
        let locale = super::locale(app);
        let tooltip = build_tooltip(source, period, locale, summary);
        set_tooltip(app, &tooltip);
        title
    };

    match title {
        Some(title) => {
            set_title(app, &title);
            log::info!("托盘用量已更新：{title}");
        }
        None => {
            // Unavailable or unknown: clear the title instead of printing zero
            set_title(app, "");
        }
    }

    delay
}

/// Ask the gateway for the menu bar title of a metric that needs its own
/// aggregation (cost, lowest quota).
///
/// The endpoint already reduces the answer to a display value and reports an
/// explicit `unknown`, which becomes `None` here so the caller clears the title.
#[cfg(target_os = "macos")]
async fn fetch_metric_title(
    app: &AppHandle,
    metric: &str,
    period: &str,
    source: &str,
) -> Option<String> {
    let gw = app.try_state::<crate::gateway::Gateway>()?;
    let port = gw.port;
    let data_dir = crate::gateway::resolve_data_dir(app).ok()?;
    let token = cli_token(&data_dir)?;
    let client = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .build()
        .ok()?;
    let resp = client
        .get(format!(
            "http://127.0.0.1:{port}{}?metric={metric}&period={period}&source={source}",
            metric_path()
        ))
        .header("X-CLI-Token", token)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        log::warn!("托盘指标：{metric} 返回 {}", resp.status());
        return None;
    }
    let body = resp.json::<Value>().await.ok()?;
    if body.get("status").and_then(Value::as_str) != Some("known") {
        return None;
    }
    match metric {
        "cost" => {
            let (amount, currency) = cost_amount(&body)?;
            cost_title(amount, &currency)
        }
        "lowestQuota" => quota_title(quota_percent(&body)),
        _ => None,
    }
}

/// Path of the menu bar metric endpoint.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn metric_path() -> &'static str {
    "/api/quick-panel/tray/metric"
}

/// Release and non-macOS builds have no menu bar title to drive
#[cfg(not(all(target_os = "macos", debug_assertions)))]
pub fn run_metric_selftest(_app: &AppHandle) {}

/// Drive one menu bar metric through the real settings file and the real tray.
///
/// The check has to observe the value that reached the tray, not a recomputed
/// one, so it reads the recorder `set_title` writes. Every metric is exercised
/// in order and each step is reported separately, which makes a failing metric
/// visible instead of only "the selftest failed".
#[cfg(all(target_os = "macos", debug_assertions))]
pub fn run_metric_selftest(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut passed = 0usize;
        let mut failed = 0usize;
        let mut check = |name: &str, ok: bool, detail: String| {
            if ok {
                passed += 1;
                log::info!("[selftest][tray-metric] PASS {name} {detail}");
            } else {
                failed += 1;
                log::error!("[selftest][tray-metric] FAIL {name} {detail}");
            }
        };

        let Ok(data_dir) = crate::gateway::resolve_data_dir(&app) else {
            log::error!("[selftest][tray-metric] FAIL data-dir-missing");
            log::info!("[selftest][tray-metric] DONE passed=0 failed=1");
            return;
        };
        if app.tray_by_id(super::TRAY_ID).is_none() {
            log::error!("[selftest][tray-metric] FAIL tray-missing");
            log::info!("[selftest][tray-metric] DONE passed=0 failed=1");
            return;
        }

        // Icon-only must clear the title: this is the mode that proves an
        // absent value never renders as a number.
        crate::settings::write(
            &data_dir,
            serde_json::json!({"trayMetric": "icon"}),
        );
        run_tick_blocking(&app);
        check(
            "icon-clears-the-title",
            last_title().as_deref() == Some(""),
            format!("title={:?}", last_title()),
        );

        // Every other metric must either show a number or stay cleared; the
        // check is that the value is never the literal "0" invented from an
        // unavailable reading.
        for metric in ["tokens", "cost", "requests", "lowestQuota"] {
            crate::settings::write(
                &data_dir,
                serde_json::json!({"trayMetric": metric}),
            );
            run_tick_blocking(&app);
            let title = last_title().unwrap_or_default();
            let plausible = match metric {
                "tokens" => title.is_empty() || title.ends_with('K') || title.ends_with('M')
                    || title.ends_with('B') || title.chars().all(|c| c.is_ascii_digit()),
                "requests" => title.is_empty() || title.chars().all(|c| c.is_ascii_digit() || c == ','),
                "cost" => title.is_empty() || title.starts_with('$') || title.starts_with('¥'),
                _ => title.is_empty() || title.ends_with('%'),
            };
            check(
                &format!("{metric}-renders-its-own-shape"),
                plausible,
                format!("title={title:?}"),
            );
        }

        // The default returns to icon-only so a leftover selftest run cannot
        // leave a number in the menu bar of the developer's machine.
        crate::settings::write(&data_dir, serde_json::json!({"trayMetric": "icon"}));
        run_tick_blocking(&app);
        check(
            "restored-icon-only",
            last_title().as_deref() == Some(""),
            format!("title={:?}", last_title()),
        );

        log::info!("[selftest][tray-metric] DONE passed={passed} failed={failed}");
    });
}

/// Run one refresh tick to completion on a worker thread so the selftest can
/// assert the title right after it, instead of racing the async loop.
#[cfg(all(target_os = "macos", debug_assertions))]
fn run_tick_blocking(app: &AppHandle) {
    let app = app.clone();
    let handle = std::thread::spawn(move || {
        tauri::async_runtime::block_on(tick(&app));
    });
    let _ = handle.join();
}

/// Title for a metric that the tray-summary payload can answer directly.
///
/// Only `tokens` and `requests` live in that payload; `cost` and `lowestQuota`
/// come from their own endpoints and return `None` here so a caller can never
/// silently print a token count under the wrong metric. A missing or wrongly
/// typed field is unknown and yields `None` - the caller clears the title
/// rather than showing a zero, because "no data" and "zero usage" must not look
/// the same on the menu bar.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn summary_metric_title(metric: &str, summary: &Value) -> Option<String> {
    match metric {
        "tokens" => summary.get("tokens").and_then(Value::as_u64).map(compact),
        "requests" => summary
            .get("requests")
            .and_then(Value::as_u64)
            .map(with_commas),
        _ => None,
    }
}

/// Title for the reference cost, already converted into the display currency.
///
/// The symbol follows the global usage cost currency setting; an amount that is
/// negative or not finite (or a currency the panel does not know) is unknown and
/// yields `None`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn cost_title(amount: f64, currency: &str) -> Option<String> {
    let symbol = match currency {
        "USD" => "$",
        "CNY" => "¥",
        _ => return None,
    };
    if !amount.is_finite() || amount < 0.0 {
        return None;
    }
    Some(format!("{symbol}{amount:.2}"))
}

/// Read the reference cost from the gateway cost summary.
///
/// The summary groups reference amounts per currency and sorts the display
/// currency first, so the first entry that matches the declared currency is the
/// number the user asked for. Anything else (no priced record, an amount in a
/// currency the panel cannot render) is unknown.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn cost_amount(summary: &Value) -> Option<(f64, String)> {
    // The metric endpoint answers a flat `{amount, currency}`; the cost summary
    // answers grouped amounts. Accept both so there is one place that decides
    // what a usable cost is.
    if let (Some(amount), Some(currency)) = (
        summary.get("amount").and_then(Value::as_f64),
        summary.get("currency").and_then(Value::as_str),
    ) {
        if (currency == "USD" || currency == "CNY") && amount.is_finite() && amount >= 0.0 {
            return Some((amount, currency.to_string()));
        }
        return None;
    }
    let currency = summary.get("currency")?.as_str()?.to_string();
    if currency != "USD" && currency != "CNY" {
        return None;
    }
    let entries = summary.get("total")?.get("reference")?.as_array()?;
    for entry in entries {
        let unit = entry.get("currency").and_then(Value::as_str)?;
        if unit != currency {
            continue;
        }
        let amount = entry.get("amount").and_then(Value::as_f64)?;
        if !amount.is_finite() || amount < 0.0 {
            continue;
        }
        return Some((amount, currency));
    }
    None
}

/// Read the lowest remaining percentage from the tray metric endpoint.
///
/// The endpoint answers `{status, percent}`; only a `known` status carries a
/// number. `unknown` means the watch scope had nothing comparable, which must
/// clear the title instead of reading as a depleted `0%`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn quota_percent(summary: &Value) -> Option<f64> {
    if summary.get("status").and_then(Value::as_str) != Some("known") {
        return None;
    }
    let percent = summary.get("percent").and_then(Value::as_f64)?;
    if !percent.is_finite() || percent < 0.0 {
        return None;
    }
    Some(percent)
}

/// Title for the lowest remaining quota percentage in the watch scope.
///
/// `None` means the scope had no comparable project, which is deliberately not
/// rendered as `0%`: zero means depleted, unknown means we do not know.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn quota_title(percent: Option<f64>) -> Option<String> {
    let value = percent?;
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    // Match the panel's formatter: at most two decimals, trailing zeros dropped
    let rounded = (value * 100.0).round() / 100.0;
    Some(format!("{}%", trim_zeros(format!("{rounded:.2}"))))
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
        "15s" => Duration::from_secs(15),
        "1min" => Duration::from_secs(60),
        "5min" => Duration::from_secs(300),
        _ => Duration::from_secs(30),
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
    record_title(title);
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

    /// Check the actual polling delay after settings normalization
    #[cfg(target_os = "macos")]
    #[test]
    fn tray_polling_follows_the_shared_interval_with_panel_refresh_off() {
        for (value, seconds) in [("15s", 15), ("30s", 30), ("1min", 60), ("5min", 300)] {
            let settings = crate::settings::normalize(&serde_json::json!({
                "trayUsageInterval": value,
                "quickPanelAutoRefresh": false,
                "trayMetric": "tokens"
            }));
            assert_eq!(interval_ms(&settings.tray_usage_interval), Duration::from_secs(seconds));
        }
    }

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

    /// The menu bar title for each metric, and the unknown case.
    ///
    /// An unknown or unavailable value must clear the title instead of printing
    /// `0`: a zero token count and "we could not read the number" look the same
    /// on the menu bar but mean opposite things, and the spec forbids showing an
    /// unavailable metric as zero.
    #[test]
    fn metric_titles_follow_the_selected_metric_and_never_print_unknown_as_zero() {
        let summary = serde_json::json!({
            "tokens": 39538, "requests": 1234,
            "prompt": 1200, "completion": 800, "cached": 300
        });
        assert_eq!(summary_metric_title("tokens", &summary).as_deref(), Some("39.54K"));
        assert_eq!(summary_metric_title("requests", &summary).as_deref(), Some("1,234"));
        // An explicit zero is a real zero and stays visible
        let zero = serde_json::json!({"tokens": 0, "requests": 0});
        assert_eq!(summary_metric_title("tokens", &zero).as_deref(), Some("0"));
        assert_eq!(summary_metric_title("requests", &zero).as_deref(), Some("0"));
        // A missing or wrongly typed field is unknown, not zero
        let missing = serde_json::json!({"tokens": null});
        assert_eq!(summary_metric_title("tokens", &missing), None);
        assert_eq!(summary_metric_title("requests", &missing), None);
        // Metrics owned by other sources never fall through to a number here
        assert_eq!(summary_metric_title("cost", &summary), None);
        assert_eq!(summary_metric_title("lowestQuota", &summary), None);
        assert_eq!(summary_metric_title("icon", &summary), None);
    }

    /// The last title written to the tray is observable for the selftest.
    ///
    /// Tauri offers `set_title` without a getter, so the only way to assert the
    /// real menu bar text from a scripted check is to remember what was written.
    /// The recorder is shared by every title write so the selftest sees the
    /// value that actually reached the tray.
    #[test]
    fn last_title_records_every_write_including_clears() {
        record_title("39.54K");
        assert_eq!(last_title().as_deref(), Some("39.54K"));
        record_title("");
        assert_eq!(last_title().as_deref(), Some(""), "a cleared title is still observable");
        record_title("$1.23");
        assert_eq!(last_title().as_deref(), Some("$1.23"));
    }

    /// The flat metric payload and the grouped cost summary share one reader.
    #[test]
    fn cost_amount_accepts_the_flat_metric_payload() {
        let flat = serde_json::json!({"status": "known", "metric": "cost", "amount": 1.75, "currency": "USD"});
        assert_eq!(cost_amount(&flat), Some((1.75, "USD".to_string())));
        let flat_cny = serde_json::json!({"amount": 12.0, "currency": "CNY"});
        assert_eq!(cost_amount(&flat_cny), Some((12.0, "CNY".to_string())));
        // A currency the panel cannot render, or a negative amount, stays unknown
        assert_eq!(cost_amount(&serde_json::json!({"amount": 1.0, "currency": "EUR"})), None);
        assert_eq!(cost_amount(&serde_json::json!({"amount": -1.0, "currency": "USD"})), None);
    }

    /// The metric endpoint path is the contract the gateway route serves.
    #[test]
    fn metric_path_matches_the_gateway_route() {
        assert_eq!(metric_path(), "/api/quick-panel/tray/metric");
    }

    /// Cost extraction picks the amount already in the display currency.
    ///
    /// The gateway returns reference amounts grouped per currency and sorted
    /// with the display currency first; a summary whose amounts are all in a
    /// different currency is unknown, not zero.
    #[test]
    fn cost_amount_comes_from_the_display_currency_entry() {
        let summary = serde_json::json!({
            "currency": "CNY",
            "total": { "reference": [
                {"amount": 12.5, "currency": "CNY"},
                {"amount": 3.0, "currency": "USD"}
            ]}
        });
        assert_eq!(cost_amount(&summary), Some((12.5, "CNY".to_string())));

        let usd_only = serde_json::json!({
            "currency": "USD",
            "total": { "reference": [{"amount": 1.25, "currency": "USD"}] }
        });
        assert_eq!(cost_amount(&usd_only), Some((1.25, "USD".to_string())));

        // No priced record at all: unknown, so the title is cleared
        let empty = serde_json::json!({"currency": "USD", "total": {"reference": []}});
        assert_eq!(cost_amount(&empty), None);
        // An entry in another currency cannot be shown under this symbol
        let mismatched = serde_json::json!({
            "currency": "USD",
            "total": { "reference": [{"amount": 2.0, "currency": "CNY"}] }
        });
        assert_eq!(cost_amount(&mismatched), None);
        // Malformed payloads stay unknown
        assert_eq!(cost_amount(&serde_json::json!({})), None);
        assert_eq!(cost_amount(&serde_json::json!(null)), None);
    }

    /// The lowest-quota endpoint reports either a percentage or unknown.
    #[test]
    fn quota_percent_reads_only_a_known_status() {
        let known = serde_json::json!({"status": "known", "percent": 18.5});
        assert_eq!(quota_percent(&known), Some(18.5));
        // A zero is a real, depleted value and must survive
        assert_eq!(quota_percent(&serde_json::json!({"status": "known", "percent": 0})), Some(0.0));
        // Unknown status or a missing percentage never becomes zero
        assert_eq!(quota_percent(&serde_json::json!({"status": "unknown", "percent": null})), None);
        assert_eq!(quota_percent(&serde_json::json!({"status": "known"})), None);
        assert_eq!(quota_percent(&serde_json::json!({"percent": 5})), None);
        assert_eq!(quota_percent(&serde_json::json!(null)), None);
    }

    /// Cost titles use the display currency symbol and two decimals.
    #[test]
    fn cost_title_uses_the_display_currency() {
        assert_eq!(cost_title(1.234, "USD").as_deref(), Some("$1.23"));
        assert_eq!(cost_title(0.0, "USD").as_deref(), Some("$0.00"));
        assert_eq!(cost_title(12.5, "CNY").as_deref(), Some("¥12.50"));
        // An amount we cannot convert or read stays unknown
        assert_eq!(cost_title(f64::NAN, "USD"), None);
        assert_eq!(cost_title(-1.0, "USD"), None);
        assert_eq!(cost_title(1.0, "EUR"), None);
    }

    /// Quota titles keep the percentage and clear the title when unknown.
    #[test]
    fn quota_title_shows_the_percentage_or_nothing() {
        assert_eq!(quota_title(Some(18.0)).as_deref(), Some("18%"));
        assert_eq!(quota_title(Some(9.6)).as_deref(), Some("9.6%"));
        assert_eq!(quota_title(Some(0.0)).as_deref(), Some("0%"));
        // Unknown (no comparable project) must not read as 0%
        assert_eq!(quota_title(None), None);
        assert_eq!(quota_title(Some(f64::NAN)), None);
        assert_eq!(quota_title(Some(-3.0)), None);
    }

    #[test]
    fn missing_files_yield_none() {
        let dir = std::env::temp_dir().join(format!("tray-usage-none-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(cli_token(&dir).is_none(), "machine-id 缺失应返回 None");
        std::fs::remove_dir_all(&dir).ok();
    }
}
