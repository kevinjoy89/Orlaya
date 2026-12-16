use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

fn numeric(value: Option<&Value>) -> Option<f64> {
    let v = value?;
    let n = v.as_f64().or_else(|| v.as_str()?.parse().ok())?;
    n.is_finite().then_some(n)
}

fn timestamp(value: Option<&Value>) -> i64 {
    value
        .and_then(Value::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis())
        .unwrap_or(0)
}

fn detail_row(detail: &Value, minutes: i64, id: &str) -> Option<Value> {
    let limit = numeric(detail.get("limit"))?;
    let used =
        numeric(detail.get("used")).or_else(|| Some(limit - numeric(detail.get("remaining"))?))?;
    if limit <= 0.0 || used < 0.0 {
        return None;
    }
    Some(
        json!({"used_percent": (used / limit * 100.0).clamp(0.0, 100.0),
        "window_minutes": minutes, "resets_at_ms": timestamp(detail.get("resetTime")), "id": id}),
    )
}

fn membership_plan(level: &str) -> Option<&'static str> {
    match level {
        "LEVEL_FREE" => Some("free"),
        "LEVEL_BASIC" => Some("Moderato"),
        "LEVEL_INTERMEDIATE" => Some("Allegretto"),
        "LEVEL_ADVANCED" => Some("Allegro"),
        "LEVEL_STANDARD" => Some("Vivace"),
        _ => None,
    }
}

fn quota_rows(body: &Value) -> Vec<Value> {
    let mut rows = Vec::new();
    if let Some(row) = body
        .get("usage")
        .or_else(|| body.get("totalQuota"))
        .and_then(|d| detail_row(d, 10080, "weekly"))
    {
        rows.push(row);
    }
    if let Some(limits) = body.get("limits").and_then(Value::as_array) {
        for item in limits {
            let window = &item["window"];
            let Some(duration) = window
                .get("duration")
                .and_then(Value::as_i64)
                .filter(|n| *n > 0)
            else {
                continue;
            };
            let minutes = match window.get("timeUnit").and_then(Value::as_str) {
                Some("TIME_UNIT_MINUTE") => duration,
                Some("TIME_UNIT_HOUR") => duration.saturating_mul(60),
                Some("TIME_UNIT_DAY") => duration.saturating_mul(1440),
                _ => continue,
            };
            if let Some(row) = item
                .get("detail")
                .and_then(|d| detail_row(d, minutes, &format!("window-{minutes}")))
            {
                rows.push(row);
            }
        }
    }
    if let Some(usages) = body.get("usages").and_then(Value::as_object) {
        for (key, minutes, label) in [
            ("limit_5h", 300, "5-hour limit"),
            ("limit_7d", 10080, "Weekly limit"),
            ("limit_month_total", 0, "Monthly total"),
            ("limit_month_code", 0, "Monthly coding"),
        ] {
            if (key == "limit_5h" && rows.iter().any(|r| r["window_minutes"] == 300))
                || (key == "limit_7d" && rows.iter().any(|r| r["id"] == "weekly"))
            {
                continue;
            }
            let Some(entry) = usages.get(key) else {
                continue;
            };
            let Some(ratio) = numeric(entry.get("used_ratio")) else {
                continue;
            };
            rows.push(json!({"used_percent": (ratio * 100.0).clamp(0.0, 100.0),
                "window_minutes": minutes, "resets_at_ms": timestamp(entry.get("reset_time")),
                "label": label, "id": key}));
        }
    }
    if let Some(level) = body
        .pointer("/user/membership/level")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let mut meta = json!({
            "kind": "meta",
            "id": "meta-membership",
            "membership_level": level,
        });
        if let Some(plan) = membership_plan(level) {
            meta["plan"] = json!(plan);
        }
        rows.push(meta);
    }
    rows
}

fn approved_url(config: &str) -> Option<&'static str> {
    let config: toml::Value = toml::from_str(config).ok()?;
    let base = config
        .get("providers")?
        .get("managed:kimi-code")?
        .get("base_url")?
        .as_str()?;
    match base.trim_end_matches('/') {
        "https://api.kimi.com/coding/v1" => Some("https://api.kimi.com/coding/v1/usages"),
        "https://api.kimi.ai/coding/v1" => Some("https://api.kimi.ai/coding/v1/usages"),
        _ => None,
    }
}

fn read_credential(root: &Path) -> Option<(String, &'static str)> {
    let url = approved_url(&std::fs::read_to_string(root.join("config.toml")).ok()?)?;
    let credential = [
        "credentials/kimi-code.json",
        "credentials/managed:kimi-code.json",
    ]
    .iter()
    .find_map(|p| {
        std::fs::read(root.join(p))
            .ok()
            .and_then(|v| serde_json::from_slice::<Value>(&v).ok())
    })?;
    let token = credential.get("access_token")?.as_str()?.trim();
    (!token.is_empty() && !token.chars().any(char::is_control)).then(|| (token.to_owned(), url))
}

fn desktop_credential() -> Option<(String, &'static str)> {
    let path = std::env::var_os("KIMI_DESKTOP_CONFIG")
        .map(std::path::PathBuf::from)
        .or_else(|| Some(dirs::data_dir()?.join("kimi-desktop/daimon-share/daimon/config.json")))?;
    let config: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let credential = config.pointer("/credentials/kimiCode")?;
    let token = credential.get("apiKey")?.as_str()?.trim();
    let url = match credential
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("https://api.kimi.com/coding/v1")
        .trim_end_matches('/')
    {
        "https://agent-gw.kimi.com/coding/v1" => "https://agent-gw.kimi.com/coding/v1/usages",
        "https://api.kimi.com/coding/v1" => "https://api.kimi.com/coding/v1/usages",
        "https://api.kimi.ai/coding/v1" => "https://api.kimi.ai/coding/v1/usages",
        _ => return None,
    };
    (!token.is_empty() && !token.chars().any(char::is_control)).then(|| (token.to_owned(), url))
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    if tool != "kimicode" {
        return Vec::new();
    }
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let override_root = std::env::var_os("KIMI_CODE_HOME").filter(|s| !s.is_empty());
    let root = override_root
        .as_ref()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join(".kimi-code"));
    let cli = read_credential(&root).or_else(|| {
        if override_root.is_some() {
            None
        } else {
            read_credential(&home.join(".kimi"))
        }
    });
    cli.map(query)
        .filter(|rows| !rows.is_empty())
        .or_else(|| {
            if override_root.is_some() {
                return None;
            }
            desktop_credential().map(query)
        })
        .unwrap_or_default()
}

fn query((token, url): (String, &str)) -> Vec<Value> {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .redirects(0)
        .build()
        .get(url)
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .ok()
        .and_then(|r| r.into_json::<Value>().ok())
        .map(|body| quota_rows(&body))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_untrusted_destinations() {
        assert!(approved_url(
            "[providers.\"managed:kimi-code\"]\nbase_url='https://attacker.test/coding/v1'"
        )
        .is_none());
        assert_eq!(
            approved_url(
                "[providers.\"managed:kimi-code\"]\nbase_url='https://api.kimi.ai/coding/v1'"
            ),
            Some("https://api.kimi.ai/coding/v1/usages")
        );
    }

    #[test]
    fn parses_windows_and_prefers_actual_counts_over_stale_ratios() {
        let rows = quota_rows(
            &json!({"limits": [{"window": {"duration":300,"timeUnit":"TIME_UNIT_MINUTE"}, "detail": {"limit":"100","used":"75","resetTime":"2026-12-01T00:00:00Z"}}],
            "usages": {"limit_5h":{"used_ratio":0},"limit_month_total":{"used_ratio":0.3}}}),
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["used_percent"], 75.0);
        assert_eq!(rows[0]["resets_at_ms"], 1796083200000_i64);
        assert_eq!(rows[1]["used_percent"], 30.0);
    }

    #[test]
    fn records_free_membership_metadata_from_user_profile() {
        let rows = quota_rows(&json!({
            "user": { "membership": { "level": "LEVEL_FREE" } },
            "totalQuota": { "limit": "100", "remaining": "100", "resetTime": "2026-12-08T08:30:29Z" }
        }));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], "weekly");
        assert_eq!(rows[1]["kind"], "meta");
        assert_eq!(rows[1]["membership_level"], "LEVEL_FREE");
        assert_eq!(rows[1]["plan"], "free");
    }
}
