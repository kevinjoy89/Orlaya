use std::path::Path;

use chrono::TimeZone as _;
use serde_json::{json, Value};

pub(super) fn read_file(path: &Path, _size: u64, _fallback_ms: i64) -> Result<Vec<Value>, String> {
    let bytes = std::fs::read(path).map_err(|_| "could not read local chat snapshot".to_owned())?;
    let root: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "local chat snapshot is not valid JSON".to_owned())?;
    let session = root
        .pointer("/conversationRecord/sessionId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            root.get("tag")
                .and_then(Value::as_str)
                .filter(|tag| !tag.is_empty())
        })
        .map(str::to_owned)
        .or_else(|| {
            path.file_stem().map(|stem| {
                let stem = stem.to_string_lossy();
                stem.strip_prefix("chat-").unwrap_or(&stem).to_owned()
            })
        })
        .unwrap_or_default();
    let project = project_from(&root);
    let messages = root
        .pointer("/conversationRecord/messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut events = Vec::new();
    for (index, message) in messages.iter().enumerate() {
        let Some(tokens) = message.get("tokens") else {
            continue;
        };
        let input = amount(tokens, "input");
        let cached = amount(tokens, "cached");
        let output = amount(tokens, "output");
        let reasoning = amount(tokens, "thoughts");
        let Some(timestamp) = message
            .get("timestamp")
            .and_then(timestamp_ms)
            .and_then(iso_timestamp)
        else {
            continue;
        };
        let identity = message
            .get("id")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("idx{index}"));
        events.push(json!({
            "dedupeKey": format!("codely#{session}#{identity}"),
            "tool": "codely",
            "timestamp": timestamp,
            "model": message
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|model| !model.is_empty()),
            "inputTokens": input.saturating_sub(cached),
            "outputTokens": output,
            "cacheCreationTokens": 0,
            "cacheReadTokens": cached,
            "thinkingTokens": reasoning,
            "sessionId": session,
            "projectPath": project,
        }));
    }
    Ok(events)
}

fn project_from(root: &Value) -> Option<String> {
    root.get("clientHistory")
        .and_then(Value::as_array)
        .and_then(|history| history.first())
        .and_then(|item| item.get("parts"))
        .and_then(Value::as_array)
        .and_then(|parts| parts.first())
        .and_then(|part| part.get("text"))
        .and_then(Value::as_str)
        .and_then(|text| {
            text.split_once("I'm currently working in the directory:")
                .map(|(_, path)| path)
        })
        .and_then(|path| path.lines().next())
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .and_then(basename)
}

fn amount(value: &Value, key: &str) -> u64 {
    value
        .get(key)
        .and_then(|value| {
            value
                .as_u64()
                .or_else(|| {
                    value
                        .as_f64()
                        .filter(|number| number.is_finite() && *number >= 0.0)
                        .map(|number| number as u64)
                })
                .or_else(|| {
                    value
                        .as_str()?
                        .trim()
                        .parse::<f64>()
                        .ok()
                        .map(|number| number.max(0.0) as u64)
                })
        })
        .unwrap_or(0)
}

fn timestamp_ms(value: &Value) -> Option<i64> {
    if let Some(text) = value.as_str() {
        let text = text.trim();
        if let Ok(timestamp) = chrono::DateTime::parse_from_rfc3339(text) {
            return Some(timestamp.timestamp_millis());
        }
        if let Ok(timestamp) = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f") {
            return chrono::Local
                .from_local_datetime(&timestamp)
                .single()
                .map(|timestamp| timestamp.timestamp_millis());
        }
    }
    let raw = if let Some(text) = value.as_str() {
        text.trim().parse::<i64>().ok()?
    } else {
        i64::try_from(value.as_u64()?).ok()?
    };
    Some(if raw < 10_000_000_000 {
        raw.saturating_mul(1000)
    } else {
        raw
    })
}

fn iso_timestamp(value: i64) -> Option<String> {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(value)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

fn basename(path: &str) -> Option<String> {
    path.rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_snapshot_identity_and_token_stage_rules() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("codely-reader");
        let path = directory.path().join("chat-file-session.json");
        let root = json!({
            "updatedAt": "2026-09-04T04:43:44.000Z",
            "conversationRecord": {
                "sessionId": "session-1",
                "messages": [
                    {
                        "id": "message-1",
                        "timestamp": "2026-09-04T04:43:44.442Z",
                        "model": " model-a ",
                        "tokens": {"input": 100, "cached": 40, "output": 20, "thoughts": 5}
                    },
                    {"id": "undated", "tokens": {"input": 5, "output": 1}},
                    {
                        "id": "message-3",
                        "timestamp": 1788497024,
                        "tokens": {"input": 10, "cached": 15, "output": 2, "thoughts": 4}
                    }
                ]
            },
            "clientHistory": [{"parts": [{"text": "I'm currently working in the directory: /work/demo\nMore context"}]}]
        });
        std::fs::write(&path, root.to_string()).unwrap();

        let events = read_file(&path, 0, 1_788_497_024_000).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["dedupeKey"], "codely#session-1#message-1");
        assert_eq!(events[0]["timestamp"], "2026-09-04T04:43:44.442Z");
        assert_eq!(events[0]["model"], "model-a");
        assert_eq!(events[0]["inputTokens"], 60);
        assert_eq!(events[0]["cacheReadTokens"], 40);
        assert_eq!(events[0]["thinkingTokens"], 5);
        assert_eq!(events[0]["projectPath"], "demo");
        assert_eq!(events[1]["dedupeKey"], "codely#session-1#message-3");
        assert_eq!(events[1]["inputTokens"], 0);
        assert_eq!(events[1]["cacheReadTokens"], 15);
        assert_eq!(events[1]["thinkingTokens"], 4);
    }

    #[test]
    fn follows_the_legacy_seconds_and_milliseconds_boundary() {
        assert_eq!(
            timestamp_ms(&json!(10_000_000_001_i64)),
            Some(10_000_000_001)
        );
    }

    #[test]
    fn timestamp_matches_legacy_string_and_json_number_rules() {
        let local = chrono::NaiveDateTime::parse_from_str(
            "2026-09-04T04:43:44.442",
            "%Y-%m-%dT%H:%M:%S%.f",
        )
        .unwrap();
        let expected_local = chrono::Local
            .from_local_datetime(&local)
            .single()
            .unwrap()
            .timestamp_millis();

        assert_eq!(
            timestamp_ms(&json!(" 2026-09-04T04:43:44.442 ")),
            Some(expected_local)
        );
        assert_eq!(
            timestamp_ms(&json!("-10000000001")),
            Some(-10_000_000_001_000)
        );
        assert_eq!(timestamp_ms(&json!(-1_i64)), None);
        assert_eq!(
            iso_timestamp(-1000).as_deref(),
            Some("1969-12-31T23:59:59.000Z")
        );
    }
}
