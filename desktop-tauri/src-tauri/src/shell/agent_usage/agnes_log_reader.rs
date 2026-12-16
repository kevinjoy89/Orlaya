use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use serde::Deserialize;
use serde_json::{json, Value};

const READ_BUFFER: usize = 64 * 1024;

#[derive(Default)]
struct Head {
    session: Option<String>,
    request_id: Option<String>,
    timestamp_ms: Option<i64>,
    model: Option<String>,
}

#[derive(Deserialize)]
struct Record {
    #[serde(default)]
    meta: Option<Meta>,
    #[serde(default)]
    model_config: Option<ModelConfig>,
    #[serde(default)]
    usage: Option<Usage>,
}

#[derive(Deserialize)]
struct Meta {
    #[serde(default)]
    session_id: String,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    timestamp_ms: Option<i64>,
}

#[derive(Deserialize)]
struct ModelConfig {
    #[serde(default)]
    model_name: Option<String>,
}

#[derive(Default, Deserialize)]
struct Usage {
    #[serde(default)]
    input_tokens: Option<i64>,
    #[serde(default)]
    output_tokens: Option<i64>,
    #[serde(default)]
    cache_read_input_tokens: Option<i64>,
    #[serde(default)]
    cache_write_input_tokens: Option<i64>,
}

pub(super) fn read(path: &Path, start: u64) -> Result<(Vec<Value>, u64), String> {
    let mut file =
        std::fs::File::open(path).map_err(|_| "could not read local Agnes log".to_owned())?;
    let length = file
        .metadata()
        .map_err(|_| "could not inspect local Agnes log".to_owned())?
        .len();
    if start > length {
        return Err("Agnes log shrank past its cursor".to_owned());
    }
    file.seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut reader = BufReader::with_capacity(READ_BUFFER, file.take(length - start));
    let mut next = start;
    let mut head = head_from_path(path);
    let mut events = Vec::new();
    let mut line = Vec::with_capacity(16 * 1024);

    loop {
        line.clear();
        let bytes = reader
            .read_until(b'\n', &mut line)
            .map_err(|_| "could not read local Agnes log".to_owned())?;
        if bytes == 0 || line.last() != Some(&b'\n') {
            break;
        }
        next += bytes as u64;
        line.pop();
        let text = String::from_utf8_lossy(&line);
        if let Some(event) = fold_line(&text, &mut head, path) {
            events.push(event);
        }
    }
    Ok((events, next))
}

fn head_from_path(path: &Path) -> Head {
    let Some(name) = path
        .file_name()
        .and_then(|value| value.to_str())
        .and_then(|value| value.strip_suffix(".jsonl"))
    else {
        return Head::default();
    };
    let mut fields = name.splitn(3, '-');
    let (Some(timestamp), Some(prefix), Some(purpose)) =
        (fields.next(), fields.next(), fields.next())
    else {
        return Head::default();
    };
    let (Some(session), Ok(timestamp_ms)) = (
        path.parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str()),
        timestamp.parse::<i64>(),
    ) else {
        return Head::default();
    };
    Head {
        session: Some(session.to_owned()),
        request_id: Some(format!("{prefix}-{purpose}")),
        timestamp_ms: Some(timestamp_ms),
        model: None,
    }
}

fn fold_line(line: &str, head: &mut Head, path: &Path) -> Option<Value> {
    if !line.contains("input_tokens")
        && !line.contains("\"meta\"")
        && !line.contains("model_config")
    {
        return None;
    }
    let record = serde_json::from_str::<Record>(line).ok()?;
    if let Some(meta) = record.meta {
        if !meta.session_id.is_empty() {
            head.session = Some(meta.session_id);
        }
        head.request_id = meta.request_id.or_else(|| head.request_id.take());
        head.timestamp_ms = meta.timestamp_ms.or(head.timestamp_ms);
        return None;
    }
    if let Some(config) = record.model_config {
        if config.model_name.is_some() {
            head.model = config.model_name;
        }
        return None;
    }
    let usage = record.usage?;
    event_from_usage(&usage, head, path)
}

fn event_from_usage(usage: &Usage, head: &Head, path: &Path) -> Option<Value> {
    let prompt = nonnegative(usage.input_tokens);
    let output = nonnegative(usage.output_tokens);
    let cache_read = nonnegative(usage.cache_read_input_tokens);
    let cache_creation = nonnegative(usage.cache_write_input_tokens);
    let cached = cache_read.saturating_add(cache_creation);
    let input = if prompt < cached {
        prompt
    } else {
        prompt - cached
    };
    if input.saturating_add(output).saturating_add(cached) == 0 {
        return None;
    }
    let timestamp_ms = head.timestamp_ms.filter(|value| *value > 0)?;
    let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(timestamp_ms)?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let session = head.session.as_deref().unwrap_or("agnes-unknown");
    let dedupe_key = head
        .request_id
        .as_ref()
        .map(|request| format!("{session}#{request}"));
    Some(json!({
        "dedupeKey": dedupe_key,
        "tool": "agnes",
        "timestamp": timestamp,
        "model": head.model,
        "inputTokens": input,
        "outputTokens": output,
        "cacheCreationTokens": cache_creation,
        "cacheReadTokens": cache_read,
        "thinkingTokens": 0,
        "sessionId": session,
        "projectPath": null,
        "source": path.to_string_lossy(),
    }))
}

fn nonnegative(value: Option<i64>) -> u64 {
    value.unwrap_or(0).max(0) as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn uses_log_identity_and_nets_inclusive_cache_counts() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("agnes-log-reader");
        let path = directory
            .path()
            .join("session-1/1700000000123-a1b2c3d4-main.jsonl");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut file = std::fs::File::create(&path).unwrap();
        writeln!(file, "{{\"meta\":{{\"session_id\":\"session-1\",\"request_id\":\"full-request-id\",\"timestamp_ms\":1700000000456}}}}").unwrap();
        writeln!(
            file,
            "{{\"model_config\":{{\"model_name\":\"agnes-model\"}}}}"
        )
        .unwrap();
        writeln!(
            file,
            "{{\"data\":{{\"usage\":{{\"input_tokens\":900}}}},\"usage\":null}}"
        )
        .unwrap();
        writeln!(file, "{{\"usage\":{{\"input_tokens\":100,\"output_tokens\":20,\"total_tokens\":120,\"cache_read_input_tokens\":40,\"cache_write_input_tokens\":5}}}}").unwrap();

        let (events, _) = read(&path, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "session-1#full-request-id");
        assert_eq!(events[0]["timestamp"], "2023-11-14T22:13:20.456Z");
        assert_eq!(events[0]["model"], "agnes-model");
        assert_eq!(events[0]["inputTokens"], 55);
        assert_eq!(events[0]["cacheReadTokens"], 40);
        assert_eq!(events[0]["cacheCreationTokens"], 5);
        assert_eq!(events[0]["outputTokens"], 20);
    }

    #[test]
    fn filename_supplies_identity_until_metadata_overrides_it() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("agnes-log-name");
        let path = directory
            .path()
            .join("session-2/1700000000789-deadbeef-tool_pair_summary.jsonl");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            b"{\"usage\":{\"input_tokens\":3,\"output_tokens\":1}}\n",
        )
        .unwrap();
        let initial_length = std::fs::metadata(&path).unwrap().len();
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        write!(file, "{{\"usage\":").unwrap();
        let (mut events, offset) = read(&path, 0).unwrap();
        assert_eq!(offset, initial_length);
        let event = events.remove(0);
        writeln!(file, "{{\"input_tokens\":7}}}}").unwrap();
        let (events, next) = read(&path, offset).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["inputTokens"], 7);
        assert_eq!(next, file.metadata().unwrap().len());
        assert_eq!(event["dedupeKey"], "session-2#deadbeef-tool_pair_summary");
        assert_eq!(event["timestamp"], "2023-11-14T22:13:20.789Z");
    }
}
