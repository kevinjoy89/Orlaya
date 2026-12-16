use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};

const USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const RESET_CREDITS_URL: &str = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const RESET_CREDITS_CONSUME_URL: &str =
    "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume";

struct CodexAuth {
    token: String,
    account_id: Option<String>,
    expires_at_ms: Option<i64>,
}

/// Resolves the Codex token store path, honouring CODEX_HOME
///
/// @return absolute path to auth.json
fn auth_json_path() -> Option<PathBuf> {
    let root = std::env::var_os("CODEX_HOME")
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".codex")))?;
    Some(root.join("auth.json"))
}

/// Reads and parses the Codex token store
///
/// @return parsed auth.json document
fn read_auth_value() -> Option<Value> {
    let path = auth_json_path()?;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()
        .and_then(|file| file.take(1024 * 1024).read_to_end(&mut bytes).ok())?;
    serde_json::from_slice::<Value>(&bytes).ok()
}

/// Extracts the probe credentials from an auth.json document
///
/// @param auth parsed auth.json document
/// @return credentials used by the probe
fn auth_from_value(auth: &Value) -> Option<CodexAuth> {
    let token = auth
        .pointer("/tokens/access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && !s.contains(['\r', '\n']))?
        .to_owned();
    let account_id = auth
        .pointer("/tokens/account_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && !s.contains(['\r', '\n']))
        .map(str::to_owned);
    Some(CodexAuth {
        expires_at_ms: jwt_expiry_ms(&token),
        token,
        account_id,
    })
}

fn read_auth() -> Option<CodexAuth> {
    auth_from_value(&read_auth_value()?)
}

/// Reads the `exp` claim from a JWT without validating the signature
///
/// @param token access token issued by the OAuth server
/// @return expiry timestamp in milliseconds since the Unix epoch
fn jwt_expiry_ms(token: &str) -> Option<i64> {
    let payload = token.split('.').nth(1)?;
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let claims: Value = serde_json::from_slice(&decoded).ok()?;
    claims
        .get("exp")
        .and_then(Value::as_i64)
        .map(|exp| exp.saturating_mul(1000))
}

/// Reports whether the stored access token has already expired
///
/// Codex owns the refresh cycle for its own credential store, so the probe only
/// observes expiry and never rotates or rewrites credentials
///
/// @param auth current credentials
/// @return true when the token can no longer authenticate
fn token_expired(auth: &CodexAuth) -> bool {
    auth.expires_at_ms
        .is_some_and(|expires| expires <= chrono::Utc::now().timestamp_millis())
}

fn build_agent() -> ureq::Agent {
    super::proxy::builder()
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .redirects(0)
        .build()
}

/// Builds the meta sample that reports why the probe produced no windows
///
/// @param note semantic note type understood by the quota panel
/// @return single meta sample carrying the note type
fn probe_note(note: &str) -> Vec<Value> {
    vec![json!({
        "kind": "meta",
        "id": "meta-codex-probe",
        "note_type": note,
    })]
}

fn apply_auth_headers(
    mut request: ureq::Request,
    auth: &CodexAuth,
    codex_headers: bool,
) -> ureq::Request {
    request = request
        .set("Authorization", &format!("Bearer {}", auth.token))
        .set("Accept", "application/json");
    if codex_headers {
        request = request
            .set("OpenAI-Beta", "codex-1")
            .set("originator", "codex_cli_rs");
    }
    if let Some(account) = &auth.account_id {
        request = request.set("ChatGPT-Account-ID", account);
    }
    request
}

enum UsageError {
    Auth,
    Parse,
    Unavailable,
}

/// Requests the usage document with the stored access token
///
/// @param agent proxy-aware agent used for the request
/// @param auth current credentials
/// @return parsed usage document
fn usage_body(agent: &ureq::Agent, auth: &CodexAuth) -> Result<Value, UsageError> {
    match apply_auth_headers(agent.get(USAGE_URL), auth, false).call() {
        Ok(response) => response
            .into_json::<Value>()
            .map_err(|_| UsageError::Parse),
        Err(ureq::Error::Status(401 | 403, _)) => Err(UsageError::Auth),
        Err(_) => Err(UsageError::Unavailable),
    }
}

fn to_iso_date(value: Option<&Value>) -> Option<String> {
    let value = value?;
    if let Some(num) = value.as_f64().filter(|n| n.is_finite() && *n > 0.0) {
        let millis = if num < 1e12 {
            (num * 1000.0) as i64
        } else {
            num as i64
        };
        return chrono::DateTime::<chrono::Utc>::from_timestamp_millis(millis)
            .map(|dt| dt.to_rfc3339());
    }
    let raw = value.as_str()?.trim();
    if raw.is_empty() {
        return None;
    }
    chrono::DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.with_timezone(&chrono::Utc).to_rfc3339())
}

fn normalize_reset_credits(body: &Value, fallback_count: u64) -> Value {
    let count = body
        .get("available_count")
        .or_else(|| body.get("availableCount"))
        .and_then(Value::as_u64)
        .unwrap_or(fallback_count);
    let raw_credits = body
        .get("credits")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let credits: Vec<Value> = raw_credits
        .into_iter()
        .map(|credit| {
            let status = credit
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            let granted_at = to_iso_date(
                credit
                    .get("granted_at")
                    .or_else(|| credit.get("grantedAt")),
            );
            let expires_at = to_iso_date(
                credit
                    .get("expires_at")
                    .or_else(|| credit.get("expiresAt")),
            );
            json!({
                "status": status,
                "grantedAt": granted_at,
                "expiresAt": expires_at,
            })
        })
        .collect();

    let earliest_expires_at = pick_earliest_expiry(&credits);

    json!({
        "availableCount": count,
        "expiresAt": earliest_expires_at,
        "credits": credits,
    })
}

fn pick_earliest_expiry(credits: &[Value]) -> Option<String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut candidates: Vec<(i64, String)> = credits
        .iter()
        .filter(|credit| {
            let status = credit
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_ascii_lowercase();
            status == "available" || status == "active" || status == "unknown"
        })
        .filter_map(|credit| {
            let expires = credit.get("expiresAt")?.as_str()?;
            let ts = chrono::DateTime::parse_from_rfc3339(expires)
                .ok()?
                .timestamp_millis();
            (ts > now_ms).then(|| (ts, expires.to_string()))
        })
        .collect();
    candidates.sort_by_key(|(ts, _)| *ts);
    candidates.into_iter().next().map(|(_, iso)| iso)
}

fn parse_usage_reset_credits(body: &Value) -> Option<Value> {
    let block = body.get("rate_limit_reset_credits")?;
    if !block.is_object() {
        return None;
    }
    Some(normalize_reset_credits(block, 0))
}

fn windows(body: &Value) -> Vec<Value> {
    let mut groups = Vec::new();
    if let Some(normal) = body
        .get("rate_limit")
        .or_else(|| body.get("rate_limits"))
        .or_else(|| body.pointer("/rate_limits_by_limit_id/codex"))
    {
        groups.push(("", normal));
    }
    let additional = body.get("additional_rate_limits").and_then(Value::as_array);
    for (name, aliases) in [
        ("Review", &["code_review", "codex_review", "review"][..]),
        (
            "Spark",
            &["gpt-5.3-codex-spark", "gpt_5_3_codex_spark", "spark"][..],
        ),
    ] {
        let direct = if name == "Review" {
            body.get("code_review_rate_limit")
                .or_else(|| body.get("review_rate_limit"))
        } else {
            body.get("spark_rate_limit")
                .or_else(|| body.get("gpt_5_3_codex_spark_rate_limit"))
        };
        let keyed = body
            .get("rate_limits_by_limit_id")
            .and_then(|map| aliases.iter().find_map(|id| map.get(*id)));
        let listed = additional.and_then(|entries| {
            entries.iter().find(|item| {
                let id = item
                    .get("limit_name")
                    .or_else(|| item.get("metered_feature"))
                    .or_else(|| item.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                aliases.iter().any(|alias| id.contains(alias))
            })
        });
        if let Some(value) = direct.or(keyed).or(listed) {
            groups.push((name, value));
        }
    }
    let mut result = Vec::new();
    for (group, wrapper) in groups {
        let limits = wrapper.get("rate_limit").unwrap_or(wrapper);
        for (key, alternate, label) in [
            ("primary_window", "primary", "5h"),
            ("secondary_window", "secondary", "Weekly"),
        ] {
            let Some(window) = limits.get(key).or_else(|| limits.get(alternate)) else {
                continue;
            };
            let Some(used) = window
                .get("used_percent")
                .or_else(|| window.get("percent_used"))
                .and_then(Value::as_f64)
            else {
                continue;
            };
            if !used.is_finite() {
                continue;
            }
            let seconds = window
                .get("limit_window_seconds")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let reset = window.get("reset_at").and_then(Value::as_i64).unwrap_or(0);
            result.push(json!({
                "used_percent": used.clamp(0.0, 100.0),
                "window_minutes": seconds / 60,
                "resets_at_ms": reset.saturating_mul(1000),
                "label": if group.is_empty() { label.to_string() } else { format!("{group} {label}") },
                "id": format!("{}:{key}", group.to_ascii_lowercase()),
            }));
        }
    }
    result
}

fn fetch_reset_credits_detail(agent: &ureq::Agent, auth: &CodexAuth) -> Option<Value> {
    let response = apply_auth_headers(agent.get(RESET_CREDITS_URL), auth, true)
        .call()
        .ok()?;
    let body = response.into_json::<Value>().ok()?;
    Some(normalize_reset_credits(&body, 0))
}

fn samples_from_usage(body: &Value, detail: Option<Value>) -> Vec<Value> {
    let mut result = windows(body);
    let usage_credits = parse_usage_reset_credits(body);
    let reset_credits = match (detail, usage_credits) {
        (Some(detailed), Some(base)) => {
            let detailed_count = detailed
                .get("availableCount")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let base_count = base
                .get("availableCount")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            json!({
                "availableCount": detailed_count.max(base_count),
                "expiresAt": detailed.get("expiresAt").cloned().unwrap_or(Value::Null),
                "credits": detailed.get("credits").cloned().unwrap_or_else(|| json!([])),
            })
        }
        (Some(detailed), None) => detailed,
        (None, Some(base)) => base,
        (None, None) => json!({
            "availableCount": 0,
            "expiresAt": Value::Null,
            "credits": [],
        }),
    };
    let plan = body
        .get("plan_type")
        .or_else(|| body.pointer("/summary/plan"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut meta = json!({
        "kind": "meta",
        "id": "meta-codex-reset-credits",
        "reset_credits": reset_credits,
    });
    if let Some(plan_name) = plan {
        meta["plan"] = json!(plan_name);
    }
    result.push(meta);
    result
}

fn random_uuid_v4() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|err| format!("Failed to generate request id: {err}"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    ))
}

pub(super) fn fetch() -> Vec<Value> {
    let Some(auth) = read_auth() else {
        // A missing auth file means Codex is not signed in here; stay silent so
        // machines without Codex never get a probe card of their own
        return Vec::new();
    };
    if token_expired(&auth) {
        // Codex refreshes this token itself; the probe never rotates or writes
        // the credential store, it only asks the user to reopen Codex
        return probe_note("auth");
    }
    let agent = build_agent();
    let body = match usage_body(&agent, &auth) {
        Ok(body) => body,
        Err(UsageError::Auth) => return probe_note("auth"),
        Err(UsageError::Parse) => return probe_note("parse"),
        Err(UsageError::Unavailable) => return probe_note("unavailable"),
    };

    let usage_credits = parse_usage_reset_credits(&body);
    let available = usage_credits
        .as_ref()
        .and_then(|c| c.get("availableCount"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let has_inline_credits = usage_credits
        .as_ref()
        .and_then(|c| c.get("credits"))
        .and_then(Value::as_array)
        .is_some_and(|arr| !arr.is_empty());

    let detail = if available > 0 && !has_inline_credits {
        fetch_reset_credits_detail(&agent, &auth)
    } else {
        None
    };

    samples_from_usage(&body, detail)
}

pub(super) fn consume_reset_credit() -> Result<Value, String> {
    let auth = read_auth().ok_or_else(|| {
        "No Codex access token available. Please sign in to Codex first.".to_string()
    })?;
    let redeem_request_id = random_uuid_v4()?;
    let agent = build_agent();
    let request = apply_auth_headers(agent.post(RESET_CREDITS_CONSUME_URL), &auth, true)
        .set("Content-Type", "application/json");
    let response = request.send_json(json!({ "redeem_request_id": redeem_request_id }));

    match response {
        Ok(resp) => {
            let data: Value = resp
                .into_json::<Value>()
                .unwrap_or_else(|_| json!({}));
            let code = data.get("code").and_then(Value::as_str).unwrap_or("");
            let windows_reset = data
                .get("windows_reset")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            if code == "reset" || windows_reset > 0 {
                return Ok(json!({
                    "ok": true,
                    "code": code,
                    "windows_reset": windows_reset,
                }));
            }
            if code == "no_credit" {
                return Err("No Codex reset credits available.".to_string());
            }
            let message = data
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Codex reset credit consume returned an unexpected response.");
            Err(message.to_string())
        }
        Err(ureq::Error::Status(status, resp)) => {
            let data = resp.into_json::<Value>().ok();
            let message = data
                .as_ref()
                .and_then(|v| {
                    v.get("message")
                        .or_else(|| v.pointer("/error/message"))
                        .or_else(|| v.get("detail"))
                        .and_then(Value::as_str)
                })
                .map(str::to_owned)
                .unwrap_or_else(|| format!("Codex reset credit consume failed (HTTP {status})."));
            Err(message)
        }
        Err(ureq::Error::Transport(err)) => {
            Err(format!("Failed to consume Codex reset credit: {err}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_and_ignores_missing_values() {
        let rows = windows(&json!({"rate_limit": {
            "primary_window": {"used_percent": 42.5, "limit_window_seconds": 18000, "reset_at": 1700000000},
            "secondary_window": {"limit_window_seconds": 604800}
        }}));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["window_minutes"], 300);
        assert_eq!(rows[0]["resets_at_ms"], 1700000000000_i64);
        assert_eq!(rows[0]["used_percent"], 42.5);
    }

    #[test]
    fn parses_review_and_spark_windows_independently() {
        let rows = windows(&json!({
            "rate_limits_by_limit_id": {
                "codex": { "primary_window": { "used_percent": 10, "limit_window_seconds": 18000 } },
                "review": { "primary_window": { "used_percent": 20, "limit_window_seconds": 18000 } }
            },
            "additional_rate_limits": [{ "metered_feature": "spark", "rate_limit": {
                "secondary_window": { "used_percent": 30, "limit_window_seconds": 604800 }
            }}]
        }));
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1]["label"], "Review 5h");
        assert_eq!(rows[2]["label"], "Spark Weekly");
    }

    #[test]
    fn attaches_reset_credits_and_earliest_expiry_in_meta_sample() {
        let usage = json!({
            "plan_type": "plus",
            "rate_limit": {
                "primary_window": {"used_percent": 100, "limit_window_seconds": 18000, "reset_at": 1700000000}
            },
            "rate_limit_reset_credits": { "available_count": 2 }
        });
        let detail = normalize_reset_credits(
            &json!({
                "available_count": 2,
                "credits": [
                    { "status": "redeemed", "granted_at": "2026-11-01T00:00:00Z", "expires_at": "2099-01-01T00:00:00Z" },
                    { "status": "available", "granted_at": "2026-12-01T00:00:00Z", "expires_at": "2099-12-30T13:30:00Z" },
                    { "status": "available", "granted_at": "2026-12-01T00:00:00Z", "expires_at": "2099-12-26T13:30:00Z" }
                ]
            }),
            0,
        );
        let samples = samples_from_usage(&usage, Some(detail));
        assert_eq!(samples.len(), 2);
        let meta = &samples[1];
        assert_eq!(meta["kind"], "meta");
        assert_eq!(meta["plan"], "plus");
        assert_eq!(meta["reset_credits"]["availableCount"], 2);
        assert_eq!(meta["reset_credits"]["expiresAt"], "2099-12-26T13:30:00+00:00");
        assert_eq!(meta["reset_credits"]["credits"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn probe_note_marks_a_failed_probe_instead_of_returning_nothing() {
        let samples = probe_note("unavailable");
        assert_eq!(samples.len(), 1);
        assert_eq!(samples[0]["kind"], "meta");
        assert_eq!(samples[0]["note_type"], "unavailable");
    }

    #[test]
    fn quota_payload_forwards_the_failure_note_to_the_panel() {
        let payload =
            crate::local_agent_quota::quota_payload_for(Some("codex"), &probe_note("unavailable"));
        assert_eq!(payload["noteType"], "unavailable");
        assert_eq!(payload["message"], "unavailable");
        assert!(payload["quotas"].as_array().is_some_and(Vec::is_empty));
    }

    fn jwt_with_exp(exp: i64) -> String {
        let payload = json!({"exp": exp}).to_string();
        let encoded =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.as_bytes());
        format!("header.{encoded}.signature")
    }

    #[test]
    fn flags_expired_tokens_and_keeps_opaque_tokens_usable() {
        let exp = chrono::Utc::now().timestamp() + 3600;
        assert_eq!(jwt_expiry_ms(&jwt_with_exp(exp)), Some(exp * 1000));
        assert!(!token_expired(&CodexAuth {
            token: jwt_with_exp(exp),
            account_id: None,
            expires_at_ms: Some(exp * 1000),
        }));
        let past = chrono::Utc::now().timestamp() - 60;
        assert!(token_expired(&CodexAuth {
            token: jwt_with_exp(past),
            account_id: None,
            expires_at_ms: Some(past * 1000),
        }));
        // Opaque API-key style tokens carry no expiry and must not be blocked
        assert!(!token_expired(&CodexAuth {
            token: "opaque".to_string(),
            account_id: None,
            expires_at_ms: None,
        }));
    }

    #[test]
    fn extracts_credentials_from_the_auth_document() {
        let exp = chrono::Utc::now().timestamp() + 7200;
        let token = jwt_with_exp(exp);
        let auth = auth_from_value(&json!({
            "auth_mode": "chatgpt",
            "tokens": {
                "access_token": token,
                "refresh_token": "refresh",
                "account_id": "account-1"
            }
        }))
        .unwrap();
        assert_eq!(auth.account_id.as_deref(), Some("account-1"));
        assert_eq!(auth.expires_at_ms, Some(exp * 1000));
    }
}
