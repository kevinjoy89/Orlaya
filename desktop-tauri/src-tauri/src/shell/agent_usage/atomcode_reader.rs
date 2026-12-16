use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read as _, Seek as _, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use chrono::TimeZone as _;
use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};

use super::source_registry::{FileKind, SourceFile};

#[derive(Default)]
struct Counts {
    input: f64,
    cache_read: f64,
    output: f64,
}

impl Counts {
    fn total(&self) -> f64 {
        self.input + self.cache_read + self.output
    }
}

pub(super) fn discover() -> Vec<SourceFile> {
    let override_root = std::env::var_os("ATOMCODE_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let root = sessions_root(override_root, dirs::home_dir());
    root.map(|root| discover_in(&root)).unwrap_or_default()
}

fn sessions_root(override_root: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    override_root
        .map(|root| root.join("sessions"))
        .or_else(|| home.map(|home| home.join(".atomcode/sessions")))
}

fn discover_in(root: &Path) -> Vec<SourceFile> {
    let mut directories = vec![root.to_path_buf()];
    let mut files = Vec::new();
    while let Some(directory) = directories.pop() {
        let Ok(entries) = std::fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                directories.push(path);
            } else if kind.is_file()
                && path.extension().and_then(|value| value.to_str()) == Some("jsonl")
            {
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                let mtime_ms = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .and_then(|duration| i64::try_from(duration.as_millis()).ok())
                    .unwrap_or(0);
                files.push(SourceFile {
                    path,
                    kind: FileKind::Jsonl,
                    size: metadata.len(),
                    mtime_ms,
                });
            }
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

#[derive(Default)]
struct Turn {
    session: Option<String>,
    timestamp_ms: Option<i64>,
    model: Option<String>,
    counts: Counts,
    dedupe_key: Option<String>,
}

pub(super) fn read_file(path: &Path, _size: u64, fallback_ms: i64) -> Result<Vec<Value>, String> {
    read_from(path, 0, fallback_ms).map(|(events, _)| events)
}

pub(super) fn read_from(
    path: &Path,
    offset: u64,
    fallback_ms: i64,
) -> Result<(Vec<Value>, u64), String> {
    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();
    if offset > length {
        return Err(format!(
            "AtomCode log cursor {offset} is beyond current length {length}"
        ));
    }
    let start = offset;
    file.seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut reader = BufReader::new(file.take(length - start));
    let fallback_session = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_owned();
    let project = std::fs::read_to_string(path.with_extension("meta"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|meta| {
            meta.get("working_dir")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        });
    let mut turns = Vec::<Turn>::new();
    let mut turn_indexes = HashMap::<String, usize>::new();
    let mut line_index = 0usize;
    let mut next_offset = start;
    loop {
        let mut raw = Vec::new();
        let bytes_read = reader
            .read_until(b'\n', &mut raw)
            .map_err(|error| error.to_string())?;
        if bytes_read == 0 || raw.last() != Some(&b'\n') {
            break;
        }
        next_offset = next_offset.saturating_add(bytes_read as u64);
        raw.pop();
        let current_line = line_index;
        line_index += 1;
        if raw.is_empty() {
            continue;
        }
        let Ok(line) = serde_json::from_slice::<Value>(&raw) else {
            continue;
        };
        let Some(usage) = line.get("usage").filter(|value| value.is_object()) else {
            continue;
        };
        let counts = counts_from(usage);
        if counts.total() == 0.0 {
            continue;
        }
        let session = text(&line, "session_id");
        let timestamp_ms = timestamp(line.get("ts")).or_else(|| timestamp(line.get("iso")));
        let turn_id = line
            .get("turn_id")
            .and_then(Value::as_u64)
            .map(|number| number.to_string());
        let key = match (session.as_deref(), turn_id.as_deref(), timestamp_ms) {
            (Some(session), Some(turn_id), Some(timestamp)) => {
                format!("{session}#{turn_id}#{timestamp}")
            }
            _ => format!("line:{current_line}"),
        };
        let slot = match turn_indexes.get(&key) {
            Some(index) => *index,
            None => {
                let index = turns.len();
                turns.push(Turn {
                    dedupe_key: match (session.as_deref(), turn_id.as_deref(), timestamp_ms) {
                        (Some(session), Some(turn_id), Some(timestamp)) => {
                            Some(format!("{session}#{turn_id}#{timestamp}"))
                        }
                        _ => None,
                    },
                    ..Turn::default()
                });
                turn_indexes.insert(key.clone(), index);
                index
            }
        };
        let turn = &mut turns[slot];
        if turn.session.is_none() {
            turn.session = session;
        }
        if turn.timestamp_ms.is_none() {
            turn.timestamp_ms = timestamp_ms;
        }
        if turn.model.is_none() {
            turn.model = text(&line, "model").or_else(|| text(&line, "provider_model"));
        }
        if counts.total() > turn.counts.total() {
            turn.counts = counts;
        }
    }

    let mut events = Vec::with_capacity(turns.len());
    for turn in turns {
        let timestamp_ms = turn.timestamp_ms.unwrap_or(fallback_ms.max(0));
        let Some(timestamp) = chrono::DateTime::<Utc>::from_timestamp_millis(timestamp_ms) else {
            continue;
        };
        let session = turn.session.unwrap_or_else(|| fallback_session.clone());
        events.push(json!({
            "dedupeKey": turn.dedupe_key,
            "tool": "atomcode",
            "timestamp": timestamp.to_rfc3339_opts(SecondsFormat::Millis, true),
            "model": turn.model,
            "inputTokens": turn.counts.input,
            "outputTokens": turn.counts.output,
            "cacheCreationTokens": 0,
            "cacheReadTokens": turn.counts.cache_read,
            "thinkingTokens": 0,
            "sessionId": session,
            "projectPath": project,
            "source": path.to_string_lossy(),
        }));
    }
    Ok((events, next_offset))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_source_identity_and_workspace_metadata() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("atomcode-key");
        let path = directory.join("session.jsonl");
        std::fs::write(
            path.with_extension("meta"),
            r#"{"working_dir":"/work/project"}"#,
        )
        .unwrap();
        std::fs::write(
            &path,
            format!(
                "{}\n",
                r#"{"session_id":"s-1","turn_id":4,"ts":1784361677893,"model":"m","usage":{"prompt":30,"completion":5,"cached":8}}"#
            ),
        )
        .unwrap();

        let events = read_file(&path, 150, 1_700_000_000_000).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "s-1#4#1784361677893");
        assert_eq!(events[0]["projectPath"], "/work/project");
        assert_eq!(events[0]["sessionId"], "s-1");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn incomplete_turns_do_not_receive_synthetic_dedupe_keys() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("atomcode-anon");
        let path = directory.join("session.jsonl");
        std::fs::write(
            &path,
            format!(
                "{}\n",
                r#"{"usage":{"prompt":30,"completion":5,"cached":0}}"#
            ),
        )
        .unwrap();

        let events = read_file(&path, 56, 1_700_000_000_000).unwrap();
        assert_eq!(events.len(), 1);
        assert!(events[0]["dedupeKey"].is_null());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn nets_fractional_prompt_before_gateway_rounding_and_keeps_legacy_text() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("atomcode-fractional");
        let path = directory.join("session.jsonl");
        std::fs::write(
            &path,
            concat!(
                "{\"session_id\":\"s-1\",\"turn_id\":4,\"ts\":1784361677893,\"usage\":{\"prompt\":10.1,\"cached\":1.6,\"completion\":0.4}}\n",
                "{\"session_id\":\" s-2 \",\"turn_id\":\"5\",\"ts\":1784361678893,\"usage\":{\"prompt\":\" 10.5 \",\"cached\":\"1.5\",\"completion\":\"0.25\"}}\n"
            ),
        )
        .unwrap();

        let events = read_file(&path, 0, 1_700_000_000_000).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["inputTokens"], 8.5);
        assert_eq!(events[0]["cacheReadTokens"], 1.6);
        let batch = super::super::prepare_gateway_batch(&events, 0);
        assert_eq!(batch[0]["inputTokens"], 9);
        assert_eq!(batch[0]["cacheReadTokens"], 2);
        assert_eq!(events[1]["sessionId"], " s-2 ");
        assert!(
            events[1]["dedupeKey"].is_null(),
            "the legacy parser accepts numeric turn IDs only"
        );
        assert_eq!(events[1]["inputTokens"], 9.0);
    }

    #[test]
    fn discovery_uses_only_the_selected_sessions_root() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("atomcode-discovery");
        let home = directory.join("home");
        let override_root = directory.join("override");
        let selected = override_root.join("sessions/project");
        let default = home.join(".atomcode/sessions/project");
        std::fs::create_dir_all(&selected).unwrap();
        std::fs::create_dir_all(&default).unwrap();
        std::fs::write(selected.join("selected.jsonl"), b"{}\n").unwrap();
        std::fs::write(selected.join("ignored.json"), b"{}").unwrap();
        std::fs::write(default.join("default.jsonl"), b"{}\n").unwrap();

        assert_eq!(
            sessions_root(Some(override_root.clone()), Some(home.clone())),
            Some(override_root.join("sessions"))
        );
        let files = discover_in(&override_root.join("sessions"));
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, selected.join("selected.jsonl"));
        assert_eq!(files[0].kind, FileKind::Jsonl);
        assert_eq!(
            sessions_root(None, Some(home.clone())),
            Some(home.join(".atomcode/sessions"))
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn cursor_beyond_truncated_file_is_rejected() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("atomcode-truncated");
        let path = directory.join("session.jsonl");
        std::fs::write(&path, b"{}\n").unwrap();
        assert!(read_from(&path, 4, 1_700_000_000_000).is_err());
    }
}

fn counts_from(usage: &Value) -> Counts {
    let prompt = count(usage.get("prompt"));
    let cache_read = count(usage.get("cached"));
    Counts {
        input: (prompt - cache_read).max(0.0),
        cache_read,
        output: count(usage.get("completion")),
    }
}

fn count(value: Option<&Value>) -> f64 {
    value
        .and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str().and_then(|text| text.trim().parse().ok()))
        })
        .filter(|number| number.is_finite() && *number > 0.0)
        .unwrap_or(0.0)
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn timestamp(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    if let Some(text) = value.as_str() {
        let text = text.trim();
        if let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(text) {
            return Some(parsed.timestamp_millis());
        }
        if let Ok(parsed) = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f") {
            return chrono::Local
                .from_local_datetime(&parsed)
                .single()
                .map(|parsed| parsed.timestamp_millis());
        }
        let raw = text.parse::<i64>().ok()?;
        return Some(if raw < 10_000_000_000 {
            raw.saturating_mul(1000)
        } else {
            raw
        });
    }
    let raw = value.as_f64()?.floor();
    if !raw.is_finite() || raw <= 0.0 {
        return None;
    }
    let raw = raw as i64;
    let milliseconds = if raw < 10_000_000_000 {
        raw.saturating_mul(1000)
    } else {
        raw
    };
    chrono::DateTime::<Utc>::from_timestamp_millis(milliseconds).map(|_| milliseconds)
}

#[cfg(test)]
mod timestamp_tests {
    use super::*;

    #[test]
    fn timestamp_matches_legacy_string_and_numeric_rules() {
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
            timestamp(Some(&json!("2026-09-04T04:43:44.442"))),
            Some(expected_local)
        );
        assert_eq!(
            timestamp(Some(&json!(1_788_497_024_000.9))),
            Some(1_788_497_024_000)
        );
        assert_eq!(timestamp(Some(&json!(-1_i64))), None);
        assert_eq!(timestamp(Some(&json!("-1"))), Some(-1000));
    }
}
