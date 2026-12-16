use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

const BALANCE_ENDPOINT: &str = "https://api.agnes-ai.com/api/v2/subscription/credits-balance";
const MAX_TOKEN_FILE_SIZE: u64 = 128 * 1024;

pub(super) fn fetch() -> Vec<Value> {
    let Some(token) = session_token() else {
        return Vec::new();
    };
    if token.bytes().any(|byte| byte.is_ascii_control()) {
        return Vec::new();
    }
    let client = super::proxy::builder_for(BALANCE_ENDPOINT)
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let response = client
        .get(BALANCE_ENDPOINT)
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .set("X-User-Language", "zh-Hans")
        .call();
    let Ok(response) = response else {
        return Vec::new();
    };
    let Ok(body) = response.into_json::<Value>() else {
        return Vec::new();
    };
    points_row(&body).into_iter().collect()
}

fn session_token() -> Option<String> {
    if let Some(token) = std::env::var("AGNES_TOKEN")
        .ok()
        .and_then(|value| normalize_token(&value))
    {
        return Some(token);
    }
    let path = std::env::var_os("AGNES_TOKEN_FILE")
        .map(PathBuf::from)
        .or_else(|| dirs::config_dir().map(|root| root.join("orlaya/agents/agnes.token")));
    if let Some(token) = path.as_deref().and_then(read_token_file) {
        return Some(token);
    }
    keychain_token()
}

fn read_token_file(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_TOKEN_FILE_SIZE {
        return None;
    }
    normalize_token(&std::fs::read_to_string(path).ok()?)
}

fn normalize_token(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let candidate = match serde_json::from_str::<Value>(trimmed) {
        Ok(Value::Object(object)) => object
            .get("AGNES_AI_API_KEY")
            .or_else(|| object.get("access_token"))
            .or_else(|| object.get("token"))
            .and_then(Value::as_str)?
            .to_owned(),
        Ok(Value::String(value)) => value,
        _ => trimmed.to_owned(),
    };
    let token = candidate.trim();
    (!token.is_empty() && !token.bytes().any(|byte| byte.is_ascii_control()))
        .then(|| token.to_owned())
}

#[cfg(target_os = "macos")]
fn keychain_token() -> Option<String> {
    let output = std::process::Command::new("security")
        .args(["find-generic-password", "-s", "agnes", "-w"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    normalize_token(&String::from_utf8(output.stdout).ok()?)
}

#[cfg(not(target_os = "macos"))]
fn keychain_token() -> Option<String> {
    None
}

fn points_row(body: &Value) -> Option<Value> {
    let code = body.get("code")?;
    if code != 0 && code.as_str() != Some("000000") {
        return None;
    }
    let data = body.get("data")?;
    let total = number(data.get("total_balance"))?;
    let expiring = number(data.get("time_sensitive_balance")).unwrap_or(0.0);
    let recurring = number(data.get("permanent_balance")).unwrap_or(0.0);
    let tier = data
        .get("level_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            data.get("level").and_then(Value::as_i64).map(|level| {
                if level == 0 {
                    "免费版".to_owned()
                } else {
                    "会员".to_owned()
                }
            })
        })
        .unwrap_or_else(|| "会员".to_owned());
    Some(json!({
        "used_percent": 0.0,
        "window_minutes": 0,
        "resets_at_ms": 0,
        "label": format!("剩余 {} 点 · 限时 {} · 每日刷新 {} · {tier}", compact(total), compact(expiring), compact(recurring)),
        "id": "points",
    }))
}

fn number(value: Option<&Value>) -> Option<f64> {
    let number = value?
        .as_f64()
        .or_else(|| value?.as_str()?.trim().parse().ok())?;
    number.is_finite().then_some(number)
}

fn compact(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}")
    }
}
