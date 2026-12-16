use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};

const ATOM_STATUS: &str = "https://api.gitcode.com/api/v5/coding-plan/status-v2";

fn access_token(raw: &str) -> Option<String> {
    // Restrict parsing to the top-level string; nested fields cannot override it
    for line in raw.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            break;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if key.trim() != "access_token" {
            continue;
        }
        let value = value.trim();
        let parsed = if value.starts_with('"') {
            let mut stream = serde_json::Deserializer::from_str(value).into_iter::<String>();
            stream.next()?.ok()?
        } else {
            let value = value.strip_prefix('\'')?;
            value.split_once('\'')?.0.to_owned()
        };
        return (!parsed.is_empty() && !parsed.contains(['\r', '\n'])).then_some(parsed);
    }
    None
}

fn atom_home() -> Option<PathBuf> {
    std::env::var_os("ATOMCODE_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".atomcode")))
}

fn window(window: &Value, index: usize) -> Option<Value> {
    if window.get("placeholder").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    if window
        .get("show_enable")
        .is_some_and(|v| v.as_i64() == Some(0) || v.as_bool() == Some(false))
    {
        return None;
    }
    let percent = if window.get("quota_exhausted").and_then(Value::as_bool) == Some(true) {
        100.0
    } else if let Some(percent) = window.get("usage_percent").and_then(Value::as_f64) {
        percent
    } else {
        let used = window.get("calls_used")?.as_f64()?;
        let limit = window.get("call_limit")?.as_f64()?;
        if !limit.is_finite() || limit <= 0.0 {
            return None;
        }
        used / limit * 100.0
    };
    if !percent.is_finite() || !(0.0..=100.0).contains(&percent) {
        return None;
    }
    let hours = window
        .get("window_hours")
        .and_then(Value::as_f64)
        .filter(|h| h.is_finite() && *h > 0.0 && *h <= 8760.0)
        .unwrap_or(0.0);
    let minutes = (hours * 60.0).round() as i64;
    let reset = window
        .get("reset_at")
        .and_then(Value::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis())
        .unwrap_or(0);
    let label = if minutes > 0 {
        format!("{hours}h")
    } else {
        "CodingPlan".to_string()
    };
    Some(
        json!({"id":format!("window-{index}"), "label":label, "used_percent":percent, "window_minutes":minutes, "resets_at_ms":reset}),
    )
}

fn atom_samples(body: &Value) -> Vec<Value> {
    let body = body.get("data").filter(|v| v.is_object()).unwrap_or(body);
    if body
        .pointer("/current_usage/placeholder")
        .and_then(Value::as_bool)
        == Some(true)
    {
        return vec![];
    }
    let rows: Vec<_> = body
        .get("rate_limit_windows")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(index, item)| window(item, index))
        .collect();
    if !rows.is_empty() {
        return rows;
    }
    body.get("current_usage")
        .and_then(|usage| window(usage, 0))
        .into_iter()
        .collect()
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    if tool != "atomcode" {
        return vec![];
    }
    let Some(token) = atom_home()
        .and_then(|path| std::fs::read_to_string(path.join("auth.toml")).ok())
        .and_then(|raw| access_token(&raw))
    else {
        return vec![];
    };
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    agent
        .get(ATOM_STATUS)
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .ok()
        .and_then(|response| response.into_json::<Value>().ok())
        .map(|body| atom_samples(&body))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_only_top_level_token() {
        assert_eq!(
            access_token("access_token = \"example\"\n[user]\naccess_token=\"wrong\""),
            Some("example".into())
        );
        assert_eq!(access_token("[user]\naccess_token=\"wrong\""), None);
        assert_eq!(access_token("access_token=\"bad\\nheader\""), None);
    }
    #[test]
    fn parses_real_windows_without_fabricating_placeholder_quota() {
        let rows = atom_samples(
            &json!({"rate_limit_windows":[{"window_hours":5,"calls_used":50,"call_limit":200,"reset_at":"2026-12-02T00:00:00Z"}, {"show_enable":0,"usage_percent":10}, {"usage_percent":100,"window_hours":720}]}),
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["used_percent"], 25.0);
        assert_eq!(rows[0]["window_minutes"], 300);
        assert!(rows[0]["resets_at_ms"].as_i64().unwrap() > 0);
        assert!(
            atom_samples(&json!({"current_usage":{"placeholder":true,"usage_percent":0}}))
                .is_empty()
        );
        assert!(atom_samples(&json!({"current_usage":{"calls_used":0,"call_limit":0}})).is_empty());
    }
}
