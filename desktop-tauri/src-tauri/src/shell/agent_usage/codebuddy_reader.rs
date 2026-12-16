use std::{
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};

use super::source_registry::{FileKind, SourceFile};

pub(super) fn discover() -> Vec<SourceFile> {
    let roots = match std::env::var_os("CODEBUDDY_DATA_DIR").filter(|value| !value.is_empty()) {
        Some(root) => {
            let root = PathBuf::from(root);
            if root.is_dir() {
                vec![root]
            } else {
                Vec::new()
            }
        }
        None => dirs::data_local_dir()
            .map(|root| vec![root.join("CodeBuddyExtension/Data")])
            .unwrap_or_default(),
    };
    discover_from_roots(&roots)
}

fn discover_from_roots(roots: &[PathBuf]) -> Vec<SourceFile> {
    let mut histories = Vec::new();
    for root in roots {
        let Ok(users) = std::fs::read_dir(root) else {
            continue;
        };
        for user in users.flatten() {
            let ide = user.path().join("CodeBuddyIDE");
            let Ok(installs) = std::fs::read_dir(ide) else {
                continue;
            };
            for install in installs.flatten() {
                let history = install.path().join("history");
                if history.is_dir() && !histories.contains(&history) {
                    histories.push(history);
                }
            }
        }
    }

    let mut files = Vec::new();
    for history in histories {
        let Ok(workspaces) = std::fs::read_dir(history) else {
            continue;
        };
        for workspace in workspaces.flatten() {
            let Ok(conversations) = std::fs::read_dir(workspace.path()) else {
                continue;
            };
            for conversation in conversations.flatten() {
                let messages = conversation.path().join("messages");
                let Ok(entries) = std::fs::read_dir(messages) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    let Ok(kind) = entry.file_type() else {
                        continue;
                    };
                    if !kind.is_file()
                        || path.extension().and_then(|value| value.to_str()) != Some("json")
                    {
                        continue;
                    }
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
                        kind: FileKind::Tree,
                        size: metadata.len(),
                        mtime_ms,
                    });
                }
            }
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

pub(super) fn read_file(path: &Path, _size: u64, _fallback_ms: i64) -> Result<Vec<Value>, String> {
    let raw = std::fs::read(path).map_err(|error| error.to_string())?;
    let message: Value = serde_json::from_slice(&raw).map_err(|error| error.to_string())?;
    let Some(event) = event_from_message(path, &message) else {
        return Ok(Vec::new());
    };
    Ok(vec![event])
}

fn event_from_message(path: &Path, message: &Value) -> Option<Value> {
    if message.get("role").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    let message_id = message
        .get("id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())?;
    let details = match message.get("extra")? {
        Value::String(raw) => serde_json::from_str::<Value>(raw).ok()?,
        Value::Object(_) => message.get("extra")?.clone(),
        _ => return None,
    };
    let snapshot = details.get("statsSnapshot")?;
    let total_input = count(snapshot.get("inputTokens"));
    let cache_read = count(snapshot.get("cachedInputTokens")).min(total_input);
    let cache_creation = count(snapshot.get("cacheWriteTokens")).min(total_input - cache_read);
    let cache_miss = count(snapshot.get("cacheMissTokens")).min(total_input);
    let input = if cache_miss > 0.0 {
        cache_miss
    } else {
        total_input - cache_read - cache_creation
    };
    let output = count(snapshot.get("outputTokens"));
    let thinking = count(snapshot.get("thinkingTokens"));
    if input == 0.0 && cache_read == 0.0 && cache_creation == 0.0 && output == 0.0 {
        return None;
    }

    let timestamp_ms = message
        .get("createdAt")
        .and_then(Value::as_str)
        .and_then(|text| chrono::DateTime::parse_from_rfc3339(text).ok())
        .map(|date| date.timestamp_millis())
        .filter(|value| *value > 0)?;
    let timestamp = chrono::DateTime::<Utc>::from_timestamp_millis(timestamp_ms)?
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    let session = path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| message_id.to_owned());
    let model = details
        .get("modelId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty());

    Some(json!({
        "dedupeKey": format!("codebuddy#{message_id}"),
        "tool": "codebuddy",
        "timestamp": timestamp,
        "model": model,
        "inputTokens": input,
        "outputTokens": output,
        "cacheCreationTokens": cache_creation,
        "cacheReadTokens": cache_read,
        "thinkingTokens": thinking,
        "sessionId": session,
        "projectPath": null,
        "source": path.to_string_lossy(),
    }))
}

fn count(value: Option<&Value>) -> f64 {
    value
        .and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))
        })
        .filter(|number| number.is_finite())
        .unwrap_or(0.0)
        .max(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_usage_from_the_encoded_extra_field() {
        let message = json!({
            "role": "assistant",
            "id": "turn-1",
            "createdAt": "2026-10-01T12:30:00Z",
            "extra": json!({
                "modelId": "auto",
                "statsSnapshot": {"inputTokens": "12", "cachedInputTokens": 2, "outputTokens": " 5", "credit": 1}
            }).to_string()
        });
        let path = Path::new("/history/work/session/messages/1.json");
        let event = event_from_message(path, &message).unwrap();
        assert_eq!(event["inputTokens"], 10.0);
        assert_eq!(event["outputTokens"], 0.0);
        assert_eq!(event["model"], "auto");

        let mut credit_only = message;
        credit_only["extra"] = json!({"statsSnapshot": {"credit": 1}}).to_string().into();
        assert!(event_from_message(path, &credit_only).is_none());
    }

    #[test]
    fn preserves_product_timestamp_model_and_fractional_stage_rules() {
        let message = json!({
            "role":"assistant",
            "id":" msg-1 ",
            "createdAt":"2026-10-01T12:30:00Z",
            "extra":{
                "modelName":"must-not-be-used",
                "statsSnapshot":{
                    "inputTokens":10.4,
                    "cachedInputTokens":2.6,
                    "cacheWriteTokens":"3.2",
                    "cacheMissTokens":5.2,
                    "outputTokens":"1.5",
                    "thinkingTokens":0.5
                }
            }
        });
        let event =
            event_from_message(Path::new("/history/work/session/messages/1.json"), &message)
                .expect("a timestamped assistant call");
        assert_eq!(event["dedupeKey"], "codebuddy# msg-1 ");
        assert_eq!(event["model"], Value::Null);
        assert_eq!(event["cacheReadTokens"], json!(2.6));
        assert_eq!(event["cacheCreationTokens"], json!(3.2));
        assert_eq!(event["outputTokens"], json!(1.5));
        assert!((event["inputTokens"].as_f64().unwrap() - 5.2).abs() < 1e-9);

        let mut missing_time = message;
        missing_time.as_object_mut().unwrap().remove("createdAt");
        assert!(event_from_message(
            Path::new("/history/work/session/messages/1.json"),
            &missing_time
        )
        .is_none());
    }

    #[test]
    fn discovery_only_returns_message_files_in_product_history_roots() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("codebuddy-reader");
        let messages = directory
            .path()
            .join("user/CodeBuddyIDE/install/history/workspace/conversation/messages");
        std::fs::create_dir_all(&messages).unwrap();
        let expected = messages.join("message.json");
        std::fs::write(&expected, b"{}").unwrap();
        std::fs::write(messages.join("ignored.jsonl"), b"{}").unwrap();
        std::fs::write(
            directory
                .path()
                .join("user/CodeBuddyIDE/install/history/other.db"),
            b"not a transcript",
        )
        .unwrap();

        let files = discover_from_roots(&[directory.path().to_path_buf()]);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, expected);
        assert_eq!(files[0].kind, FileKind::Tree);
    }

    #[test]
    fn preserves_the_legacy_global_message_identity() {
        let message = json!({
            "role":"assistant",
            "id":"message-1",
            "createdAt":"2026-01-02T03:04:05Z",
            "extra":{"modelId":"model-1","statsSnapshot":{"inputTokens":100,"cachedInputTokens":25,"outputTokens":20}}
        });
        let event = event_from_message(
            Path::new("/history/ws/session/messages/message.json"),
            &message,
        )
        .unwrap();
        assert_eq!(event["dedupeKey"], "codebuddy#message-1");
        assert_eq!(event["inputTokens"], json!(75.0));
        assert_eq!(event["sessionId"], "session");
    }

    #[test]
    fn reads_message_files_larger_than_the_old_arbitrary_limit() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("codebuddy-large");
        let path = directory.path().join("message.json");
        let message = json!({
            "role":"assistant",
            "id":"message-large",
            "createdAt":"2026-01-02T03:04:05Z",
            "extra":{"statsSnapshot":{"inputTokens":100,"outputTokens":20}},
            "padding":"x".repeat(32 * 1024 * 1024 + 1)
        });
        std::fs::write(&path, serde_json::to_vec(&message).unwrap()).unwrap();

        let events = read_file(&path, 0, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "codebuddy#message-large");
    }
}
