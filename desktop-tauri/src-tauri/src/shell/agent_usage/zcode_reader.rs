use std::io::{BufRead, BufReader, Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::TimeZone as _;
use serde_json::{json, Map, Value};

use super::source_registry::{FileKind, SourceFile};

pub(super) struct Scan {
    pub events: Vec<Value>,
    pub offset: u64,
}

pub(super) fn discover() -> Vec<SourceFile> {
    let home = std::env::var_os("ZCODE_HOME")
        .map(|value| value.to_string_lossy().trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".zcode")));
    home.map(|home| discover_in(&home)).unwrap_or_default()
}

fn discover_in(home: &Path) -> Vec<SourceFile> {
    let cli = home.join("cli");
    let database = cli.join("db/db.sqlite");
    if database.is_file() {
        return source_file(database, FileKind::Sqlite)
            .into_iter()
            .collect();
    }
    let rollout = cli.join("rollout");
    let Ok(entries) = std::fs::read_dir(rollout) else {
        return Vec::new();
    };
    let mut files = entries
        .flatten()
        .filter_map(|entry| {
            let kind = entry.file_type().ok()?;
            if !kind.is_file() || !is_rollout_name(&entry.file_name().to_string_lossy()) {
                return None;
            }
            source_file(entry.path(), FileKind::Jsonl)
        })
        .collect::<Vec<_>>();
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn source_file(path: PathBuf, kind: FileKind) -> Option<SourceFile> {
    let metadata = std::fs::metadata(&path).ok()?;
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
        .unwrap_or(0);
    Some(
        SourceFile {
            path,
            kind,
            size: metadata.len(),
            mtime_ms,
        }
        .with_wal_activity(),
    )
}

fn is_rollout_name(name: &str) -> bool {
    name.strip_prefix("model-io-")
        .and_then(|rest| rest.strip_suffix(".jsonl"))
        .is_some_and(|session| session.starts_with("sess_") && session.len() > 5)
}

pub(super) fn read_file(path: &Path, start: u64, file_size: u64) -> Result<Scan, String> {
    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let actual_size = file.metadata().map_err(|error| error.to_string())?.len();
    if start > actual_size || start > file_size {
        return Err("ZCode log shrank past its cursor".into());
    }
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Err("could not seek local request log".into());
    }
    let limit = file_size.max(start).saturating_sub(start);
    let reader = BufReader::with_capacity(256 * 1024, (&mut file).take(limit));
    read_lines(reader, path, start)
}

fn read_lines<R: BufRead>(mut reader: R, path: &Path, start: u64) -> Result<Scan, String> {
    let fallback_session = session_from_filename(path);
    let mut events = Vec::new();
    let mut consumed = 0u64;
    let mut line = Vec::new();
    loop {
        line.clear();
        let size = reader
            .read_until(b'\n', &mut line)
            .map_err(|error| error.to_string())?;
        if size == 0 || line.last() != Some(&b'\n') {
            break;
        }
        consumed = consumed.saturating_add(size as u64);
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
        let Ok(text) = std::str::from_utf8(&line) else {
            continue;
        };
        let Ok(record) = serde_json::from_str::<Value>(text) else {
            continue;
        };
        if let Some(event) = event_from_record(&record, fallback_session.as_deref()) {
            events.push(event);
        }
    }
    Ok(Scan {
        events,
        offset: start.saturating_add(consumed),
    })
}

fn event_from_record(record: &Value, fallback_session: Option<&str>) -> Option<Value> {
    if record.get("type").and_then(Value::as_str) != Some("model_io") {
        return None;
    }
    let response = record.get("response")?;
    let metadata = response.get("providerMetadata")?.as_object()?;
    let body = metadata.iter().find_map(|(_, value)| {
        let body = value.as_object()?;
        body.get("usage")
            .is_some_and(Value::is_object)
            .then_some(body)
    })?;
    let usage = body.get("usage")?.as_object()?;
    let cached = number(usage, "cache_read_input_tokens").max(
        usage
            .get("prompt_tokens_details")
            .and_then(|details| details.get("cached_tokens"))
            .and_then(count_value)
            .unwrap_or(0.0),
    );
    let input = if usage.contains_key("input_tokens") {
        number(usage, "input_tokens")
    } else {
        (number(usage, "prompt_tokens") - cached).max(0.0)
    };
    let output = if usage.contains_key("output_tokens") {
        number(usage, "output_tokens")
    } else {
        number(usage, "completion_tokens")
    };
    let reasoning = number(usage, "reasoning_tokens").max(
        usage
            .get("output_tokens_details")
            .and_then(|details| details.get("reasoning_tokens"))
            .and_then(count_value)
            .unwrap_or(0.0),
    );
    let cache_creation = number(usage, "cache_creation_input_tokens")
        .max(
            usage
                .get("cache_creation")
                .and_then(count_value)
                .unwrap_or(0.0),
        )
        .max(
            body.get("cacheCreationInputTokens")
                .and_then(count_value)
                .unwrap_or(0.0),
        );
    if input + output + cached + cache_creation == 0.0 {
        return None;
    }
    let timestamp_ms =
        timestamp(record.get("completedAt")).or_else(|| timestamp(record.get("startedAt")))?;
    let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(timestamp_ms)?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let session = record
        .get("sessionId")
        .and_then(Value::as_str)
        .or(fallback_session)
        .unwrap_or("zcode-unknown");
    let request = record.get("requestId").and_then(Value::as_str);
    let attempt = record.get("attempt").and_then(Value::as_i64).unwrap_or(0);
    let model = record
        .get("model")
        .and_then(|model| model.get("modelId"))
        .and_then(Value::as_str)
        .or_else(|| response.get("modelId").and_then(Value::as_str));
    let dedupe_key = request.map(|request| format!("{session}#{request}#{attempt}"));
    Some(json!({
        "dedupeKey": dedupe_key,
        "tool": "zcode",
        "timestamp": timestamp,
        "model": model,
        "inputTokens": input,
        "outputTokens": output,
        "cacheCreationTokens": cache_creation,
        "cacheReadTokens": cached,
        "thinkingTokens": reasoning.min(output),
        "sessionId": session,
        "projectPath": null,
    }))
}

fn number(object: &Map<String, Value>, key: &str) -> f64 {
    object.get(key).and_then(count_value).unwrap_or(0.0)
}

fn count_value(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|number| number.is_finite() && *number >= 0.0)
}

fn timestamp(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    if let Some(text) = value.as_str() {
        let text = text.trim();
        if let Ok(date) = chrono::DateTime::parse_from_rfc3339(text) {
            return Some(date.timestamp_millis());
        }
        if let Ok(date) = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f") {
            return chrono::Local
                .from_local_datetime(&date)
                .single()
                .map(|date| date.timestamp_millis());
        }
        return text.parse::<i64>().ok().and_then(normalize_timestamp);
    }
    value
        .as_u64()
        .and_then(|raw| i64::try_from(raw).ok())
        .and_then(normalize_timestamp)
}

fn normalize_timestamp(value: i64) -> Option<i64> {
    let millis = if value < 10_000_000_000 {
        value.saturating_mul(1000)
    } else {
        value
    };
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(millis).map(|_| millis)
}

fn session_from_filename(path: &Path) -> Option<String> {
    path.file_name()?
        .to_str()?
        .strip_prefix("model-io-")?
        .strip_suffix(".jsonl")
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);
    const USAGE: &str = r#"{"type":"model_io","sessionId":"sess-a","requestId":"request-1","attempt":2,"completedAt":"2026-11-30T12:00:00Z","model":{"modelId":"model-a"},"response":{"modelId":"fallback-model","providerMetadata":{"anthropic":{"usage":{"prompt_tokens":100,"cache_read_input_tokens":60,"output_tokens":20,"reasoning_tokens":3,"cache_creation_input_tokens":2,"output_tokens_details":{"reasoning_tokens":4}},"cacheCreationInputTokens":5}}}}"#;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "orlaya-zcode-reader-{}-{}",
                std::process::id(),
                NEXT_DIR.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn parses_only_model_calls_and_maps_retry_identity_and_token_stages() {
        let record: Value = serde_json::from_str(USAGE).unwrap();
        let event = event_from_record(&record, Some("sess-file")).unwrap();
        assert_eq!(event["tool"], "zcode");
        assert_eq!(event["sessionId"], "sess-a");
        assert_eq!(event["dedupeKey"], "sess-a#request-1#2");
        assert_eq!(event["model"], "model-a");
        assert_eq!(event["inputTokens"], 40.0);
        assert_eq!(event["cacheReadTokens"], 60.0);
        assert_eq!(event["cacheCreationTokens"], 5.0);
        assert_eq!(event["outputTokens"], 20.0);
        assert_eq!(event["thinkingTokens"], 4.0);
        assert!(event_from_record(&json!({"type":"tool_result"}), None).is_none());
        assert!(event_from_record(&json!({"type":"model_io"}), None).is_none());
    }

    #[test]
    fn fractional_counts_are_netted_before_gateway_rounding() {
        let mut record: Value = serde_json::from_str(USAGE).unwrap();
        let usage = &mut record["response"]["providerMetadata"]["anthropic"]["usage"];
        usage["prompt_tokens"] = json!(10.4);
        usage["cache_read_input_tokens"] = json!(2.6);
        let event = event_from_record(&record, None).unwrap();
        let batch = super::super::prepare_gateway_batch(&[event], 0);
        assert_eq!(batch[0]["inputTokens"], 8);
        assert_eq!(batch[0]["cacheReadTokens"], 3);
    }

    #[test]
    fn timestamp_matches_legacy_string_and_json_number_rules() {
        let local = chrono::NaiveDateTime::parse_from_str(
            "2026-09-23T00:17:50.359",
            "%Y-%m-%dT%H:%M:%S%.f",
        )
        .unwrap();
        let expected_local = chrono::Local
            .from_local_datetime(&local)
            .single()
            .unwrap()
            .timestamp_millis();

        assert_eq!(
            timestamp(Some(&json!(" 2026-09-23T00:17:50.359 "))),
            Some(expected_local)
        );
        assert_eq!(
            timestamp(Some(&json!("-10000000001"))),
            Some(-10_000_000_001_000)
        );
        assert_eq!(timestamp(Some(&json!(-1_i64))), None);
        assert_eq!(
            timestamp(Some(&json!(1_788_452_302_u64))),
            Some(1_788_452_302_000)
        );
    }

    #[test]
    fn read_stops_before_a_partial_tail_and_resumes_when_completed() {
        let dir = TempDir::new();
        let path = dir.0.join("model-io-sess-file.jsonl");
        let bytes = format!("{USAGE}\n{{\"type\":\"model_io\"");
        std::fs::write(&path, &bytes).unwrap();
        let first = read_file(&path, 0, bytes.len() as u64).unwrap();
        assert_eq!(first.events.len(), 1);
        assert_eq!(first.offset, (USAGE.len() + 1) as u64);
        assert_eq!(first.events[0]["dedupeKey"], "sess-a#request-1#2");

        std::fs::write(&path, format!("{bytes}}}\n")).unwrap();
        let length = std::fs::metadata(&path).unwrap().len();
        let second = read_file(&path, first.offset, length).unwrap();
        assert!(second.events.is_empty());
        assert_eq!(second.offset, length);
        std::fs::write(&path, b"{}\n").unwrap();
        assert!(read_file(&path, second.offset, 3).is_err());
    }

    #[test]
    fn database_is_authoritative_and_rollouts_are_only_a_fallback() {
        let dir = TempDir::new();
        let cli = dir.0.join("cli");
        let database = cli.join("db/db.sqlite");
        let rollout = cli.join("rollout");
        std::fs::create_dir_all(database.parent().unwrap()).unwrap();
        std::fs::create_dir_all(&rollout).unwrap();
        std::fs::write(&database, b"sqlite").unwrap();
        std::fs::write(rollout.join("model-io-sess_a.jsonl"), b"{}\n").unwrap();
        std::fs::write(rollout.join("model-io-index.jsonl"), b"{}\n").unwrap();
        let files = discover_in(&dir.0);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, database);

        std::fs::remove_file(&database).unwrap();
        let files = discover_in(&dir.0);
        assert_eq!(files.len(), 1);
        assert!(files[0].path.ends_with("model-io-sess_a.jsonl"));
    }
}
