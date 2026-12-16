use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::source_registry::{FileKind, SourceFile};

const READ_BUFFER: usize = 64 * 1024;
const MAX_JSON_DEPTH: usize = 24;

#[derive(Clone, Default)]
struct Context {
    timestamp_ms: Option<i64>,
    session: Option<String>,
    project: Option<String>,
    model: Option<String>,
    identity: Option<String>,
}

#[derive(Default)]
struct Counts {
    input: u64,
    output: u64,
    cache_read: u64,
    cache_creation: u64,
    thinking: u64,
    found: bool,
}

pub(super) fn read(tool: &str, file: &SourceFile) -> Result<Vec<Value>, String> {
    if tool == "codex" {
        return Err("Codex usage requires the dedicated session reader".into());
    }
    match file.kind {
        FileKind::Jsonl | FileKind::Tree => read_lines(tool, file),
        FileKind::Json => read_json_file(tool, file),
        FileKind::Sqlite => read_database(tool, file),
    }
}

fn read_lines(tool: &str, file: &SourceFile) -> Result<Vec<Value>, String> {
    read_lines_from(tool, file, 0).map(|(events, _)| events)
}

pub(super) fn read_lines_from(
    tool: &str,
    file: &SourceFile,
    start: u64,
) -> Result<(Vec<Value>, u64), String> {
    let mut source =
        std::fs::File::open(&file.path).map_err(|_| "could not read local usage log".to_owned())?;
    let length = source
        .metadata()
        .map_err(|_| "could not inspect local usage log".to_owned())?
        .len();
    if start > length {
        return Err("usage log was truncated past its cursor".to_owned());
    }
    source
        .seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut reader = BufReader::with_capacity(READ_BUFFER, source.take(length - start));
    let mut offset = start;
    let mut line = Vec::with_capacity(16 * 1024);
    let mut events = Vec::new();
    let mut ordinal = 0_u64;
    loop {
        line.clear();
        let bytes = reader
            .read_until(b'\n', &mut line)
            .map_err(|_| "could not read local usage log".to_owned())?;
        if bytes == 0 || line.last() != Some(&b'\n') {
            break;
        }
        offset += bytes as u64;
        line.pop();
        let current = ordinal;
        ordinal = ordinal.saturating_add(1);
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        events.extend(events_from_value(
            tool,
            &file.path,
            current,
            file.mtime_ms,
            &value,
        ));
    }
    Ok((events, offset))
}

fn read_json_file(tool: &str, file: &SourceFile) -> Result<Vec<Value>, String> {
    let bytes =
        std::fs::read(&file.path).map_err(|_| "could not read local usage record".to_owned())?;
    let value = serde_json::from_slice::<Value>(&bytes)
        .map_err(|_| "local usage record is not valid JSON".to_owned())?;
    Ok(events_from_value(
        tool,
        &file.path,
        0,
        file.mtime_ms,
        &value,
    ))
}

fn read_database(tool: &str, file: &SourceFile) -> Result<Vec<Value>, String> {
    let db = Connection::open_with_flags(
        &file.path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| "could not open local usage database read-only".to_owned())?;
    let mut table_query = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .map_err(|_| "could not inspect local usage database".to_owned())?;
    let rows = table_query
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|_| "could not list local usage tables".to_owned())?;
    let mut tables = Vec::new();
    for row in rows {
        tables.push(row.map_err(|_| "could not read local usage table list".to_owned())?);
    }
    drop(table_query);

    let mut events = Vec::new();
    for table in tables {
        let quoted = table.replace('"', "\"\"");
        let sql = format!("SELECT * FROM \"{quoted}\"");
        let mut statement = db
            .prepare(&sql)
            .map_err(|_| "could not read local usage table".to_owned())?;
        let columns = statement
            .column_names()
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let mut rows = statement
            .query([])
            .map_err(|_| "could not scan local usage table".to_owned())?;
        let mut row_index = 0u64;
        loop {
            let row = match rows.next() {
                Ok(Some(row)) => row,
                Ok(None) => break,
                Err(_) => return Err("could not read local usage row".to_owned()),
            };
            let mut object = Map::new();
            for (index, column) in columns.iter().enumerate() {
                let Ok(value) = row.get_ref(index) else {
                    continue;
                };
                match sqlite_value(value) {
                    Some(Value::String(text)) => {
                        object.insert(column.clone(), Value::String(text));
                    }
                    Some(value) => {
                        object.insert(column.clone(), value);
                    }
                    None => {}
                }
            }
            let row_value = Value::Object(object);
            events.extend(events_from_value(
                tool,
                &file.path,
                row_index,
                file.mtime_ms,
                &row_value,
            ));
            row_index = row_index.saturating_add(1);
        }
    }
    Ok(events)
}

fn sqlite_value(value: ValueRef<'_>) -> Option<Value> {
    match value {
        ValueRef::Null => None,
        ValueRef::Integer(number) => Some(json!(number)),
        ValueRef::Real(number) if number.is_finite() => Some(json!(number)),
        ValueRef::Real(_) => None,
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .ok()
            .map(|text| Value::String(text.to_owned())),
        ValueRef::Blob(bytes) => serde_json::from_slice(bytes).ok(),
    }
}

pub(super) fn events_from_value(
    tool: &str,
    path: &Path,
    record_index: u64,
    fallback_ms: i64,
    value: &Value,
) -> Vec<Value> {
    if matches!(tool, "workbuddy" | "workbuddy_cn") {
        return workbuddy_event(tool, path, value).into_iter().collect();
    }
    let mut output = Vec::new();
    visit(
        tool,
        path,
        record_index,
        fallback_ms,
        "$",
        &Context::default(),
        value,
        0,
        &mut output,
    );
    output
}

fn visit(
    tool: &str,
    path: &Path,
    record_index: u64,
    fallback_ms: i64,
    node_path: &str,
    inherited: &Context,
    value: &Value,
    depth: usize,
    output: &mut Vec<Value>,
) {
    if depth > MAX_JSON_DEPTH {
        return;
    }
    match value {
        Value::Object(object) => {
            let context = merge_context(inherited, value);
            let counts = counts_from(value);
            if counts.found && counts.total() > 0 {
                if let Some(event) = build_event(
                    tool,
                    path,
                    record_index,
                    fallback_ms,
                    node_path,
                    &context,
                    counts,
                ) {
                    output.push(event);
                }
                return;
            }
            for (name, child) in object {
                let child_path = format!("{node_path}/{name}");
                if child.is_object() || child.is_array() {
                    visit(
                        tool,
                        path,
                        record_index,
                        fallback_ms,
                        &child_path,
                        &context,
                        child,
                        depth + 1,
                        output,
                    );
                } else if let Some(text) = child.as_str() {
                    if text.len() <= 4 * 1024 * 1024 {
                        if let Ok(parsed) = serde_json::from_str::<Value>(text) {
                            visit(
                                tool,
                                path,
                                record_index,
                                fallback_ms,
                                &child_path,
                                &context,
                                &parsed,
                                depth + 1,
                                output,
                            );
                        }
                    }
                }
            }
        }
        Value::Array(items) => {
            for (index, child) in items.iter().enumerate() {
                visit(
                    tool,
                    path,
                    record_index,
                    fallback_ms,
                    &format!("{node_path}/{index}"),
                    inherited,
                    child,
                    depth + 1,
                    output,
                );
            }
        }
        _ => {}
    }
}

impl Counts {
    fn total(&self) -> u64 {
        self.input
            .saturating_add(self.output)
            .saturating_add(self.cache_read)
            .saturating_add(self.cache_creation)
    }
}

fn counts_from(value: &Value) -> Counts {
    let mut counts = Counts::default();
    let Some(object) = value.as_object() else {
        return counts;
    };
    counts.input = first_number(
        object,
        &[
            "input_tokens",
            "inputTokens",
            "prompt_tokens",
            "promptTokens",
        ],
    );
    counts.output = first_number(
        object,
        &[
            "output_tokens",
            "outputTokens",
            "completion_tokens",
            "completionTokens",
        ],
    );
    counts.cache_read = first_number(
        object,
        &[
            "cache_read_input_tokens",
            "cacheReadInputTokens",
            "cache_read_tokens",
            "cacheReadTokens",
            "cacheRead",
            "cached_tokens",
            "cachedTokens",
            "cachedContentTokenCount",
        ],
    );
    counts.cache_creation = first_number(
        object,
        &[
            "cache_creation_input_tokens",
            "cacheCreationInputTokens",
            "cache_creation_tokens",
            "cacheCreationTokens",
            "cacheWrite",
            "cacheWriteTokens",
            "cache_write_tokens",
        ],
    );
    counts.thinking = first_number(
        object,
        &[
            "reasoning_tokens",
            "reasoningTokens",
            "thinking_tokens",
            "thinkingTokens",
            "thoughtsTokenCount",
        ],
    );
    if counts.input == 0 && counts.output == 0 {
        counts.input = first_number(object, &["promptTokenCount"]);
        counts.output = first_number(object, &["candidatesTokenCount"]);
    }
    if counts.input == 0
        && counts.output == 0
        && counts.cache_read == 0
        && counts.cache_creation == 0
    {
        let total = first_number(object, &["total_tokens", "totalTokens", "totalTokenCount"]);
        if total > 0 {
            counts.input = total;
        }
    }
    if counts.input == 0 && counts.output == 0 {
        let input = first_number(object, &["input"]);
        let output = first_number(object, &["output"]);
        if output > 0 {
            counts.input = input;
            counts.output = output;
        }
    }
    counts.found = counts.input > 0
        || counts.output > 0
        || counts.cache_read > 0
        || counts.cache_creation > 0
        || counts.thinking > 0;
    counts
}

fn first_number(object: &Map<String, Value>, keys: &[&str]) -> u64 {
    keys.iter()
        .find_map(|key| object.get(*key).and_then(number))
        .unwrap_or(0)
}

fn workbuddy_event(tool: &str, path: &Path, record: &Value) -> Option<Value> {
    fn number(value: &Value) -> Option<f64> {
        value.as_f64().or_else(|| value.as_str()?.parse().ok())
    }
    fn text(value: &Value, key: &str) -> Option<String> {
        value
            .get(key)?
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    }

    let provider = record.get("providerData")?;
    let usage = provider.get("rawUsage")?;
    let id = text(record, "id")?;
    let timestamp_ms = record.get("timestamp")?.as_i64()?.max(0);
    if timestamp_ms == 0 {
        return None;
    }
    let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(timestamp_ms)?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let get = |key| usage.get(key).and_then(number);
    let prompt = get("prompt_tokens").unwrap_or_default().max(0.0);
    let output = get("completion_tokens").unwrap_or_default().max(0.0);
    if prompt == 0.0 && output == 0.0 {
        return None;
    }
    let read = get("prompt_cache_hit_tokens")
        .unwrap_or_default()
        .max(0.0)
        .min(prompt);
    let write = get("prompt_cache_write_tokens")
        .or_else(|| get("cache_creation_input_tokens"))
        .unwrap_or_default()
        .max(0.0)
        .min(prompt - read);
    let thinking = get("completion_thinking_tokens")
        .or_else(|| {
            usage
                .pointer("/completion_tokens_details/reasoning_tokens")
                .and_then(number)
        })
        .unwrap_or_default()
        .max(0.0);
    let project = text(record, "cwd").map(|cwd| {
        cwd.rsplit('/')
            .next()
            .filter(|part| !part.is_empty())
            .unwrap_or(&cwd)
            .to_owned()
    });
    Some(json!({
        "dedupeKey": format!("{tool}#{id}"),
        "tool": tool,
        "timestamp": timestamp,
        "model": text(provider, "model").or_else(|| text(provider, "requestModelId")),
        "inputTokens": (prompt - read - write).max(0.0),
        "outputTokens": output,
        "cacheCreationTokens": write,
        "cacheReadTokens": read,
        "thinkingTokens": thinking,
        "sessionId": workbuddy_session(path).unwrap_or(id),
        "projectPath": project,
    }))
}

fn number(value: &Value) -> Option<u64> {
    let number = value
        .as_u64()
        .or_else(|| {
            value
                .as_f64()
                .filter(|number| number.is_finite() && *number >= 0.0)
                .map(|number| number.round() as u64)
        })
        .or_else(|| value.as_str()?.trim().parse::<u64>().ok())?;
    Some(number)
}

fn merge_context(parent: &Context, value: &Value) -> Context {
    let object = value.as_object();
    let read_string = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| object.and_then(|map| map.get(*key)).and_then(Value::as_str))
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    let timestamp_ms = object
        .and_then(|map| {
            [
                "timestamp",
                "createdAt",
                "created_at",
                "completedAt",
                "completed_at",
                "time",
                "ts",
            ]
            .iter()
            .find_map(|key| map.get(*key).and_then(timestamp))
        })
        .or_else(|| {
            object.and_then(|map| {
                ["last_seen", "created_timestamp", "started_at"]
                    .iter()
                    .find_map(|key| map.get(*key).and_then(timestamp))
            })
        })
        .or(parent.timestamp_ms);
    Context {
        timestamp_ms,
        session: read_string(&[
            "sessionId",
            "session_id",
            "conversationId",
            "conversation_id",
            "threadId",
            "thread_id",
        ])
        .or_else(|| parent.session.clone()),
        project: read_string(&[
            "projectPath",
            "project_path",
            "cwd",
            "workspace",
            "workspacePath",
            "workingDirectory",
            "project",
        ])
        .or_else(|| parent.project.clone()),
        model: read_string(&[
            "model",
            "modelId",
            "requestModelId",
            "model_id",
            "modelName",
            "model_name",
        ])
        .or_else(|| parent.model.clone()),
        identity: read_string(&[
            "messageId",
            "message_id",
            "requestId",
            "request_id",
            "logical_request_id",
            "eventId",
            "event_id",
            "id",
        ])
        .or_else(|| {
            let map = object?;
            let parts = [
                "session_id",
                "model",
                "billing_provider",
                "billing_base_url",
                "billing_mode",
                "task",
                "logical_request_id",
                "attempt_index",
                "trace_id",
            ]
            .iter()
            .filter_map(|key| map.get(*key).map(|value| value.to_string()))
            .collect::<Vec<_>>();
            (!parts.is_empty()).then(|| parts.join("#"))
        })
        .or_else(|| parent.identity.clone()),
    }
}

fn timestamp(value: &Value) -> Option<i64> {
    if let Some(text) = value.as_str() {
        if let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(text) {
            return Some(parsed.timestamp_millis());
        }
        if let Ok(number) = text.parse::<i64>() {
            return timestamp_number(number);
        }
        return None;
    }
    value.as_i64().and_then(timestamp_number).or_else(|| {
        value
            .as_f64()
            .filter(|number| number.is_finite() && *number > 0.0 && *number <= i64::MAX as f64)
            .and_then(|number| timestamp_number(number as i64))
    })
}

fn timestamp_number(raw: i64) -> Option<i64> {
    let milliseconds = if raw.unsigned_abs() < 100_000_000_000 {
        raw.saturating_mul(1000)
    } else {
        raw
    };
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(milliseconds).map(|_| milliseconds)
}

fn build_event(
    tool: &str,
    path: &Path,
    record_index: u64,
    fallback_ms: i64,
    node_path: &str,
    context: &Context,
    counts: Counts,
) -> Option<Value> {
    let timestamp_ms = context.timestamp_ms.unwrap_or(fallback_ms);
    let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(timestamp_ms.max(0))?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let identity = context.identity.as_deref().unwrap_or("");
    let mut digest = Sha256::new();
    digest.update(tool.as_bytes());
    digest.update([0]);
    digest.update(path.to_string_lossy().as_bytes());
    digest.update([0]);
    digest.update(record_index.to_be_bytes());
    digest.update([0]);
    digest.update(identity.as_bytes());
    digest.update([0]);
    digest.update(node_path.as_bytes());
    let dedupe_key = format!("orlaya-local-{}-{}", tool, hex::encode(digest.finalize()));
    let session = context
        .session
        .clone()
        .or_else(|| {
            path.file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| "local-session".into());
    let project = context.project.as_deref().map(|path| {
        if matches!(tool, "hermes" | "agnes" | "zcode") {
            project_label(path)
        } else {
            path.to_owned()
        }
    });
    let model = &context.model;
    Some(json!({
        "dedupeKey": dedupe_key,
        "tool": tool,
        "timestamp": timestamp,
        "model": model,
        "inputTokens": counts.input,
        "outputTokens": counts.output,
        "cacheCreationTokens": counts.cache_creation,
        "cacheReadTokens": counts.cache_read,
        "thinkingTokens": counts.thinking,
        "sessionId": session,
        "projectPath": project,
    }))
}

fn workbuddy_session(path: &Path) -> Option<String> {
    let name = path.file_stem()?.to_string_lossy();
    if name.starts_with("agent-") {
        return path
            .parent()?
            .parent()?
            .file_name()
            .map(|session| session.to_string_lossy().into_owned());
    }
    Some(name.into_owned())
}

fn project_label(path: &str) -> String {
    path.rsplit(|character| character == '/' || character == '\\')
        .find(|part| !part.is_empty())
        .unwrap_or(path)
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    #[test]
    fn reasoning_only_is_not_a_billable_usage_event() {
        let events = events_from_value(
            "generic",
            Path::new("/work/usage.jsonl"),
            0,
            1_700_000_000_000,
            &serde_json::json!({"usage":{"reasoning_tokens":5}}),
        );
        assert!(events.is_empty());
    }

    #[test]
    fn workbuddy_accepts_legacy_decimal_string_counts() {
        let events = events_from_value(
            "workbuddy",
            Path::new("/work/project/session.jsonl"),
            0,
            0,
            &serde_json::json!({
                "id": "call-1",
                "timestamp": 1_700_000_000_000_i64,
                "cwd": "/work/project",
                "providerData": {
                    "model": "model-a",
                    "rawUsage": {
                        "prompt_tokens": "32.1",
                        "completion_tokens": "2.5",
                        "prompt_cache_hit_tokens": "10.6",
                        "prompt_cache_miss_tokens": 99
                    }
                }
            }),
        );

        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["inputTokens"], 21.5);
        let batch = super::super::prepare_gateway_batch(&events, 0);
        assert_eq!(batch[0]["inputTokens"], 22);
        assert_eq!(batch[0]["cacheReadTokens"], 11);
        assert_eq!(batch[0]["outputTokens"], 3);
    }

    #[test]
    fn reads_all_generic_database_rows_after_the_old_cap_boundary() {
        const ROWS: i64 = 50_001;
        let directory = crate::shell::agent_usage::test_support::temp_dir("generic-large-db");
        let path = directory.path().join("usage.sqlite");
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE usage_records (
                    id TEXT, session_id TEXT, model TEXT, timestamp INTEGER,
                    input_tokens INTEGER, output_tokens INTEGER);",
            )
            .unwrap();
        let transaction = connection.unchecked_transaction().unwrap();
        {
            let mut insert = transaction
                .prepare("INSERT INTO usage_records VALUES (?1, 'session', 'model', 1700000000000, 1, 1)")
                .unwrap();
            for index in 0..ROWS {
                insert.execute(params![format!("call-{index}")]).unwrap();
            }
        }
        transaction.commit().unwrap();
        drop(connection);
        let metadata = std::fs::metadata(&path).unwrap();
        let file = SourceFile {
            path,
            kind: FileKind::Sqlite,
            size: metadata.len(),
            mtime_ms: 0,
        };

        let events = read_database("generic", &file).unwrap();
        assert_eq!(events.len(), ROWS as usize);
    }

    #[test]
    fn streams_complete_lines_and_leaves_a_torn_tail_for_the_next_scan() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("generic-log-lines");
        let path = directory.path().join("session.jsonl");
        std::fs::write(
            &path,
            b"{\"id\":\"call-1\",\"timestamp\":1700000000000,\"cwd\":\"/work/project\",\"providerData\":{\"model\":\"model-a\",\"rawUsage\":{\"prompt_tokens\":10,\"completion_tokens\":2}}}\n{\"id\":\"call-2\",\"usage\":",
        )
        .unwrap();
        let file = SourceFile {
            size: std::fs::metadata(&path).unwrap().len(),
            path,
            kind: FileKind::Jsonl,
            mtime_ms: 0,
        };

        let (events, offset) = read_lines_from("workbuddy", &file, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "workbuddy#call-1");
        assert!(offset < file.size);
        use std::io::Write as _;
        let mut log = std::fs::OpenOptions::new()
            .append(true)
            .open(&file.path)
            .unwrap();
        writeln!(log, "{{\"prompt_tokens\":999}}}}").unwrap();
        writeln!(
            log,
            "{}",
            json!({
                "id": "call-3", "timestamp": 1_700_000_001_000_i64,
                "providerData": {"rawUsage": {"prompt_tokens": 20}}
            })
        )
        .unwrap();
        let (events, next_offset) = read_lines_from("workbuddy", &file, offset).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "workbuddy#call-3");
        assert_eq!(next_offset, log.metadata().unwrap().len());
    }
}
