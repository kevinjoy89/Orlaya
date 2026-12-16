use std::collections::HashMap;
use std::path::Path;

use chrono::TimeZone as _;
use serde_json::{json, Value};

#[derive(Clone, Default)]
struct Turn {
    record_id: Option<String>,
    timestamp_ms: Option<i64>,
    model: Option<String>,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_creation: u64,
    reasoning: u64,
}

impl Turn {
    fn total(&self) -> u64 {
        self.input
            .saturating_add(self.output)
            .saturating_add(self.cache_read)
            .saturating_add(self.cache_creation)
    }
}

pub(super) fn read_file(
    tool: &str,
    path: &Path,
    _size: u64,
    fallback_ms: i64,
) -> Result<Vec<Value>, String> {
    let bytes = std::fs::read(path).map_err(|_| "could not read local session".to_owned())?;
    let Some(last_newline) = bytes.iter().rposition(|byte| *byte == b'\n') else {
        return Ok(Vec::new());
    };

    let mut session = None;
    let mut project = None;
    let mut session_timestamp = None;
    let mut order = Vec::new();
    let mut turns: HashMap<String, Turn> = HashMap::new();
    for raw in bytes[..=last_newline].split(|byte| *byte == b'\n') {
        let Ok(record) = serde_json::from_slice::<Value>(raw) else {
            continue;
        };
        match text(&record, "type") {
            Some("session") => {
                if session.is_none() {
                    session = text(&record, "id").map(str::to_owned);
                }
                if project.is_none() {
                    project = text(&record, "cwd").map(str::to_owned);
                }
                if session_timestamp.is_none() {
                    session_timestamp = record.get("timestamp").and_then(timestamp_ms);
                }
            }
            Some("message") => {
                let Some(message) = record.get("message") else {
                    continue;
                };
                if text(message, "role") != Some("assistant") {
                    continue;
                }
                let Some(usage) = message.get("usage") else {
                    continue;
                };
                let record_id = text(&record, "id").map(str::to_owned);
                let identity = record_id
                    .clone()
                    .unwrap_or_else(|| format!("\0anon{}", order.len()));
                let timestamp = record
                    .get("timestamp")
                    .and_then(timestamp_ms)
                    .or_else(|| message.get("timestamp").and_then(timestamp_ms));
                let counts = Turn {
                    record_id,
                    timestamp_ms: timestamp,
                    model: text(message, "model").map(str::to_owned),
                    input: amount(usage, "input"),
                    output: amount(usage, "output"),
                    cache_read: amount(usage, "cacheRead"),
                    cache_creation: amount(usage, "cacheWrite"),
                    reasoning: amount(usage, "reasoning"),
                };
                if counts.total() == 0 {
                    continue;
                }
                if !turns.contains_key(&identity) {
                    order.push(identity.clone());
                    turns.insert(identity.clone(), counts.clone());
                } else if turns
                    .get(&identity)
                    .is_some_and(|existing| counts.total() > existing.total())
                {
                    turns.insert(identity, counts);
                }
            }
            _ => {}
        }
    }

    let session = session
        .or_else(|| session_from_path(path))
        .unwrap_or_else(|| "local-session".into());
    if project.is_none() {
        project = project_from_path(path);
    }
    let mut events = Vec::with_capacity(order.len());
    for identity in order {
        let Some(turn) = turns.remove(&identity) else {
            continue;
        };
        let timestamp = turn
            .timestamp_ms
            .or(session_timestamp)
            .unwrap_or(fallback_ms);
        let Some(timestamp) = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(timestamp)
            .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        else {
            continue;
        };
        events.push(json!({
            "dedupeKey": turn.record_id.map(|id| format!("{session}#{id}")),
            "tool": tool,
            "timestamp": timestamp,
            "model": turn.model,
            "inputTokens": turn.input,
            "outputTokens": turn.output,
            "cacheCreationTokens": turn.cache_creation,
            "cacheReadTokens": turn.cache_read,
            "thinkingTokens": turn.reasoning,
            "sessionId": session,
            "projectPath": project,
        }));
    }
    Ok(events)
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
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
                        .map(|number| number.round() as u64)
                })
                .or_else(|| value.as_str()?.trim().parse::<u64>().ok())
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
        let raw = text.parse::<i64>().ok()?;
        return Some(if raw < 10_000_000_000 {
            raw.saturating_mul(1000)
        } else {
            raw
        });
    }
    let raw = value.as_f64()?.floor();
    if !raw.is_finite() || raw <= 0.0 || raw > i64::MAX as f64 {
        return None;
    }
    let raw = raw as i64;
    Some(if raw < 10_000_000_000 {
        raw.saturating_mul(1000)
    } else {
        raw
    })
}

fn session_from_path(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_str()?;
    match stem.rsplit_once('_') {
        Some((_, id)) if !id.is_empty() => Some(id.to_owned()),
        _ => Some(stem.to_owned()),
    }
}

fn project_from_path(path: &Path) -> Option<String> {
    let directory = path.parent()?.file_name()?.to_str()?;
    let body = directory.strip_prefix("--")?.strip_suffix("--")?;
    (!body.is_empty()).then(|| format!("/{}", body.replace('-', "/")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_FILE: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn sibling_products_keep_their_identity_and_merge_repeated_snapshots() {
        let dir = std::env::temp_dir().join(format!(
            "orlaya-pi-reader-{}-{}",
            std::process::id(),
            NEXT_FILE.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.jsonl");
        let header = r#"{"type":"session","id":"session-1","timestamp":"2026-12-01T12:00:00Z","cwd":"/work/app"}"#;
        let first = r#"{"type":"message","id":"message-1","timestamp":"2026-12-01T12:01:00Z","message":{"role":"assistant","model":"model-a","usage":{"input":10,"output":2,"cacheRead":3,"cacheWrite":1}}}"#;
        let latest = r#"{"type":"message","id":"message-1","timestamp":"2026-12-01T12:01:00Z","message":{"role":"assistant","model":"model-a","usage":{"input":20,"output":4,"cacheRead":3,"cacheWrite":1}}}"#;
        std::fs::write(&path, format!("{header}\n{first}\n{latest}\n")).unwrap();
        let size = std::fs::metadata(&path).unwrap().len();

        for tool in ["pi", "cola", "omp"] {
            let events = read_file(tool, &path, size, 0).unwrap();
            assert_eq!(events.len(), 1);
            assert_eq!(events[0]["tool"], tool);
            assert_eq!(events[0]["inputTokens"], 20);
            assert_eq!(events[0]["dedupeKey"], "session-1#message-1");
            assert_eq!(events[0]["projectPath"], "/work/app");
        }

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn follows_the_legacy_seconds_and_milliseconds_boundary() {
        assert_eq!(
            timestamp_ms(&json!(10_000_000_001_i64)),
            Some(10_000_000_001)
        );
        assert_eq!(
            timestamp_ms(&json!(1_700_000_000.9)),
            Some(1_700_000_000_000)
        );
        assert_eq!(timestamp_ms(&json!(-1)), None);
        assert_eq!(timestamp_ms(&json!("-1")), Some(-1_000));
    }

    #[test]
    fn missing_ids_use_gateway_fallback_and_path_labels_match_legacy() {
        let dir = std::env::temp_dir().join(format!(
            "orlaya-pi-reader-fallback-{}-{}",
            std::process::id(),
            NEXT_FILE.fetch_add(1, Ordering::Relaxed)
        ));
        let workspace = dir.join("--Users-dev-work-app--");
        std::fs::create_dir_all(&workspace).unwrap();
        let path = workspace.join("2026-12-01T12-01-00Z_a1b2c3.jsonl");
        let record = r#"{"type":"message","timestamp":"2026-12-01T12:01:00Z","message":{"role":"assistant","model":"model-a","usage":{"input":10,"output":2}}}"#;
        std::fs::write(&path, format!("{record}\n")).unwrap();
        let size = std::fs::metadata(&path).unwrap().len();
        let events = read_file("pi", &path, size, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["sessionId"], "a1b2c3");
        assert_eq!(events[0]["projectPath"], "/Users/dev/work/app");
        assert!(events[0]["dedupeKey"].is_null());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn first_valid_session_header_remains_authoritative() {
        let dir = std::env::temp_dir().join(format!(
            "orlaya-pi-reader-header-{}-{}",
            std::process::id(),
            NEXT_FILE.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.jsonl");
        let first = r#"{"type":"session","id":"session-first","cwd":"/work/first","timestamp":"2026-12-01T10:00:00Z"}"#;
        let second = r#"{"type":"session","id":"session-second","cwd":"/work/second","timestamp":"2026-12-01T11:00:00Z"}"#;
        let record = r#"{"type":"message","id":"message-1","message":{"role":"assistant","usage":{"input":10,"output":2}}}"#;
        std::fs::write(&path, format!("{first}\n{second}\n{record}\n")).unwrap();
        let size = std::fs::metadata(&path).unwrap().len();
        let events = read_file("pi", &path, size, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["sessionId"], "session-first");
        assert_eq!(events[0]["projectPath"], "/work/first");
        assert_eq!(events[0]["timestamp"], "2026-12-01T10:00:00.000Z");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
