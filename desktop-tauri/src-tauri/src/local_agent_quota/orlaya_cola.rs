use std::path::PathBuf;
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};
use sha2::Digest;

const API_BASE: &str = "https://api.colaos.ai";
const MAX_AUTH_BYTES: u64 = 128 * 1024;

pub(super) fn fetch() -> Vec<Value> {
    let Some(token) = access_token() else {
        return Vec::new();
    };
    if token.bytes().any(|byte| byte.is_ascii_control()) {
        return Vec::new();
    }
    let client = super::proxy::builder_for(API_BASE)
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let mut rows = Vec::new();
    if let Some(body) = request(&client, &token, "/v1/billing/me/plan") {
        if let Some(data) = response_data(&body) {
            if let Some(row) = plan_row(data) {
                rows.push(row);
            }
        }
    }
    if let Some(body) = request(&client, &token, "/v1/billing/balance") {
        if let Some(data) = response_data(&body) {
            rows.push(balance_row(data));
        }
    }
    if let Some(body) = request(&client, &token, "/v1/billing/me/daily-balance-limit") {
        if let Some(data) = response_data(&body) {
            if let Some(row) = daily_limit_row(data) {
                rows.push(row);
            }
        }
    }
    rows
}

fn access_token() -> Option<String> {
    if let Some(token) = std::env::var("COLA_ACCESS_TOKEN")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
    {
        return Some(token);
    }
    let path = auth_path()?;
    let metadata = std::fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_AUTH_BYTES {
        return None;
    }
    let sealed = std::fs::read_to_string(path).ok()?;
    let plaintext = decrypt_auth(&sealed)?;
    let body: Value = serde_json::from_slice(&plaintext).ok()?;
    body.pointer("/authTokens/accessToken")?
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn auth_path() -> Option<PathBuf> {
    if let Some(root) = std::env::var_os("COLA_HOME").filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(root).join("auth.json"));
    }
    let home = dirs::home_dir()?;
    let global = home.join(".cola/auth.json");
    if global.is_file() {
        return Some(global);
    }
    let china = home.join(".cola-cn/auth.json");
    china.is_file().then_some(china)
}

fn decrypt_auth(raw: &str) -> Option<Vec<u8>> {
    let encoded = raw.trim().strip_prefix("cola.enc.v1:")?;
    let sealed = STANDARD.decode(encoded).ok()?;
    if sealed.len() < 29 {
        return None;
    }
    let (nonce, tag_and_ciphertext) = sealed.split_at(12);
    let (tag, ciphertext) = tag_and_ciphertext.split_at(16);
    let mut ciphertext_and_tag = ciphertext.to_vec();
    ciphertext_and_tag.extend_from_slice(tag);
    let digest = sha2::Sha256::digest(b"cola-config:protection-v1:local-only:obfuscation");
    let cipher = Aes256Gcm::new_from_slice(&digest).ok()?;
    cipher
        .decrypt(Nonce::from_slice(nonce), ciphertext_and_tag.as_ref())
        .ok()
}

fn request(client: &ureq::Agent, token: &str, path: &str) -> Option<Value> {
    client
        .get(&format!("{API_BASE}{path}"))
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .ok()?
        .into_json()
        .ok()
}

fn response_data(body: &Value) -> Option<&Value> {
    (body.get("ok").and_then(Value::as_bool) == Some(true))
        .then(|| body.get("data"))
        .flatten()
}

fn plan_row(plan: &Value) -> Option<Value> {
    let remaining = number(plan.get("remaining_pct"))?.clamp(0.0, 100.0);
    let tier = plan
        .get("plan_tier")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("Plan");
    let trial = plan.get("entitlement_source").and_then(Value::as_str) == Some("trial");
    let reset = plan
        .get("next_reset_at")
        .and_then(Value::as_str)
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .map(|value| value.timestamp_millis())
        .unwrap_or(0);
    Some(json!({
        "used_percent": 100.0 - remaining,
        "window_minutes": 0,
        "resets_at_ms": reset,
        "label": format!("{tier} 套餐 · 剩余 {}%{}", compact(remaining), if trial { " · 试用" } else { "" }),
        "id": "plan",
    }))
}

fn balance_row(balance: &Value) -> Value {
    let credits = number(balance.get("balance_credits")).unwrap_or(0.0);
    let dollars = balance
        .get("balance_usd")
        .and_then(Value::as_str)
        .unwrap_or("0");
    let gift = balance
        .get("gift_balance_usd")
        .and_then(Value::as_str)
        .unwrap_or("0");
    json!({
        "used_percent": 0.0,
        "window_minutes": 0,
        "resets_at_ms": 0,
        "label": format!("余额 ${} · 赠送 ${} · {} credits", dollars, gift, compact(credits)),
        "id": "balance",
    })
}

fn daily_limit_row(daily: &Value) -> Option<Value> {
    let limit = number(daily.get("daily_limit_credits"))
        .or_else(|| number(daily.get("daily_limit_cents")))?;
    if limit <= 0.0 {
        return None;
    }
    let consumed = number(daily.get("daily_consumed_credits")).unwrap_or(0.0);
    let reset = daily
        .get("next_reset_at")
        .and_then(Value::as_str)
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .map(|value| value.timestamp_millis())
        .unwrap_or(0);
    Some(json!({
        "used_percent": (consumed / limit * 100.0).clamp(0.0, 100.0),
        "window_minutes": 1440,
        "resets_at_ms": reset,
        "label": format!("每日限额 · 已用 {}/{}", compact(consumed), compact(limit)),
        "id": "daily-limit",
    }))
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?
        .as_f64()
        .or_else(|| value?.as_str()?.trim().parse().ok())?;
    value.is_finite().then_some(value)
}

fn compact(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}")
    }
}
