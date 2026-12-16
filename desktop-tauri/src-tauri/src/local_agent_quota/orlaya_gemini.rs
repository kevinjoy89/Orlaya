use serde_json::{json, Value};
use std::time::Duration;

const ENDPOINT: &str = "https://cloudcode-pa.googleapis.com/v1internal";

fn credential(raw: &[u8]) -> Option<Value> {
    let value: Value = serde_json::from_slice(raw).ok()?;
    if value
        .get("type")
        .and_then(Value::as_str)
        .is_some_and(|kind| kind != "authorized_user")
    {
        return None;
    }
    Some(value)
}

fn token_field<'a>(value: &'a Value, field: &str) -> Option<&'a str> {
    value
        .get(field)?
        .as_str()
        .filter(|s| !s.is_empty() && !s.contains(['\r', '\n']))
}

fn post(agent: &ureq::Agent, method: &str, token: &str, body: Value) -> Result<Value, ureq::Error> {
    let response = agent
        .post(&format!("{ENDPOINT}:{method}"))
        .set("Authorization", &format!("Bearer {token}"))
        .set("User-Agent", "GeminiCLI/1.0")
        .send_json(body)?;
    response.into_json().map_err(ureq::Error::from)
}

fn samples(body: &Value) -> Vec<Value> {
    body.get("buckets").and_then(Value::as_array).into_iter().flatten().filter_map(|bucket| {
        let model = bucket.get("modelId")?.as_str()?.trim();
        if model.is_empty() { return None; }
        let fraction = bucket.get("remainingFraction")?.as_f64()?;
        if !fraction.is_finite() || !(0.0..=1.0).contains(&fraction) { return None; }
        let token_type = bucket.get("tokenType").and_then(Value::as_str).unwrap_or("REQUESTS");
        let reset = bucket.get("resetTime").and_then(Value::as_str)
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.timestamp_millis()).unwrap_or(0);
        Some(json!({"id":format!("{model}:{token_type}"), "label":model, "used_percent": (1.0 - fraction) * 100.0, "window_minutes": 0, "resets_at_ms":reset}))
    }).collect()
}

fn retrieve(agent: &ureq::Agent, token: &str) -> Result<Value, ureq::Error> {
    let configured = std::env::var("GOOGLE_CLOUD_PROJECT")
        .ok()
        .filter(|p| !p.trim().is_empty());
    let mut load = json!({"metadata":{"ideType":"GEMINI_CLI", "pluginType":"GEMINI"}});
    if let Some(project) = &configured {
        load["cloudaicompanionProject"] = json!(project);
    }
    let info = post(agent, "loadCodeAssist", token, load)?;
    let project = info
        .get("cloudaicompanionProject")
        .and_then(|v| v.as_str().or_else(|| v.get("id").and_then(Value::as_str)))
        .filter(|s| !s.is_empty())
        .or(configured.as_deref());
    let request = match project {
        Some(project) => json!({"project":project}),
        None => json!({}),
    };
    post(agent, "retrieveUserQuota", token, request)
}

pub(super) fn fetch() -> Vec<Value> {
    let Some(root) = dirs::home_dir().map(|p| p.join(".gemini")) else {
        return vec![];
    };
    if let Some(settings) = std::fs::read(root.join("settings.json"))
        .ok()
        .and_then(|v| serde_json::from_slice::<Value>(&v).ok())
    {
        if settings
            .pointer("/security/auth/selectedType")
            .and_then(Value::as_str)
            .is_some_and(|value| value != "oauth-personal")
        {
            return vec![];
        }
    }
    let Some(credentials) = std::fs::read(root.join("oauth_creds.json"))
        .ok()
        .and_then(|raw| credential(&raw))
    else {
        return vec![];
    };
    let agent = super::proxy::builder_for(ENDPOINT)
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let now = chrono::Utc::now().timestamp_millis();
    let expired = credentials
        .get("expiry_date")
        .and_then(Value::as_i64)
        .is_some_and(|expiry| expiry <= now + 60_000);
    if expired {
        return vec![];
    }
    let Some(token) = token_field(&credentials, "access_token") else {
        return vec![];
    };
    let response = retrieve(&agent, token).ok();
    response.map(|value| samples(&value)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_fraction_and_reset_even_without_remaining_amount() {
        let rows = samples(
            &json!({"buckets":[{"modelId":"gemini-test", "tokenType":"REQUESTS", "remainingFraction":1.0,"resetTime":"2026-12-02T00:00:00Z"},{"modelId":"gemini-other", "remainingFraction":0.25}]}),
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["used_percent"], 0.0);
        assert_eq!(rows[1]["used_percent"], 75.0);
        assert!(rows[0]["resets_at_ms"].as_i64().unwrap() > 0);
    }
    #[test]
    fn skips_missing_or_invalid_fractions_and_non_user_credentials() {
        assert!(samples(&json!({"buckets":[{"modelId":"a"},{"modelId":"b","remainingFraction":1.2},{"remainingFraction":0.5}]})).is_empty());
        assert!(credential(br#"{"type":"service_account"}"#).is_none());
        assert_eq!(
            token_field(&json!({"access_token":"bad\nheader"}), "access_token"),
            None
        );
    }
}
