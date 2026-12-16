use serde_json::{json, Value};
use std::time::Duration;

const URL: &str = "https://api.anthropic.com/api/oauth/usage";

fn read_token(raw: &[u8]) -> Option<String> {
    let body: Value = serde_json::from_slice(raw).ok()?;
    body.pointer("/claudeAiOauth/accessToken")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty() && !token.contains(['\r', '\n']))
        .map(str::to_owned)
}

#[cfg(any(target_os = "macos", test))]
fn keychain_service(scope: Option<&[u8]>) -> String {
    use sha2::{Digest, Sha256};
    match scope.filter(|value| !value.is_empty()) {
        Some(value) => format!(
            "Claude Code-credentials-{}",
            &hex::encode(Sha256::digest(value))[..8]
        ),
        None => "Claude Code-credentials".to_string(),
    }
}

#[cfg(target_os = "macos")]
fn keychain_token(service: &str, force: bool) -> Option<String> {
    let bytes = super::keychain::find_generic_password(service, None, force)?;
    read_token(&bytes)
}

fn credentials(force: bool) -> Option<String> {
    let scope = std::env::var_os("CLAUDE_SECURESTORAGE_CONFIG_DIR")
        .filter(|path| !path.is_empty())
        .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").filter(|path| !path.is_empty()));
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let service = keychain_service(scope.as_deref().map(|value| value.as_bytes()));
        if let Some(token) = keychain_token(&service, force) {
            return Some(token);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = force;
    let root = scope
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".claude")))?;
    read_token(&std::fs::read(root.join(".credentials.json")).ok()?)
}

fn samples(body: &Value) -> Vec<Value> {
    let Some(object) = body.as_object() else {
        return Vec::new();
    };
    let mut rows: Vec<Value> = object
        .iter()
        .filter_map(|(key, window)| {
            let minutes = match key.as_str() {
                "five_hour" => 300,
                "seven_day" => 10080,
                other if other.starts_with("seven_day_") => 10080,
                _ => return None,
            };
            let used = window.get("utilization")?.as_f64()?;
            if !used.is_finite() {
                return None;
            }
            let reset = window
                .get("resets_at")
                .and_then(Value::as_str)
                .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                .map(|value| value.timestamp_millis())
                .unwrap_or(0);
            Some(json!({
                "used_percent": used.clamp(0.0, 100.0),
                "window_minutes": minutes,
                "resets_at_ms": reset,
                "label": key.replace('_', " "),
                "id": key,
            }))
        })
        .collect();
    if let Some(limits) = body.get("limits").and_then(Value::as_array) {
        for limit in limits {
            if limit.get("kind").and_then(Value::as_str) != Some("weekly_scoped") {
                continue;
            }
            let Some(name) = limit
                .pointer("/scope/model/display_name")
                .and_then(Value::as_str)
                .filter(|name| !name.trim().is_empty())
            else {
                continue;
            };
            let Some(used) = limit
                .get("percent")
                .and_then(Value::as_f64)
                .filter(|used| used.is_finite())
            else {
                continue;
            };
            let reset = limit
                .get("resets_at")
                .and_then(Value::as_str)
                .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                .map(|value| value.timestamp_millis())
                .unwrap_or(0);
            rows.push(
                json!({"used_percent": used.clamp(0.0, 100.0), "window_minutes": 10080,
                "resets_at_ms": reset, "label": format!("Weekly {name}"),
                "id": format!("weekly_scoped:{name}")}),
            );
        }
    }
    rows
}

pub(super) fn fetch(force: bool) -> Vec<Value> {
    let Some(token) = credentials(force) else {
        return Vec::new();
    };
    let agent = super::proxy::builder()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    agent
        .get(URL)
        .set("Authorization", &format!("Bearer {token}"))
        .set("anthropic-beta", "oauth-2025-04-20")
        .set("anthropic-version", "2023-06-01")
        .call()
        .ok()
        .and_then(|response| response.into_json::<Value>().ok())
        .map(|body| samples(&body))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_oauth_access_token() {
        assert_eq!(
            read_token(br#"{"claudeAiOauth":{"accessToken":"example"}}"#).as_deref(),
            Some("example")
        );
        assert_eq!(read_token(br#"{"accessToken":"wrong"}"#), None);
    }

    #[test]
    fn keychain_service_is_scoped_by_directory() {
        assert_eq!(keychain_service(None), "Claude Code-credentials");
        assert_eq!(
            keychain_service(Some(b"abc")),
            "Claude Code-credentials-ba7816bf"
        );
    }

    #[test]
    fn parses_available_windows_without_inventing_missing_ones() {
        let rows = samples(
            &json!({"five_hour":{"utilization": 25.0, "resets_at":"2026-12-01T10:00:00Z"}, "seven_day":null}),
        );
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["used_percent"], 25.0);
        assert_eq!(rows[0]["window_minutes"], 300);
        assert!(rows[0]["resets_at_ms"].as_i64().unwrap() > 0);
    }

    #[test]
    fn parses_model_scoped_weekly_windows() {
        let rows = samples(&json!({"limits":[
            {"kind":"weekly_scoped", "percent": 45.0, "scope":{"model":{"display_name":"Fable"}}},
            {"kind":"weekly_scoped", "percent": 55.0, "scope":{}},
            {"kind":"other", "percent": 20.0, "scope":{"model":{"display_name":"Other"}}}
        ]}));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["label"], "Weekly Fable");
        assert_eq!(rows[0]["window_minutes"], 10080);
    }
}
