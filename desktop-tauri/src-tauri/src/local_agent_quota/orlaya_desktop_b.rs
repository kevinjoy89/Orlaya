use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};

fn cline_token(body: &Value) -> Option<String> {
    let settings = body.pointer("/providers/cline/settings")?;
    if let Some(token) = settings
        .pointer("/auth/accessToken")
        .and_then(Value::as_str)
        .and_then(valid_token)
    {
        let bare = token.strip_prefix("workos:").unwrap_or(token);
        return valid_token(bare).map(|s| format!("workos:{s}"));
    }
    settings
        .get("apiKey")
        .or_else(|| settings.pointer("/auth/apiKey"))
        .and_then(Value::as_str)
        .and_then(valid_token)
        .map(str::to_owned)
}

fn valid_token(token: &str) -> Option<&str> {
    let token = token.trim();
    (!token.is_empty() && !token.chars().any(char::is_control)).then_some(token)
}

fn cline_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("CLINE_PROVIDER_SETTINGS_PATH").filter(|v| !v.is_empty()) {
        return Some(path.into());
    }
    if let Some(root) = std::env::var_os("CLINE_DATA_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(root).join("settings/providers.json"));
    }
    let root = std::env::var_os("CLINE_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".cline")))?;
    Some(root.join("data/settings/providers.json"))
}

fn cline_samples(body: &Value) -> Vec<Value> {
    let Some(limits) = body.get("limits").and_then(Value::as_array) else {
        return Vec::new();
    };
    limits.iter().filter_map(|row| {
        let id = row.get("type")?.as_str()?;
        let minutes = match id { "five_hour" => 300, "weekly" => 10080, "monthly" => 0, _ => return None };
        let used = row.get("percentUsed")?.as_f64()?;
        if !used.is_finite() { return None; }
        let reset = row.get("resetsAt").and_then(Value::as_str)
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp_millis()).unwrap_or(0);
        Some(json!({"used_percent":used.clamp(0.0,100.0),"window_minutes":minutes,"resets_at_ms":reset,"label":id,"id":id}))
    }).collect()
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    if tool != "cline" {
        return Vec::new();
    }
    let Some(token) = cline_path()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|v| serde_json::from_slice::<Value>(&v).ok())
        .and_then(|v| cline_token(&v))
    else {
        return Vec::new();
    };
    let agent = super::proxy::builder_for("https://api.cline.bot")
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    agent
        .get("https://api.cline.bot/api/v1/users/me/plan/usage-limits")
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/json")
        .call()
        .ok()
        .and_then(|r| r.into_json::<Value>().ok())
        .map(|v| cline_samples(&v))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selects_cline_credentials_without_using_other_providers() {
        let body = json!({"providers":{"cline":{"settings":{"auth":{"accessToken":"abc"}}},"other":{"settings":{"apiKey":"wrong"}}}});
        assert_eq!(cline_token(&body).as_deref(), Some("workos:abc"));
        assert_eq!(
            cline_token(
                &json!({"providers":{"cline":{"settings":{"auth":{"accessToken":"workos:abc"}}}}})
            )
            .as_deref(),
            Some("workos:abc")
        );
        assert!(
            cline_token(&json!({"providers":{"other":{"settings":{"apiKey":"wrong"}}}})).is_none()
        );
    }
    #[test]
    fn parses_only_recognized_and_present_windows() {
        let rows = cline_samples(
            &json!({"limits":[{"type":"five_hour","percentUsed":42,"resetsAt":"2026-12-01T10:00:00Z"},{"type":"weekly"},{"type":"other","percentUsed":1}]}),
        );
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["used_percent"], 42.0);
        assert_eq!(rows[0]["window_minutes"], 300);
        assert!(rows[0]["resets_at_ms"].as_i64().unwrap() > 0);
    }
}
