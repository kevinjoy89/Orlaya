use std::io::Read;
use std::path::Path;

use serde_json::{json, Value};

pub(super) fn read_file(path: &Path, _size: u64, _fallback_ms: i64) -> Result<Vec<Value>, String> {
    let compressed =
        std::fs::read(path).map_err(|_| "could not read local usage stream".to_owned())?;
    let mut decoder = zstd::stream::read::Decoder::new(compressed.as_slice())
        .map_err(|_| "could not decode local usage stream".to_owned())?;
    let mut decoded = Vec::new();
    decoder
        .read_to_end(&mut decoded)
        .map_err(|_| "could not decode local usage stream".to_owned())?;

    let replay_through = inherited_replay_end(path, &decoded);
    let mut session = None;
    let mut project = None;
    let mut model = None;
    let mut events = Vec::new();
    for (index, raw) in decoded.split(|byte| *byte == b'\n').enumerate() {
        if raw.is_empty() {
            continue;
        }
        let replayed = replay_through.is_some_and(|end| index <= end);
        if replayed && !carries_parser_state(raw) {
            continue;
        }
        let Ok(record) = serde_json::from_slice::<Value>(raw) else {
            continue;
        };
        let parsed = match record.get("type").and_then(Value::as_str) {
            Some("session") => {
                session = record.get("id").and_then(Value::as_str).map(str::to_owned);
                project = record.get("cwd").and_then(Value::as_str).and_then(basename);
                None
            }
            Some("request/header") => {
                model = record
                    .pointer("/data/header/config/model")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                None
            }
            Some("assistant/chunk") => {
                let Some(chunk) = record.pointer("/data/chunk") else {
                    continue;
                };
                if chunk.get("type").and_then(Value::as_str) != Some("usage") {
                    continue;
                }
                let Some(usage) = chunk.get("usage") else {
                    continue;
                };
                build_event(
                    &record,
                    session.as_deref(),
                    project.as_deref(),
                    model.as_deref(),
                    usage,
                    path,
                )
            }
            Some("assistant/message") => {
                if let Some(usage) = record.pointer("/data/usage") {
                    build_event(
                        &record,
                        session.as_deref(),
                        project.as_deref(),
                        model.as_deref(),
                        usage,
                        path,
                    )
                } else {
                    None
                }
            }
            _ => None,
        };
        if !replayed {
            if let Some(event) = parsed {
                events.push(event);
            }
        }
    }
    Ok(events)
}

fn build_event(
    record: &Value,
    session: Option<&str>,
    project: Option<&str>,
    model: Option<&str>,
    usage: &Value,
    path: &Path,
) -> Option<Value> {
    let session = session?;
    let input = amount(usage, "inputTokens");
    let output = amount(usage, "outputTokens");
    let cache_read = amount(usage, "cacheReadTokens");
    let cache_creation = amount(usage, "cacheWriteTokens");
    if input + output + cache_read + cache_creation == 0.0 {
        return None;
    }
    let timestamp_ms = record.get("time").and_then(Value::as_i64).unwrap_or(0);
    let Some(timestamp) = iso_timestamp(timestamp_ms) else {
        return None;
    };
    let seq = record.get("seq").and_then(Value::as_u64).unwrap_or(0);
    let dedupe_key = format!("{session}#{seq}");
    let reasoning = amount(usage, "reasoningTokens").min(output);
    Some(json!({
        "dedupeKey": dedupe_key,
        "tool": "dsh",
        "timestamp": timestamp,
        "model": model,
        "inputTokens": input,
        "outputTokens": output,
        "cacheCreationTokens": cache_creation,
        "cacheReadTokens": cache_read,
        "thinkingTokens": reasoning,
        "sessionId": session,
        "projectPath": project,
        "source": format!("{}#{seq}", path.to_string_lossy()),
    }))
}

fn amount(value: &Value, key: &str) -> f64 {
    value
        .get(key)
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
        .max(0.0)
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

fn carries_parser_state(line: &[u8]) -> bool {
    let Ok(record) = serde_json::from_slice::<Value>(line) else {
        return false;
    };
    matches!(
        record.get("type").and_then(Value::as_str),
        Some("session" | "request/header")
    )
}

fn inherited_replay_end(stream_path: &Path, decoded: &[u8]) -> Option<usize> {
    let lines: Vec<&[u8]> = decoded.split(|byte| *byte == b'\n').collect();
    let header = lines.iter().find(|line| !line.is_empty())?;
    let header: Value = serde_json::from_slice(header).ok()?;
    if header.get("type").and_then(Value::as_str) != Some("session")
        || header.get("isSeeded").and_then(Value::as_bool) != Some(true)
    {
        return None;
    }
    let parent = header
        .get("parentSession")
        .and_then(Value::as_str)
        .filter(|id| {
            !id.is_empty()
                && id
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
        })?;
    let mut end = None;
    for (index, line) in lines.iter().enumerate() {
        let Ok(record) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        if record.get("type").and_then(Value::as_str) == Some("session/end-seed")
            && record.pointer("/data/inherited").and_then(Value::as_bool) == Some(true)
        {
            end = Some(index);
        }
    }
    let end = end?;
    parent_stream_exists(stream_path, parent).then_some(end)
}

fn parent_stream_exists(stream_path: &Path, parent: &str) -> bool {
    let Some(workspace) = stream_path.parent().and_then(Path::parent) else {
        return false;
    };
    if session_stream_in(workspace, parent) {
        return true;
    }
    for root in super::source_registry::dsh_sessions_roots() {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let directory = entry.path();
            if !directory.is_dir() || directory == workspace {
                continue;
            }
            if session_stream_in(&directory, parent) {
                return true;
            }
        }
    }
    false
}

fn session_stream_in(workspace: &Path, parent: &str) -> bool {
    [format!("session-{parent}"), parent.to_owned()]
        .into_iter()
        .map(|directory| workspace.join(directory))
        .any(|directory| {
            [
                "session.v4.jsonl.zstd",
                "session.v3.jsonl.zstd",
                "session.jsonl.zstd",
            ]
            .into_iter()
            .any(|name| directory.join(name).is_file())
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn write_stream(path: &Path, lines: &[Value]) {
        let text = lines
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        let compressed = zstd::stream::encode_all(Cursor::new(text), 0).unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, compressed).unwrap();
    }

    fn usage_message(seq: u64, time: i64, model: &str, input: f64) -> Value {
        json!({
            "type": "assistant/message",
            "seq": seq,
            "time": time,
            "data": {"usage": {
                "inputTokens": input,
                "outputTokens": 5,
                "cacheReadTokens": 2,
                "cacheWriteTokens": 1,
                "reasoningTokens": 3
            }},
            "model": model
        })
    }

    #[test]
    fn keeps_only_child_calls_when_a_seeded_parent_is_present() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("dsh-seeded");
        let workspace = directory.path().join("sessions/workspace");
        let child = workspace.join("session-child/session.v4.jsonl.zstd");
        let parent = workspace.join("session-parent/session.v4.jsonl.zstd");
        let time = 1_700_000_000_000_i64;
        write_stream(&parent, &[json!({"type":"session","id":"parent"})]);
        write_stream(
            &child,
            &[
                json!({"type":"session","id":"child","cwd":"/work/project","isSeeded":true,"parentSession":"parent"}),
                json!({"type":"request/header","data":{"header":{"config":{"model":"model-a"}}}}),
                usage_message(1, time, "model-a", 10.0),
                json!({"type":"session/end-seed","data":{"inherited":true}}),
                json!({"type":"request/header","data":{"header":{"config":{"model":"model-b"}}}}),
                usage_message(2, time + 1, "model-b", 12.5),
            ],
        );

        let events = read_file(&child, 0, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "child#2");
        assert_eq!(events[0]["model"], "model-b");
        assert_eq!(events[0]["inputTokens"], 12.5);
        assert_eq!(events[0]["projectPath"], "project");
        assert_eq!(events[0]["thinkingTokens"], 3.0);
    }

    #[test]
    fn preserves_replay_when_the_parent_stream_is_unavailable() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("dsh-seeded-orphan");
        let child = directory
            .path()
            .join("sessions/workspace/session-child/session.v3.jsonl.zstd");
        let time = 1_700_000_000_000_i64;
        write_stream(
            &child,
            &[
                json!({"type":"session","id":"child","isSeeded":true,"parentSession":"missing"}),
                usage_message(1, time, "model-a", 10.0),
                json!({"type":"session/end-seed","data":{"inherited":true}}),
            ],
        );
        let events = read_file(&child, 0, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "child#1");
    }

    #[test]
    fn missing_and_negative_timestamps_keep_the_legacy_epoch_behavior() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("dsh-timestamps");
        let path = directory
            .path()
            .join("sessions/workspace/session-one/session.v4.jsonl.zstd");
        write_stream(
            &path,
            &[
                json!({"type":"session","id":"one"}),
                json!({
                    "type":"assistant/message",
                    "seq":1,
                    "data":{"usage":{"inputTokens":1}}
                }),
                json!({
                    "type":"assistant/message",
                    "seq":2,
                    "time":-1,
                    "data":{"usage":{"inputTokens":1}}
                }),
            ],
        );

        let events = read_file(&path, 0, 1_700_000_000_000).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["timestamp"], "1970-01-01T00:00:00.000Z");
        assert_eq!(events[1]["timestamp"], "1969-12-31T23:59:59.999Z");
    }
}
