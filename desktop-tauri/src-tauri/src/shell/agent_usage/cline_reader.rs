use std::collections::HashMap;
use std::path::{Path, PathBuf};

use chrono::TimeZone as _;
use serde_json::{json, Value};

pub(super) fn read_file(path: &Path, _size: u64) -> Result<Vec<Value>, String> {
    let Ok(bytes) = std::fs::read(path) else {
        return Ok(Vec::new());
    };
    let Ok(root) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(Vec::new());
    };
    let session = root
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            path.file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_suffix(".messages.json"))
                .map(str::to_owned)
        })
        .or_else(|| {
            path.parent()
                .and_then(Path::file_name)
                .map(|name| name.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| "local-session".into());
    let project = project_from_sibling(path);
    let messages = root
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut occurrences: HashMap<i64, usize> = HashMap::new();
    let mut events = Vec::new();
    for message in &messages {
        if message.get("role").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let Some(metrics) = message.get("metrics") else {
            continue;
        };
        let prompt = amount(metrics, "inputTokens");
        let cache_read = amount(metrics, "cacheReadTokens");
        let cache_creation = amount(metrics, "cacheWriteTokens");
        let output = amount(metrics, "outputTokens");
        let Some(timestamp_ms) = ["ts", "timestamp", "created_at"]
            .iter()
            .find_map(|key| message.get(*key).and_then(timestamp_ms))
        else {
            continue;
        };
        let Some(timestamp) = iso_timestamp(timestamp_ms) else {
            continue;
        };
        let identity = message
            .get("id")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                let occurrence = occurrences.entry(timestamp_ms).or_default();
                let identity = format!("t{timestamp_ms}#{}", *occurrence);
                *occurrence += 1;
                identity
            });
        if prompt
            .saturating_add(output)
            .saturating_add(cache_read)
            .saturating_add(cache_creation)
            == 0
        {
            continue;
        }
        let model = model_id(message);
        events.push(json!({
            "dedupeKey": format!("{session}#{identity}"),
            "tool": "cline",
            "timestamp": timestamp,
            "model": model,
            "inputTokens": prompt.saturating_sub(cache_read),
            "outputTokens": output,
            "cacheCreationTokens": cache_creation,
            "cacheReadTokens": cache_read,
            "thinkingTokens": 0,
            "sessionId": session,
            "projectPath": project,
        }));
    }
    Ok(events)
}

fn project_from_sibling(transcript: &Path) -> Option<String> {
    for metadata in metadata_candidates(transcript) {
        let Ok(bytes) = std::fs::read(&metadata) else {
            continue;
        };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if let Some(project) = project_from(&value) {
            return Some(project);
        }
    }
    None
}

fn metadata_candidates(transcript: &Path) -> Vec<PathBuf> {
    let Some(name) = transcript.file_name().and_then(|value| value.to_str()) else {
        return Vec::new();
    };
    let Some(stem) = name.strip_suffix(".messages.json") else {
        return Vec::new();
    };
    let mut candidates = vec![transcript.with_file_name(format!("{stem}.json"))];
    if let (Some(directory), Some(parent), Some(dir_name)) = (
        transcript.parent(),
        transcript.parent().and_then(Path::parent),
        transcript
            .parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str()),
    ) {
        if dir_name != stem {
            let agent_dir = format!("{dir_name}__{stem}");
            candidates.push(parent.join(&agent_dir).join(format!("{agent_dir}.json")));
            candidates.push(directory.join(format!("{dir_name}.json")));
        }
    }
    candidates
}

fn project_from(value: &Value) -> Option<String> {
    let path = ["cwd", "workspace_root", "workspaceRoot"]
        .iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .filter(|path| !path.is_empty())?;
    basename(path)
}

fn model_id(message: &Value) -> Option<&str> {
    ["modelInfo", "model"]
        .iter()
        .filter_map(|key| message.get(*key))
        .find_map(|value| {
            value
                .as_str()
                .or_else(|| value.get("id").and_then(Value::as_str))
        })
        .or_else(|| message.get("modelId").and_then(Value::as_str))
        .filter(|value| !value.is_empty())
}

fn amount(value: &Value, key: &str) -> u64 {
    value
        .get(key)
        .and_then(|value| {
            value.as_u64().or_else(|| {
                value
                    .as_f64()
                    .filter(|number| number.is_finite())
                    .map(|number| number as u64)
            })
        })
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_without_ids_keep_timestamp_scoped_occurrence_keys() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("cline-reader");
        let path = directory.path().join("session.messages.json");
        std::fs::write(
            &path,
            r#"{"sessionId":"session-1","messages":[{"role":"assistant","ts":1700000000000,"metrics":{}},{"role":"assistant","ts":1700000000000,"metrics":{"inputTokens":10}},{"role":"assistant","ts":1700000000000,"metrics":{"inputTokens":20}}]}"#,
        )
        .unwrap();

        let events = read_file(&path, 200).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["dedupeKey"], "session-1#t1700000000000#1");
        assert_eq!(events[1]["dedupeKey"], "session-1#t1700000000000#2");
    }

    #[test]
    fn accepts_legacy_timestamp_and_model_fields() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("cline-legacy-fields");
        let path = directory.path().join("session.messages.json");
        std::fs::write(
            &path,
            r#"{"sessionId":"session-1","messages":[{"id":"call-1","role":"assistant","timestamp":"2026-09-04T04:43:44.442Z","model":{"id":"model-a"},"metrics":{"inputTokens":10,"outputTokens":2}},{"id":"call-2","role":"assistant","created_at":1788497024,"modelId":"model-b","metrics":{"inputTokens":20,"outputTokens":3}}]}"#,
        )
        .unwrap();

        let events = read_file(&path, 200).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["timestamp"], "2026-09-04T04:43:44.442Z");
        assert_eq!(events[0]["model"], "model-a");
        assert_eq!(events[1]["timestamp"], "2026-09-04T04:43:44.000Z");
        assert_eq!(events[1]["model"], "model-b");
    }

    #[test]
    fn uses_the_legacy_seconds_and_milliseconds_boundary() {
        assert_eq!(
            timestamp_ms(&serde_json::json!(10_000_000_001_i64)),
            Some(10_000_000_001)
        );
    }

    #[test]
    fn accepts_legacy_local_and_signed_timestamp_strings() {
        let local = chrono::NaiveDateTime::parse_from_str(
            "2026-09-04T04:43:44.442",
            "%Y-%m-%dT%H:%M:%S%.f",
        )
        .unwrap();
        let expected = chrono::Local
            .from_local_datetime(&local)
            .single()
            .unwrap()
            .timestamp_millis();

        assert_eq!(
            timestamp_ms(&serde_json::json!("2026-09-04T04:43:44.442")),
            Some(expected)
        );
        assert_eq!(timestamp_ms(&serde_json::json!("-1")), Some(-1000));
        assert_eq!(timestamp_ms(&serde_json::json!(-1_i64)), None);
        assert_eq!(
            iso_timestamp(-1000).as_deref(),
            Some("1969-12-31T23:59:59.000Z")
        );
    }

    #[test]
    fn reads_project_from_session_metadata_and_ignores_transcript_cwd() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("cline-project-meta");
        let path = directory.path().join("session.messages.json");
        std::fs::write(
            directory.path().join("session.json"),
            r#"{"cwd":"/Users/demo/project"}"#,
        )
        .unwrap();
        std::fs::write(
            &path,
            r#"{"sessionId":"session-1","cwd":"/wrong/transcript-path","messages":[{"id":"call-1","role":"assistant","ts":1700000000000,"metrics":{"inputTokens":10}}]}"#,
        )
        .unwrap();

        let events = read_file(&path, 200).unwrap();
        assert_eq!(events[0]["projectPath"], "project");
    }

    #[test]
    fn malformed_snapshots_produce_no_events() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("cline-invalid-json");
        let path = directory.path().join("session.messages.json");
        std::fs::write(&path, "{not json").unwrap();

        assert!(read_file(&path, 200).unwrap().is_empty());
    }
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
        let raw = text.parse::<i64>().ok()?;
        return Some(if raw < 10_000_000_000 {
            raw.saturating_mul(1000)
        } else {
            raw
        });
    }
    let raw = value
        .as_u64()
        .and_then(|number| i64::try_from(number).ok())?;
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
