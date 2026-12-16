use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use chrono::TimeZone as _;
use serde_json::Value;

pub(super) fn projects_root() -> Option<std::path::PathBuf> {
    let root = std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".claude")))?;
    Some(root.join("projects"))
}

pub(super) fn discover(root: &Path) -> io::Result<Vec<std::path::PathBuf>> {
    let mut directories = vec![root.to_path_buf()];
    let mut files = Vec::new();
    while let Some(directory) = directories.pop() {
        let entries = match std::fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if directory == root => return Err(error),
            Err(error) => {
                log::warn!("Cannot inspect a Claude Code session directory: {error}");
                continue;
            }
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                directories.push(entry.path());
            } else if kind.is_file() && entry.path().extension().is_some_and(|ext| ext == "jsonl") {
                files.push(entry.path());
            }
        }
    }
    files.sort();
    Ok(files)
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct ClaudeUsage {
    pub timestamp_ms: Option<i64>,
    pub model: Option<String>,
    pub input: f64,
    pub output: f64,
    pub cache_creation: f64,
    pub cache_read: f64,
    pub thinking: Option<f64>,
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub message_id: String,
    pub request_id: Option<String>,
}

fn string(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn counter(usage: &Value, key: &str) -> f64 {
    usage
        .get(key)
        .and_then(|value| {
            value.as_f64().or_else(|| {
                value
                    .as_str()
                    .and_then(|text| text.trim().parse::<f64>().ok())
            })
        })
        .filter(|number| number.is_finite() && *number > 0.0)
        .unwrap_or(0.0)
}

pub(super) fn parse_line(line: &str) -> Option<ClaudeUsage> {
    let row: Value = serde_json::from_str(line).ok()?;
    if row.get("type")?.as_str()? != "assistant" {
        return None;
    }
    let message = row.get("message")?;
    let usage = message.get("usage")?.as_object()?;
    if usage.is_empty() {
        return None;
    }
    let usage = message.get("usage")?;
    let thinking = usage
        .get("output_tokens_details")
        .map(|details| counter(details, "thinking_tokens"));
    Some(ClaudeUsage {
        timestamp_ms: row
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(parse_timestamp_ms),
        model: string(message.get("model")).map(str::to_owned),
        input: counter(usage, "input_tokens"),
        output: counter(usage, "output_tokens"),
        cache_creation: counter(usage, "cache_creation_input_tokens"),
        cache_read: counter(usage, "cache_read_input_tokens"),
        thinking,
        session_id: string(row.get("sessionId"))
            .or_else(|| string(row.get("session_id")))
            .map(str::to_owned),
        cwd: string(row.get("cwd")).map(str::to_owned),
        message_id: string(message.get("id"))?.to_owned(),
        request_id: string(row.get("requestId")).map(str::to_owned),
    })
}

fn parse_timestamp_ms(raw: &str) -> Option<i64> {
    let stamp = raw.trim();
    if stamp.is_empty() {
        return None;
    }
    if let Ok(timestamp) = chrono::DateTime::parse_from_rfc3339(stamp) {
        return Some(timestamp.timestamp_millis());
    }
    if let Ok(timestamp) = chrono::NaiveDateTime::parse_from_str(stamp, "%Y-%m-%dT%H:%M:%S%.f") {
        return chrono::Local
            .from_local_datetime(&timestamp)
            .single()
            .map(|timestamp| timestamp.timestamp_millis());
    }
    let epoch = stamp.parse::<i64>().ok()?;
    if epoch < 10_000_000_000 {
        epoch.checked_mul(1000)
    } else {
        Some(epoch)
    }
}

pub(super) fn project_fallback(path: &Path) -> Option<String> {
    let mut components = path.components().peekable();
    while let Some(component) = components.next() {
        if component.as_os_str() != "projects" {
            continue;
        }
        let segment = components.next()?.as_os_str().to_str()?;
        return Some(if segment.starts_with('-') {
            segment.replace("--", "/.").replace('-', "/")
        } else {
            segment.to_owned()
        });
    }
    None
}

#[derive(Default)]
pub(super) struct ClaudeUsageCollector {
    rows: HashMap<String, ClaudeUsage>,
}

impl ClaudeUsageCollector {
    pub fn push_line(&mut self, line: &str) {
        let Some(row) = parse_line(line) else {
            return;
        };
        let key = row.message_id.clone();
        let total = |r: &ClaudeUsage| r.input + r.output + r.cache_creation + r.cache_read;
        match self.rows.get_mut(&key) {
            Some(previous) => {
                let keep = |old: &Option<String>, next: &Option<String>| {
                    old.clone().or_else(|| next.clone())
                };
                let timestamp_ms = previous.timestamp_ms.or(row.timestamp_ms);
                let model = keep(&previous.model, &row.model);
                let session_id = keep(&previous.session_id, &row.session_id);
                let cwd = keep(&previous.cwd, &row.cwd);
                let request_id = keep(&previous.request_id, &row.request_id);
                if total(previous) < total(&row) {
                    *previous = row;
                }
                previous.timestamp_ms = timestamp_ms;
                previous.model = model;
                previous.session_id = session_id;
                previous.cwd = cwd;
                previous.request_id = request_id;
            }
            None => {
                self.rows.insert(key, row);
            }
        }
    }

    pub fn into_rows(self, fallback_ms: i64) -> Vec<ClaudeUsage> {
        self.rows
            .into_values()
            .map(|mut row| {
                if row.timestamp_ms.is_none() {
                    row.timestamp_ms = Some(fallback_ms);
                }
                row
            })
            .collect()
    }
}

/// Read an append-only segment, retaining complete lines until they are acknowledged
pub(super) fn read_file(
    path: &Path,
    offset: u64,
    fallback_ms: i64,
) -> io::Result<(Vec<ClaudeUsage>, u64)> {
    let mut file = File::open(path)?;
    let metadata = file.metadata()?;
    let start = if offset > metadata.len() { 0 } else { offset };
    file.seek(SeekFrom::Start(start))?;
    let mut reader = BufReader::new(file.take(metadata.len() - start));
    let mut cursor = start;
    let mut collector = ClaudeUsageCollector::default();
    while cursor - start < 16 * 1024 * 1024 {
        let mut bytes = Vec::new();
        let count = super::codex_reader::read_complete_line(&mut reader, &mut bytes)?;
        if count == 0 || bytes.last() != Some(&b'\n') {
            break;
        }
        cursor += count as u64;
        if let Ok(line) = std::str::from_utf8(&bytes) {
            collector.push_line(line);
        }
    }
    let file = reader.into_inner().into_inner();
    let after = file.metadata()?;
    let current = std::fs::metadata(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.dev() != current.dev() || metadata.ino() != current.ino() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "source was replaced during reading",
            ));
        }
    }
    if after.len() < cursor || current.len() < cursor {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "source was truncated during reading",
        ));
    }
    Ok((collector.into_rows(fallback_ms), cursor))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn line(message_id: &str, request_id: &str, output: f64) -> String {
        json!({"type":"assistant", "timestamp":"2026-10-01T12:30:00Z", "sessionId":"session-1", "cwd":"/project", "requestId":request_id, "message":{"id":message_id,"model":"claude-test", "usage":{"input_tokens":10,"output_tokens":output,"cache_creation_input_tokens":20,"cache_read_input_tokens":30,"output_tokens_details":{"thinking_tokens":3}}}}).to_string()
    }

    #[test]
    fn retains_separate_cache_buckets_and_thinking_subset() {
        let row = parse_line(&line("msg-1", "req-1", 8.0)).unwrap();
        assert_eq!(
            (
                row.input,
                row.cache_creation,
                row.cache_read,
                row.output,
                row.thinking
            ),
            (10.0, 20.0, 30.0, 8.0, Some(3.0))
        );
        assert_eq!(row.timestamp_ms, Some(1790857800000));
        assert_eq!(row.session_id.as_deref(), Some("session-1"));
        assert_eq!(row.cwd.as_deref(), Some("/project"));
    }

    #[test]
    fn deduplicates_snapshots_by_message_identity() {
        let mut c = ClaudeUsageCollector::default();
        c.push_line(&line("msg-1", "req-1", 2.0));
        c.push_line(&line("msg-1", "req-1", 8.0));
        c.push_line(&line("msg-1", "req-1", 2.0));
        c.push_line(&line("msg-1", "req-2", 5.0));
        let rows = c.into_rows(0);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].output, 8.0);
    }

    #[test]
    fn keeps_the_largest_raw_fractional_snapshot_and_accepts_string_counts() {
        let mut collector = ClaudeUsageCollector::default();
        collector.push_line(&line("msg-1", "req-1", 5.41));
        collector.push_line(&line("msg-1", "req-1", 5.49));
        let rows = collector.into_rows(0);
        assert_eq!(rows[0].output, 5.49);

        let mut row: Value = serde_json::from_str(&line("msg-2", "req-2", 1.5)).unwrap();
        row["message"]["usage"]["input_tokens"] = json!("10.25");
        row["message"]["usage"]["output_tokens_details"]["thinking_tokens"] = json!("2.75");
        let parsed = parse_line(&row.to_string()).unwrap();
        assert_eq!(parsed.input, 10.25);
        assert_eq!(parsed.thinking, Some(2.75));
    }

    #[test]
    fn reads_legacy_timestamp_dialects_and_project_fallback() {
        let local = serde_json::json!({
            "type": "assistant",
            "timestamp": "2026-10-01T12:30:00.000",
            "cwd": "",
            "message": {"id":"m", "usage":{"input_tokens":1}}
        });
        let parsed = parse_line(&local.to_string()).unwrap();
        let naive = chrono::NaiveDateTime::parse_from_str(
            "2026-10-01T12:30:00.000",
            "%Y-%m-%dT%H:%M:%S%.f",
        )
        .unwrap();
        let expected = chrono::Local
            .from_local_datetime(&naive)
            .single()
            .unwrap()
            .timestamp_millis();
        assert_eq!(parsed.timestamp_ms, Some(expected));
        assert_eq!(parse_timestamp_ms("1790857800"), Some(1_790_857_800_000));
        assert_eq!(parse_timestamp_ms("1790857800000"), Some(1_790_857_800_000));
        assert_eq!(
            project_fallback(Path::new(
                "/h/.claude/projects/-Users-w--proj/session.jsonl"
            )),
            Some("/Users/w/.proj".into())
        );
    }

    #[test]
    fn merges_largest_snapshot_and_first_available_attribution() {
        let first = r#"{"type":"assistant","timestamp":"bad","message":{"id":"msg-1","usage":{"input_tokens":10,"output_tokens":5}}}"#;
        let second = r#"{"type":"assistant","timestamp":"2026-10-01T12:30:00Z","sessionId":"session-1","cwd":"/project","message":{"id":"msg-1","model":"model-1","usage":{"input_tokens":10,"output_tokens":3}}}"#;
        let mut collector = ClaudeUsageCollector::default();
        collector.push_line(first);
        collector.push_line(second);
        let rows = collector.into_rows(0);
        assert_eq!(rows[0].timestamp_ms, Some(1790857800000));
        assert_eq!(rows[0].session_id.as_deref(), Some("session-1"));
        assert_eq!(rows[0].cwd.as_deref(), Some("/project"));
        assert_eq!(rows[0].model.as_deref(), Some("model-1"));
        assert_eq!(rows[0].output, 5.0);
    }

    #[test]
    fn accepts_legacy_billable_usage_even_when_error_flag_is_present() {
        assert!(parse_line("not json").is_none());
        let mut row: Value = serde_json::from_str(&line("msg", "req", 8.0)).unwrap();
        row["isApiErrorMessage"] = json!(true);
        assert!(parse_line(&row.to_string()).is_some());
        row["isApiErrorMessage"] = json!(false);
        row["message"]["usage"]["input_tokens"] = json!(-1);
        assert_eq!(parse_line(&row.to_string()).unwrap().input, 0.0);
        row["message"]["usage"]["input_tokens"] = json!(10);
        row["message"]["id"] = Value::Null;
        assert!(parse_line(&row.to_string()).is_none());
    }

    #[test]
    fn discovers_sessions_and_nested_agent_logs() {
        let root =
            std::env::temp_dir().join(format!("orlaya-claude-discovery-{}", std::process::id()));
        let nested = root.join("workspace/session/subagents");
        std::fs::create_dir_all(&nested).unwrap();
        let main = root.join("workspace/session.jsonl");
        let agent = nested.join("agent.jsonl");
        std::fs::write(&main, "{}\n").unwrap();
        std::fs::write(&agent, "{}\n").unwrap();
        std::fs::write(nested.join("metadata.json"), "{}").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, nested.join("loop")).unwrap();
        let files = discover(&root).unwrap();
        assert_eq!(files.len(), 2);
        assert!(files.contains(&main));
        assert!(files.contains(&agent));
        std::fs::remove_dir_all(root).unwrap();
    }
}
