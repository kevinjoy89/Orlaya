use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::DateTime;
use serde_json::{json, Value};

const SUMMARY_ENDPOINT: &str = "https://codely.tuanjie.cn/api/user/usage/summary";
const MAX_SETTINGS_SIZE: u64 = 1024 * 1024;

pub(super) fn fetch() -> Vec<Value> {
    let organization = active_organization();
    let query = organization
        .as_deref()
        .filter(|value| !value.is_empty())
        .map(|value| format!("?orgId={}", encode_query(value)))
        .unwrap_or_default();
    let client = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();

    for token in access_tokens() {
        if token.bytes().any(|byte| byte.is_ascii_control()) {
            continue;
        }
        let Ok(response) = client
            .get(&format!("{SUMMARY_ENDPOINT}{query}"))
            .set("Accept", "application/json")
            .set("Authorization", &format!("Bearer {token}"))
            .set("User-Agent", "Orlaya Desktop")
            .call()
        else {
            continue;
        };
        let Ok(body) = response.into_json::<Value>() else {
            continue;
        };
        let rows = map_windows(&body);
        if !rows.is_empty() {
            return rows;
        }
    }
    Vec::new()
}

fn map_windows(body: &Value) -> Vec<Value> {
    let Some(details) = body.get("details").and_then(Value::as_array) else {
        return Vec::new();
    };
    let Some(windows) = details
        .iter()
        .find(|detail| detail.get("type").and_then(Value::as_str) == Some("coding_plan"))
        .and_then(|plan| plan.get("windows"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    let mut rows = Vec::new();
    for window in windows {
        let Some(kind) = window.get("window_type").and_then(Value::as_str) else {
            continue;
        };
        let (label, minutes) = match kind {
            "usage_5h" => ("5 小时", 300),
            "subscription_week" => ("周", 10_080),
            "subscription_month" => ("月", 43_200),
            _ => continue,
        };
        let Some(quota) = number(window.get("quota_points")) else {
            continue;
        };
        if quota <= 0.0 {
            continue;
        }
        let used = number(window.get("used_points")).unwrap_or(0.0);
        let percent = if window.get("exhausted").and_then(Value::as_bool) == Some(true) {
            100.0
        } else {
            (used / quota * 100.0).clamp(0.0, 100.0)
        };
        let reset = window
            .pointer("/period/end_at")
            .and_then(Value::as_str)
            .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
            .map(|value| value.timestamp_millis())
            .unwrap_or(0);
        rows.push(json!({
            "used_percent": percent,
            "window_minutes": minutes,
            "resets_at_ms": reset,
            "label": label,
            "id": kind,
        }));
    }
    rows.sort_by_key(|row| {
        row.get("window_minutes")
            .and_then(Value::as_i64)
            .unwrap_or(0)
    });
    rows
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    let number = value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse::<f64>().ok())?;
    number.is_finite().then_some(number)
}

fn access_tokens() -> Vec<String> {
    let candidates = [
        cli_home().map(|root| read_json(&root.join("oauth_creds.json"))),
        app_home().map(|root| read_json(&root.join("cowork-settings.json"))),
    ];
    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|value| {
            value
                .get("access_token")
                .or_else(|| value.get("ContinueAccessToken"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|token| !token.is_empty())
                .map(str::to_owned)
        })
        .filter(|token| seen.insert(token.clone()))
        .collect()
}

fn active_organization() -> Option<String> {
    let root = cli_home()?;
    let accounts = read_json(&root.join("org.json"))?
        .get("accounts")?
        .as_object()?
        .clone();
    let user = read_json(&root.join("oauth_creds.json"))
        .and_then(|value| value.get("user_id").cloned())
        .and_then(|value| match value {
            Value::String(value) => Some(value.trim().to_owned()),
            Value::Number(value) => Some(value.to_string()),
            _ => None,
        });
    let selected = user
        .as_deref()
        .and_then(|key| accounts.get(key))
        .or_else(|| accounts.values().next())?;
    selected
        .get("currentOrgId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn cli_home() -> Option<PathBuf> {
    root_from_env("CODELY_CLI_HOME")
        .or_else(|| dirs::home_dir().map(|home| home.join(".codely-cli")))
}

fn app_home() -> Option<PathBuf> {
    root_from_env("CODELY_HOME").or_else(|| dirs::home_dir().map(|home| home.join(".codely")))
}

fn root_from_env(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(|value| value.to_string_lossy().trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn read_json(path: &Path) -> Option<Value> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_SETTINGS_SIZE {
        return None;
    }
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn encode_query(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}
