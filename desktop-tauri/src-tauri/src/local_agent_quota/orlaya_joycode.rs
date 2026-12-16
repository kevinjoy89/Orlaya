use std::path::PathBuf;
use std::time::Duration;

use chrono::TimeZone;
use hmac::{Hmac, Mac};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use sha2::Sha256;

const API_ENDPOINT: &str = "https://api-ai.jd.com/api";
const APP_ID: &str = "joycode_ide";
const FUNCTION_ID: &str = "get_newpoint_ide";
const SIGNING_KEY: &[u8] = b"0691a3f0b37b4a85aeb63ad0fc7db3ed";
const DEFAULT_LOGIN_TYPE: &str = "PIN_JD_CLOUD";

struct Login {
    session_key: String,
    login_type: String,
}

pub(super) fn fetch() -> Vec<Value> {
    let Some(login) = load_login() else {
        return Vec::new();
    };
    if login
        .session_key
        .bytes()
        .any(|byte| byte.is_ascii_control())
        || login.login_type.bytes().any(|byte| byte.is_ascii_control())
    {
        return Vec::new();
    }
    let now = chrono::Utc::now().timestamp_millis();
    let signature = sign_request(now);
    let url =
        format!("{API_ENDPOINT}?appid={APP_ID}&functionId={FUNCTION_ID}&t={now}&sign={signature}");
    let client = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let response = client
        .post(&url)
        .set("Accept", "application/json")
        .set("Content-Type", "application/json")
        .set("ptKey", &login.session_key)
        .set("loginType", &login.login_type)
        .send_json(json!({}));
    let Ok(response) = response else {
        return Vec::new();
    };
    let Ok(body) = response.into_json::<Value>() else {
        return Vec::new();
    };
    point_rows(&body)
}

fn sign_request(timestamp: i64) -> String {
    let mut parameters = [
        ("appid", APP_ID.to_owned()),
        ("functionId", FUNCTION_ID.to_owned()),
        ("t", timestamp.to_string()),
    ];
    parameters.sort_by(|left, right| left.0.cmp(right.0));
    let message = parameters
        .iter()
        .map(|(_, value)| value.as_str())
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join("&");
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(SIGNING_KEY) else {
        return String::new();
    };
    mac.update(message.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn load_login() -> Option<Login> {
    let path = std::env::var_os("JOYCODE_STATE_DB")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            dirs::data_dir().map(|root| root.join("JoyCode/User/globalStorage/state.vscdb"))
        })?;
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let read = |key: &str| -> Option<String> {
        connection
            .query_row("SELECT value FROM ItemTable WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .ok()
    };
    let user: Value = serde_json::from_str(&read("JoyCoder.IDE")?).ok()?;
    let user = user.get("joyCoderUser")?;
    let session_key = user.get("ptKey")?.as_str()?.trim();
    if session_key.is_empty() {
        return None;
    }
    let login_type = user
        .get("loginType")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_LOGIN_TYPE);
    Some(Login {
        session_key: session_key.to_owned(),
        login_type: login_type.to_owned(),
    })
}

fn point_rows(body: &Value) -> Vec<Value> {
    let Some(items) = body.pointer("/data/usageItems").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let total = number(item.get("total"))?;
            if total <= 0.0 {
                return None;
            }
            let used = number(item.get("used")).unwrap_or(0.0);
            let percent = number(item.get("usedPercent"))
                .unwrap_or(used / total * 100.0)
                .clamp(0.0, 100.0);
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("积分");
            let badge = item.get("badge").and_then(Value::as_str).unwrap_or("");
            let expiry = item.get("expireText").and_then(Value::as_str).unwrap_or("");
            let details = [badge, expiry]
                .into_iter()
                .filter(|value| !value.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            let label = if details.is_empty() {
                format!("{title} · {} / {}", compact(used), compact(total))
            } else {
                format!(
                    "{title} · {} / {} · {details}",
                    compact(used),
                    compact(total)
                )
            };
            Some(json!({
                "used_percent": percent,
                "window_minutes": 0,
                "resets_at_ms": parse_expiry(expiry).unwrap_or(0),
                "label": label,
                "id": item.get("id").cloned().unwrap_or(Value::Null),
            }))
        })
        .collect()
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    let number = value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse::<f64>().ok())?;
    number.is_finite().then_some(number)
}

fn compact(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}")
    }
}

fn parse_expiry(text: &str) -> Option<i64> {
    let mut parts = Vec::new();
    let mut digits = String::new();
    for ch in text.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if !digits.is_empty() {
            parts.push(digits.parse::<i32>().ok()?);
            digits.clear();
        }
    }
    if parts.len() != 3 {
        return None;
    }
    chrono::FixedOffset::east_opt(8 * 3600)?
        .with_ymd_and_hms(parts[0], parts[1] as u32, parts[2] as u32, 23, 59, 59)
        .single()
        .map(|date| date.timestamp_millis())
}
