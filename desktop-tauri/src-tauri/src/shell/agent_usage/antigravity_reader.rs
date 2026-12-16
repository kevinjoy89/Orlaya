use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde_json::{json, Value};

use super::source_registry::{self, FileKind, SourceFile};

const DATA_DIR_ENV: &str = "ANTIGRAVITY_DATA_DIR";
const IDE_DATA_DIR_ENV: &str = "ANTIGRAVITY_IDE_DATA_DIR";
const SUMMARIES_DB: &str = "conversation_summaries.db";

const CHAT_MODEL: u32 = 1;
const CHAT_USAGE: u32 = 4;
const CHAT_TIMING: u32 = 9;
const CHAT_RETRIES: u32 = 17;
const CHAT_MODEL_ID: u32 = 19;
const RETRY_USAGE: u32 = 2;
const STEP_USAGE: u32 = 9;
const STEP_GENERATION: u32 = 20;
const CONVERSATION_FOLDER: u32 = 1;
const FOLDER_URI: u32 = 1;
const CONVERSATION_CREATED: u32 = 2;
const USAGE_PREFIX: u32 = 1;
const USAGE_INPUT: u32 = 2;
const USAGE_OUTPUT: u32 = 3;
const USAGE_CACHE_READ: u32 = 5;
const USAGE_OUTPUT_A: u32 = 9;
const USAGE_OUTPUT_B: u32 = 10;
const USAGE_RESPONSE_ID: u32 = 11;
const TIMING_TIMESTAMP: u32 = 4;
const MAX_COUNT: u64 = 1_000_000_000_000;

pub(super) struct ScanOutput {
    pub events: Vec<Value>,
    pub rowid: u64,
}

pub(super) fn discover(tool: &str) -> Vec<SourceFile> {
    let env_name = match tool {
        "antigravity" => DATA_DIR_ENV,
        "antigravity_ide" => IDE_DATA_DIR_ENV,
        _ => return Vec::new(),
    };
    let env = std::env::var_os(env_name).filter(|value| !value.is_empty());
    let roots = roots_for(tool, env.as_deref(), dirs::home_dir().as_deref());
    discover_from_roots(&roots)
}

fn discover_from_roots(roots: &[PathBuf]) -> Vec<SourceFile> {
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    for root in roots {
        let conversations = root.join("conversations");
        let directory = if conversations.is_dir() {
            conversations
        } else {
            root.to_path_buf()
        };
        let Ok(entries) = std::fs::read_dir(directory) else {
            continue;
        };
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.is_file()
                    && path.extension().is_some_and(|extension| extension == "db")
                    && path.file_name().and_then(OsStr::to_str) != Some(SUMMARIES_DB)
            })
            .collect();
        paths.sort();
        for path in paths {
            let identity = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            if !seen.insert(identity) {
                continue;
            }
            if let Some(file) = source_registry::stat_source_file(path, FileKind::Sqlite) {
                files.push(file.with_wal_activity());
            }
        }
    }
    files
}

fn roots_for(tool: &str, env: Option<&OsStr>, home: Option<&Path>) -> Vec<PathBuf> {
    if let Some(list) = env.filter(|value| !value.is_empty()) {
        return list
            .to_string_lossy()
            .split(',')
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
            .collect();
    }
    let Some(home) = home else {
        return Vec::new();
    };
    let names: &[&str] = match tool {
        "antigravity" => &["antigravity-cli", "antigravity", "antigravity-backup"],
        "antigravity_ide" => &["antigravity-ide"],
        _ => return Vec::new(),
    };
    names
        .iter()
        .map(|name| home.join(".gemini").join(name))
        .collect()
}

pub(super) fn read(
    tool: &str,
    file: &SourceFile,
    _after_rowid: u64,
) -> Result<Option<ScanOutput>, String> {
    if file.kind != FileKind::Sqlite {
        return Ok(None);
    }
    let connection = Connection::open_with_flags(
        &file.path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| error.to_string())?;
    if !has_table(&connection, "gen_metadata")? {
        return Ok(None);
    }

    let max_rowid = connection
        .query_row("SELECT MAX(rowid) FROM gen_metadata", [], |row| {
            row.get::<_, Option<i64>>(0)
        })
        .map_err(|error| error.to_string())?
        .unwrap_or(0)
        .max(0) as u64;
    let step_times = read_step_times(&connection);
    let conversation = read_conversation(&connection);
    let session = file
        .path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "local-session".to_owned());
    let mut statement = connection
        .prepare("SELECT idx, data FROM gen_metadata ORDER BY idx")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            let blob = match row.get_ref(1)? {
                ValueRef::Blob(bytes) | ValueRef::Text(bytes) => Some(bytes.to_vec()),
                _ => None,
            };
            Ok((row.get::<_, Option<i64>>(0)?.unwrap_or(0), blob))
        })
        .map_err(|error| error.to_string())?;
    let mut window = UsageWindow::default();
    for row in rows {
        let (index, Some(blob)) = row.map_err(|error| error.to_string())? else {
            continue;
        };
        let Some(chat) = bytes_field(&blob, CHAT_MODEL) else {
            continue;
        };
        let Some(usage) = bytes_field(chat, CHAT_USAGE) else {
            continue;
        };
        let Some(parent) = decode_usage(usage) else {
            continue;
        };
        let model = text_field(chat, CHAT_MODEL_ID);
        let explicit = bytes_field(chat, CHAT_TIMING)
            .and_then(|timing| bytes_field(timing, TIMING_TIMESTAMP))
            .and_then(proto_timestamp_ms)
            .filter(|timestamp| *timestamp > 0);
        let timestamp_for = |usage: &Usage| {
            explicit
                .or_else(|| {
                    usage
                        .response_id
                        .as_ref()
                        .and_then(|id| step_times.by_response.get(id).copied())
                })
                .or_else(|| step_times.by_index.get(&index).copied())
                .or(conversation.created_ms)
                .or_else(|| (file.mtime_ms > 0).then_some(file.mtime_ms))
                .unwrap_or_else(|| Utc::now().timestamp_millis())
        };
        let timestamp = timestamp_for(&parent);
        window.consume(index, parent.clone(), model.as_deref(), timestamp);

        for retry in bytes_fields(chat, CHAT_RETRIES) {
            let Some(retry_usage) = bytes_field(retry, RETRY_USAGE) else {
                continue;
            };
            let Some(decoded) = decode_usage(retry_usage) else {
                continue;
            };
            if decoded.response_id.is_none() || decoded.response_id == parent.response_id {
                continue;
            }
            let timestamp = timestamp_for(&decoded);
            window.consume(index, decoded, model.as_deref(), timestamp);
        }
    }
    Ok(Some(ScanOutput {
        events: window.finish(tool, &session, &file.path, conversation.project.as_deref()),
        rowid: max_rowid,
    }))
}

struct StepTimes {
    by_response: HashMap<String, i64>,
    by_index: HashMap<i64, i64>,
}

#[derive(Default)]
struct ConversationMeta {
    created_ms: Option<i64>,
    project: Option<String>,
}

fn read_conversation(connection: &Connection) -> ConversationMeta {
    if !matches!(has_table(connection, "trajectory_metadata_blob"), Ok(true)) {
        return ConversationMeta::default();
    }
    let Ok(blob) = connection.query_row(
        "SELECT data FROM trajectory_metadata_blob ORDER BY rowid DESC LIMIT 1",
        [],
        |row| row.get::<_, Vec<u8>>(0),
    ) else {
        return ConversationMeta::default();
    };
    let project = bytes_field(&blob, CONVERSATION_FOLDER)
        .and_then(|folder| text_field(folder, FOLDER_URI))
        .and_then(|uri| file_uri_to_path(&uri));
    let created_ms = bytes_field(&blob, CONVERSATION_CREATED)
        .and_then(proto_timestamp_ms)
        .filter(|timestamp| *timestamp > 0);
    ConversationMeta {
        created_ms,
        project,
    }
}

fn read_step_times(connection: &Connection) -> StepTimes {
    let mut output = StepTimes {
        by_response: HashMap::new(),
        by_index: HashMap::new(),
    };
    let Ok(mut statement) = connection.prepare(
        "SELECT metadata FROM steps WHERE step_type = 15 AND metadata IS NOT NULL ORDER BY rowid",
    ) else {
        return output;
    };
    let Ok(rows) = statement.query_map([], |row| row.get::<_, Option<Vec<u8>>>(0)) else {
        return output;
    };
    for row in rows.flatten() {
        let Some(metadata) = row else { continue };
        let Some(timestamp) = bytes_field(&metadata, 1)
            .and_then(proto_timestamp_ms)
            .filter(|value| *value > 0)
        else {
            continue;
        };
        if let Some(usage) = bytes_field(&metadata, STEP_USAGE) {
            if let Some(response) = text_field(usage, USAGE_RESPONSE_ID) {
                output.by_response.insert(response, timestamp);
            }
        }
        if let Some(generation) = bytes_field(&metadata, STEP_GENERATION) {
            if let Some(index) = varint_field(generation, 3)
                .or_else(|| varint_field(generation, 2)?.checked_sub(1))
                .and_then(|value| i64::try_from(value).ok())
            {
                output.by_index.insert(index, timestamp);
            }
        }
    }
    output
}

#[derive(Clone)]
struct Usage {
    input: u64,
    output_total: u64,
    output_a: u64,
    output_b: u64,
    cache_read: u64,
    response_id: Option<String>,
}

impl Usage {
    fn output(&self) -> u64 {
        if self.output_total > 0 {
            self.output_total
        } else {
            self.output_a.saturating_add(self.output_b)
        }
    }

    fn is_billable(&self) -> bool {
        self.input > 0 || self.output() > 0 || self.cache_read > 0
    }

    fn merge_max(&mut self, other: &Self) {
        self.input = self.input.max(other.input);
        self.output_total = self.output_total.max(other.output_total);
        self.output_a = self.output_a.max(other.output_a);
        self.output_b = self.output_b.max(other.output_b);
        self.cache_read = self.cache_read.max(other.cache_read);
    }
}

#[derive(Default)]
struct UsageWindow {
    buckets: Vec<UsageBucket>,
    indices: HashMap<String, usize>,
}

struct UsageBucket {
    call_id: String,
    usage: Usage,
    model: Option<String>,
    timestamp_ms: i64,
}

impl UsageWindow {
    fn consume(&mut self, index: i64, usage: Usage, model: Option<&str>, timestamp_ms: i64) {
        let call_id = usage
            .response_id
            .clone()
            .unwrap_or_else(|| format!("gen{index}"));
        if let Some(bucket_index) = self.indices.get(&call_id).copied() {
            let bucket = &mut self.buckets[bucket_index];
            bucket.usage.merge_max(&usage);
            if bucket.model.is_none() {
                bucket.model = model.map(str::to_owned);
            }
            return;
        }

        self.indices.insert(call_id.clone(), self.buckets.len());
        self.buckets.push(UsageBucket {
            call_id,
            usage,
            model: model.map(str::to_owned),
            timestamp_ms,
        });
    }

    fn finish(self, tool: &str, session: &str, path: &Path, project: Option<&str>) -> Vec<Value> {
        let mut events = Vec::with_capacity(self.buckets.len());
        for bucket in self.buckets {
            if !bucket.usage.is_billable() {
                continue;
            }
            push_event(
                &mut events,
                tool,
                session,
                path,
                &bucket.call_id,
                &bucket.usage,
                bucket.model.as_deref(),
                bucket.timestamp_ms,
                project,
            );
        }
        events
    }
}

fn decode_usage(bytes: &[u8]) -> Option<Usage> {
    let input = varint_field(bytes, USAGE_INPUT).unwrap_or(0);
    let output_total = varint_field(bytes, USAGE_OUTPUT).unwrap_or(0);
    let output_a = varint_field(bytes, USAGE_OUTPUT_A).unwrap_or(0);
    let output_b = varint_field(bytes, USAGE_OUTPUT_B).unwrap_or(0);
    let cache_read = varint_field(bytes, USAGE_CACHE_READ).unwrap_or(0);
    let _system_prefix = varint_field(bytes, USAGE_PREFIX).unwrap_or(0);
    if [input, output_total, output_a, output_b, cache_read]
        .iter()
        .any(|value| *value >= MAX_COUNT)
    {
        return None;
    }
    let usage = Usage {
        input,
        output_total,
        output_a,
        output_b,
        cache_read,
        response_id: text_field(bytes, USAGE_RESPONSE_ID),
    };
    if !usage.is_billable() {
        return None;
    }
    Some(usage)
}

fn push_event(
    events: &mut Vec<Value>,
    tool: &str,
    session: &str,
    path: &Path,
    call_id: &str,
    usage: &Usage,
    model: Option<&str>,
    timestamp_ms: i64,
    project: Option<&str>,
) {
    let timestamp = chrono::DateTime::<Utc>::from_timestamp_millis(timestamp_ms)
        .unwrap_or_else(|| chrono::DateTime::<Utc>::from_timestamp(0, 0).expect("epoch is valid"))
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    let dedupe_key = format!("{tool}#{session}#{call_id}");
    events.push(json!({
        "dedupeKey": dedupe_key,
        "tool": tool,
        "timestamp": timestamp,
        "model": model,
        "inputTokens": usage.input,
        "outputTokens": usage.output(),
        "cacheCreationTokens": 0,
        "cacheReadTokens": usage.cache_read,
        "thinkingTokens": usage.output_b,
        "sessionId": session,
        "projectPath": project,
        "source": path.to_string_lossy(),
    }));
}

fn file_uri_to_path(uri: &str) -> Option<String> {
    let encoded = uri.strip_prefix("file://")?;
    let bytes = encoded.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut cursor = 0;
    while cursor < bytes.len() {
        if bytes[cursor] == b'%' {
            let high = hex_digit(*bytes.get(cursor + 1)?)?;
            let low = hex_digit(*bytes.get(cursor + 2)?)?;
            decoded.push((high << 4) | low);
            cursor += 3;
        } else {
            decoded.push(bytes[cursor]);
            cursor += 1;
        }
    }
    let decoded = String::from_utf8(decoded).ok()?;
    Some(
        if decoded.as_bytes().first() == Some(&b'/') && decoded.as_bytes().get(2) == Some(&b':') {
            decoded[1..].to_owned()
        } else {
            decoded
        },
    )
}

fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn has_table(connection: &Connection, name: &str) -> Result<bool, String> {
    match connection.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        [name],
        |_| Ok(()),
    ) {
        Ok(()) => Ok(true),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

#[derive(Clone, Copy)]
enum FieldValue<'a> {
    Varint(u64),
    Fixed,
    Bytes(&'a [u8]),
}

fn fields(bytes: &[u8]) -> Option<Vec<(u32, FieldValue<'_>)>> {
    let mut cursor = 0usize;
    let mut output = Vec::new();
    while cursor < bytes.len() {
        let tag = read_varint(bytes, &mut cursor)?;
        let number = u32::try_from(tag >> 3).ok()?;
        let wire = (tag & 7) as u8;
        if number == 0 {
            return None;
        }
        let value = match wire {
            0 => FieldValue::Varint(read_varint(bytes, &mut cursor)?),
            1 => {
                take(bytes, &mut cursor, 8)?;
                FieldValue::Fixed
            }
            2 => {
                let length = usize::try_from(read_varint(bytes, &mut cursor)?).ok()?;
                FieldValue::Bytes(take(bytes, &mut cursor, length)?)
            }
            5 => {
                take(bytes, &mut cursor, 4)?;
                FieldValue::Fixed
            }
            _ => return None,
        };
        output.push((number, value));
    }
    Some(output)
}

fn bytes_field(bytes: &[u8], wanted: u32) -> Option<&[u8]> {
    fields(bytes)?.into_iter().find_map(|(number, value)| {
        if number == wanted {
            if let FieldValue::Bytes(value) = value {
                Some(value)
            } else {
                None
            }
        } else {
            None
        }
    })
}

fn bytes_fields(bytes: &[u8], wanted: u32) -> Vec<&[u8]> {
    fields(bytes)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(number, value)| {
            if number == wanted {
                if let FieldValue::Bytes(value) = value {
                    Some(value)
                } else {
                    None
                }
            } else {
                None
            }
        })
        .collect()
}

fn varint_field(bytes: &[u8], wanted: u32) -> Option<u64> {
    fields(bytes)?.into_iter().find_map(|(number, value)| {
        if number == wanted {
            if let FieldValue::Varint(value) = value {
                Some(value)
            } else {
                None
            }
        } else {
            None
        }
    })
}

fn text_field(bytes: &[u8], wanted: u32) -> Option<String> {
    let value = bytes_field(bytes, wanted)?;
    let text = std::str::from_utf8(value).ok()?.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

fn proto_timestamp_ms(bytes: &[u8]) -> Option<i64> {
    let seconds = i64::try_from(varint_field(bytes, 1)?).ok()?;
    let nanos = i64::try_from(varint_field(bytes, 2).unwrap_or(0)).ok()?;
    if !(0..1_000_000_000).contains(&nanos) {
        return None;
    }
    seconds.checked_mul(1000)?.checked_add(nanos / 1_000_000)
}

fn read_varint(bytes: &[u8], cursor: &mut usize) -> Option<u64> {
    let mut value = 0u64;
    for shift in (0..70).step_by(7) {
        let byte = *bytes.get(*cursor)?;
        *cursor += 1;
        if shift == 63 && byte > 1 {
            return None;
        }
        value |= u64::from(byte & 0x7f).checked_shl(shift)?;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

fn take<'a>(bytes: &'a [u8], cursor: &mut usize, length: usize) -> Option<&'a [u8]> {
    let end = cursor.checked_add(length)?;
    let value = bytes.get(*cursor..end)?;
    *cursor = end;
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_response_identity_and_generation_fallback() {
        let mut events = Vec::new();
        let usage = Usage {
            input: 10,
            output_total: 5,
            output_a: 4,
            output_b: 1,
            cache_read: 2,
            response_id: Some("response-1".into()),
        };
        push_event(
            &mut events,
            "antigravity_ide",
            "session-1",
            Path::new("/local/session.db"),
            "response-1",
            &usage,
            Some("model-1"),
            1_700_000_000_000,
            Some("project"),
        );
        let anonymous = Usage {
            response_id: None,
            ..usage.clone()
        };
        push_event(
            &mut events,
            "antigravity_ide",
            "session-1",
            Path::new("/local/session.db"),
            "gen8",
            &anonymous,
            None,
            1_700_000_000_000,
            None,
        );

        assert_eq!(
            events[0]["dedupeKey"],
            "antigravity_ide#session-1#response-1"
        );
        assert_eq!(events[1]["dedupeKey"], "antigravity_ide#session-1#gen8");
    }

    #[test]
    fn merges_streamed_snapshots_by_response_using_fieldwise_maxima() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("antigravity-merge");
        let path = directory.join("session.db");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);")
                .unwrap();
            connection
                .execute(
                    "INSERT INTO gen_metadata (idx, data) VALUES (?1, ?2)",
                    rusqlite::params![
                        1,
                        generation_blob(100, 0, 10, 5, 20, "shared-response", "first-model")
                    ],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO gen_metadata (idx, data) VALUES (?1, ?2)",
                    rusqlite::params![
                        2,
                        generation_blob(80, 20, 15, 10, 30, "shared-response", "later-model")
                    ],
                )
                .unwrap();
        }
        let mut file = source_registry::stat_source_file(path.clone(), FileKind::Sqlite).unwrap();
        file.mtime_ms = 0;

        let first = read("antigravity", &file, 0).unwrap().unwrap();
        assert_eq!(first.events.len(), 1);
        assert_eq!(
            first.events[0]["dedupeKey"],
            "antigravity#session#shared-response"
        );
        assert_eq!(first.events[0]["inputTokens"], 100);
        assert_eq!(first.events[0]["outputTokens"], 20);
        assert_eq!(first.events[0]["cacheReadTokens"], 30);
        assert_eq!(first.events[0]["thinkingTokens"], 10);
        assert_eq!(first.events[0]["model"], "first-model");
        assert!(first.events[0]["timestamp"].as_str().is_some());

        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute(
                    "UPDATE gen_metadata SET data = ?1 WHERE idx = 1",
                    [generation_blob(
                        120,
                        0,
                        11,
                        6,
                        35,
                        "shared-response",
                        "first-model",
                    )],
                )
                .unwrap();
        }

        let updated = read("antigravity", &file, first.rowid).unwrap().unwrap();
        assert_eq!(updated.events.len(), 1);
        assert_eq!(updated.events[0]["inputTokens"], 120);
        assert_eq!(updated.events[0]["outputTokens"], 20);
        assert_eq!(updated.events[0]["cacheReadTokens"], 35);
        assert_eq!(updated.events[0]["thinkingTokens"], 10);
    }

    #[test]
    fn step_timestamps_support_legacy_one_based_indices() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE steps(step_type INTEGER, metadata BLOB)")
            .unwrap();
        let mut timestamp = Vec::new();
        encode_varint(1, 1_700_000_000, &mut timestamp);
        let mut reference = Vec::new();
        encode_varint(2, 4, &mut reference);
        let mut metadata = Vec::new();
        encode_bytes(1, &timestamp, &mut metadata);
        encode_bytes(STEP_GENERATION, &reference, &mut metadata);
        db.execute("INSERT INTO steps VALUES (15, ?1)", [metadata])
            .unwrap();
        assert_eq!(
            read_step_times(&db).by_index.get(&3),
            Some(&1_700_000_000_000)
        );
    }

    #[test]
    fn rejects_counts_at_the_legacy_plausibility_boundary() {
        let mut usage = Vec::new();
        encode_varint(USAGE_INPUT, MAX_COUNT, &mut usage);
        assert!(decode_usage(&usage).is_none());
    }

    fn generation_blob(
        input: u64,
        output_total: u64,
        output_a: u64,
        output_b: u64,
        cache_read: u64,
        response_id: &str,
        model: &str,
    ) -> Vec<u8> {
        let mut usage = Vec::new();
        encode_varint(USAGE_INPUT, input, &mut usage);
        encode_varint(USAGE_OUTPUT, output_total, &mut usage);
        encode_varint(USAGE_OUTPUT_A, output_a, &mut usage);
        encode_varint(USAGE_OUTPUT_B, output_b, &mut usage);
        encode_varint(USAGE_CACHE_READ, cache_read, &mut usage);
        encode_bytes(USAGE_RESPONSE_ID, response_id.as_bytes(), &mut usage);

        let mut chat = Vec::new();
        encode_bytes(CHAT_USAGE, &usage, &mut chat);
        encode_bytes(CHAT_MODEL_ID, model.as_bytes(), &mut chat);

        let mut generation = Vec::new();
        encode_bytes(CHAT_MODEL, &chat, &mut generation);
        generation
    }

    fn encode_varint(field: u32, value: u64, output: &mut Vec<u8>) {
        let tag = u64::from(field) << 3;
        encode_raw_varint(tag, output);
        encode_raw_varint(value, output);
    }

    fn encode_bytes(field: u32, bytes: &[u8], output: &mut Vec<u8>) {
        encode_raw_varint((u64::from(field) << 3) | 2, output);
        encode_raw_varint(bytes.len() as u64, output);
        output.extend_from_slice(bytes);
    }

    fn encode_raw_varint(mut value: u64, output: &mut Vec<u8>) {
        while value >= 0x80 {
            output.push((value as u8) | 0x80);
            value >>= 7;
        }
        output.push(value as u8);
    }

    #[test]
    fn roots_preserve_edition_defaults_and_comma_separated_overrides() {
        let home = Path::new("/home/example");
        assert_eq!(
            roots_for("antigravity", None, Some(home)),
            vec![
                home.join(".gemini/antigravity-cli"),
                home.join(".gemini/antigravity"),
                home.join(".gemini/antigravity-backup"),
            ]
        );
        assert_eq!(
            roots_for("antigravity_ide", None, Some(home)),
            vec![home.join(".gemini/antigravity-ide")]
        );
        assert_eq!(
            roots_for(
                "antigravity",
                Some(OsStr::new(" /data/one, ,/data/two ")),
                Some(home)
            ),
            vec![PathBuf::from("/data/one"), PathBuf::from("/data/two")]
        );
    }

    #[test]
    fn discovers_only_immediate_conversation_databases_and_excludes_summaries() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("antigravity-discovery");
        let root = directory.join("root");
        let conversations = root.join("conversations");
        std::fs::create_dir_all(conversations.join("nested")).unwrap();
        std::fs::write(conversations.join("session.db"), b"db").unwrap();
        std::fs::write(conversations.join(SUMMARIES_DB), b"summary").unwrap();
        std::fs::write(conversations.join("nested/ignored.db"), b"nested").unwrap();
        let direct = directory.join("plain-root");
        std::fs::create_dir_all(&direct).unwrap();
        std::fs::write(direct.join("other.db"), b"db2").unwrap();

        let files = discover_from_roots(&[root, direct]);
        let names: Vec<_> = files
            .iter()
            .filter_map(|file| file.path.file_name().and_then(OsStr::to_str))
            .collect();
        assert_eq!(names, vec!["session.db", "other.db"]);
        assert!(files.iter().all(|file| file.kind == FileKind::Sqlite));
    }
}
