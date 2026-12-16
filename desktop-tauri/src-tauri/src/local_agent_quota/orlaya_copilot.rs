use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate};
use serde_json::{json, Value};

fn reset_ms(body: &Value) -> i64 {
    let date = body
        .get("quota_reset_date_utc")
        .or_else(|| body.get("quota_reset_date"))
        .and_then(Value::as_str)
        .unwrap_or("");
    DateTime::parse_from_rfc3339(date)
        .map(|d| d.timestamp_millis())
        .ok()
        .or_else(|| {
            NaiveDate::parse_from_str(date, "%Y-%m-%d")
                .ok()
                .and_then(|d| d.and_hms_opt(0, 0, 0))
                .map(|d| d.and_utc().timestamp_millis())
        })
        .unwrap_or(0)
}

fn quota_rows(body: &Value) -> Vec<Value> {
    let Some(snapshots) = body.get("quota_snapshots").and_then(Value::as_object) else {
        return Vec::new();
    };
    let reset = reset_ms(body);
    snapshots
        .iter()
        .filter_map(|(id, snapshot)| {
            if snapshot.get("unlimited").and_then(Value::as_bool) == Some(true) {
                return None;
            }
            let remaining = snapshot
                .get("percent_remaining")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite())?;
            Some(json!({
                "used_percent": (100.0 - remaining).clamp(0.0, 100.0),
                "window_minutes": 0,
                "resets_at_ms": reset,
                "label": match id.as_str() {
                    "premium_interactions" => "Premium interactions".to_owned(),
                    "chat" => "Chat".to_owned(),
                    "completions" => "Completions".to_owned(),
                    _ => id.replace('_', " "),
                },
                "id": id,
            }))
        })
        .collect()
}

fn credential() -> Option<String> {
    for name in ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] {
        if let Ok(token) = std::env::var(name) {
            if !token.trim().is_empty() {
                return Some(token.trim().to_owned());
            }
        }
    }
    let mut child = Command::new("gh")
        .args(["auth", "token", "--hostname", "github.com"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
    let mut token = String::new();
    child
        .stdout
        .take()?
        .take(8192)
        .read_to_string(&mut token)
        .ok()?;
    let token = token.trim();
    (!token.is_empty() && !token.contains(['\r', '\n'])).then(|| token.to_owned())
}

pub(super) fn fetch() -> Vec<Value> {
    let Some(token) = credential() else {
        return Vec::new();
    };
    let agent = super::proxy::builder_for("https://api.github.com")
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .redirects(0)
        .build();
    agent
        .get("https://api.github.com/copilot_internal/user")
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "Orlaya")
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
    fn reads_quota_and_reset_without_inventing_unlimited_usage() {
        let rows = quota_rows(&json!({
            "quota_reset_date": "2026-12-01",
            "quota_snapshots": {
                "premium_interactions": {"percent_remaining": 59.9},
                "chat": {"unlimited": true, "percent_remaining": 100},
                "completions": {"remaining": 0}
            }
        }));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "premium_interactions");
        assert!((rows[0]["used_percent"].as_f64().unwrap() - 40.1).abs() < 1e-9);
        assert_eq!(rows[0]["resets_at_ms"], 1796083200000_i64);
    }

    #[test]
    fn rfc3339_and_missing_data() {
        assert_eq!(
            reset_ms(&json!({"quota_reset_date_utc":"2026-12-01T00:00:00Z"})),
            1796083200000
        );
        assert!(quota_rows(&json!({})).is_empty());
        assert_eq!(reset_ms(&json!({"quota_reset_date":"invalid"})), 0);
    }
}
