use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::generic_reader;
use super::source_registry::{FileKind, SourceFile};

const PAGE_SIZE: usize = 5_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Cursor {
    Legacy { rowid: i64 },
    Renamed { updated_at_ms: i64, rowid: i64 },
}

pub(super) struct Page {
    pub events: Vec<Value>,
    pub cursor: Cursor,
    pub has_more: bool,
}

pub(super) fn read(file: &SourceFile, previous: Option<&Cursor>) -> Result<Option<Page>, String> {
    if file.kind != FileKind::Sqlite {
        return Ok(None);
    }
    let connection = Connection::open_with_flags(
        &file.path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| "could not open local usage database read-only".to_owned())?;
    connection
        .busy_timeout(Duration::from_millis(1_500))
        .map_err(sqlite_error)?;

    if table_exists(&connection, "t_ui_messages") {
        return read_legacy(&connection, file, previous);
    }
    if table_exists(&connection, "ui_sdk_messages") {
        return read_renamed(&connection, file, previous);
    }
    Ok(None)
}

fn read_legacy(
    db: &Connection,
    file: &SourceFile,
    previous: Option<&Cursor>,
) -> Result<Option<Page>, String> {
    let columns = table_columns(db, "t_ui_messages");
    if !columns.iter().any(|name| name == "content")
        || !columns.iter().any(|name| name == "create_time")
    {
        return Ok(None);
    }
    let max_rowid = db
        .query_row(
            "SELECT COALESCE(MAX(rowid), 0) FROM t_ui_messages",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(sqlite_error)?;
    let after = match previous {
        Some(Cursor::Legacy { rowid }) if *rowid <= max_rowid => *rowid,
        _ => 0,
    };
    let conversation = column_or_null(&columns, "conversation_id", "m");
    let message = column_or_null(&columns, "message_id", "m");
    let content = column_or_null(&columns, "content", "m");
    let created = column_or_null(&columns, "create_time", "m");
    let project = if table_exists(db, "t_conversation") {
        let conversation_columns = table_columns(db, "t_conversation");
        if columns.iter().any(|name| name == "conversation_id")
            && conversation_columns
                .iter()
                .any(|name| name == "conversation_id")
            && conversation_columns
                .iter()
                .any(|name| name == "project_path")
        {
            "(SELECT c.project_path FROM t_conversation c WHERE c.conversation_id = m.conversation_id)"
        } else {
            "NULL"
        }
    } else {
        "NULL"
    };
    let sql = format!(
        "SELECT m.rowid, {conversation}, {message}, {content}, {created}, {project} \
         FROM t_ui_messages m WHERE m.rowid > ?1 ORDER BY m.rowid LIMIT ?2"
    );
    let mut statement = db.prepare(&sql).map_err(sqlite_error)?;
    let rows = statement
        .query_map([after, PAGE_SIZE as i64 + 1], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })
        .map_err(sqlite_error)?;

    let mut events = Vec::new();
    let mut last_rowid = after;
    let mut row_count = 0usize;
    for row in rows {
        let (rowid, conversation, message, content, created_ms, project) =
            row.map_err(sqlite_error)?;
        row_count += 1;
        if row_count > PAGE_SIZE {
            break;
        }
        last_rowid = rowid;
        let Some(created_ms) = created_ms.filter(|time| *time > 0) else {
            continue;
        };
        let Some(payload) = content
            .as_deref()
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
        else {
            continue;
        };
        let Some(usage) = payload
            .get("tokenUsage")
            .and_then(|value| normalize_usage(value, "prompt_tokens", "completion_tokens"))
        else {
            continue;
        };
        let session = non_empty(conversation).unwrap_or_else(|| format!("catpaw-row{rowid}"));
        let message = non_empty(message);
        let project = project.as_deref().and_then(project_label);
        let mut record = Map::new();
        record.insert("session_id".to_owned(), Value::String(session.clone()));
        insert_optional(
            &mut record,
            "message_id",
            message.clone().map(Value::String),
        );
        insert_optional(&mut record, "timestamp", Some(json!(created_ms)));
        insert_optional(&mut record, "projectPath", project.map(Value::String));
        insert_optional(
            &mut record,
            "model",
            payload
                .get("actualUseModelName")
                .and_then(Value::as_str)
                .map(|value| Value::String(value.to_owned())),
        );
        record.insert("tokenUsage".to_owned(), usage);
        let mut row_events = generic_reader::events_from_value(
            "catpaw",
            &file.path,
            u64::try_from(rowid).unwrap_or(0),
            file.mtime_ms,
            &Value::Object(record),
        );
        let identity = message.unwrap_or_else(|| format!("row{rowid}"));
        apply_identity(&mut row_events, &session, &identity);
        events.extend(row_events);
    }
    let has_more = row_count > PAGE_SIZE;
    Ok(Some(Page {
        events,
        cursor: Cursor::Legacy {
            rowid: last_rowid.max(after),
        },
        has_more,
    }))
}

fn read_renamed(
    db: &Connection,
    file: &SourceFile,
    previous: Option<&Cursor>,
) -> Result<Option<Page>, String> {
    let columns = table_columns(db, "ui_sdk_messages");
    if !columns.iter().any(|name| name == "payload")
        || !columns.iter().any(|name| name == "updated_at_ms")
    {
        return Ok(None);
    }
    let max_updated = db
        .query_row(
            "SELECT COALESCE(MAX(updated_at_ms), 0) FROM ui_sdk_messages",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(sqlite_error)?;
    let max_rowid_at_highwater = db
        .query_row(
            "SELECT COALESCE(MAX(rowid), 0) FROM ui_sdk_messages WHERE updated_at_ms = ?1",
            [max_updated],
            |row| row.get::<_, i64>(0),
        )
        .map_err(sqlite_error)?;
    let (after_ms, after_rowid) = match previous {
        Some(Cursor::Renamed {
            updated_at_ms,
            rowid,
        }) if *updated_at_ms < max_updated
            || (*updated_at_ms == max_updated && *rowid <= max_rowid_at_highwater) =>
        {
            (*updated_at_ms, *rowid)
        }
        _ => (0, 0),
    };
    let conversation = column_or_null(&columns, "conversation_id", "m");
    let message = column_or_null(&columns, "message_id", "m");
    let payload = column_or_null(&columns, "payload", "m");
    let created = column_or_null(&columns, "created_at_ms", "m");
    let updated = column_or_null(&columns, "updated_at_ms", "m");
    let sql = format!(
        "SELECT m.rowid, {conversation}, {message}, {payload}, {created}, {updated} \
         FROM ui_sdk_messages m \
         WHERE m.updated_at_ms > ?1 OR (m.updated_at_ms = ?1 AND m.rowid > ?2) \
         ORDER BY m.updated_at_ms, m.rowid LIMIT ?3"
    );
    let mut statement = db.prepare(&sql).map_err(sqlite_error)?;
    let rows = statement
        .query_map([after_ms, after_rowid, PAGE_SIZE as i64 + 1], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<i64>>(5)?,
            ))
        })
        .map_err(sqlite_error)?;

    let mut events = Vec::new();
    let mut last = (after_ms, after_rowid);
    let mut row_count = 0usize;
    for row in rows {
        let (rowid, conversation, message, payload, created_ms, updated_ms) =
            row.map_err(sqlite_error)?;
        row_count += 1;
        if row_count > PAGE_SIZE {
            break;
        }
        let updated_ms = updated_ms.unwrap_or(0);
        last = (updated_ms, rowid);
        let Some(timestamp_ms) = created_ms
            .filter(|time| *time > 0)
            .or_else(|| (updated_ms > 0).then_some(updated_ms))
        else {
            continue;
        };
        let Some(payload) = payload
            .as_deref()
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
        else {
            continue;
        };
        let Some(usage) = payload
            .get("extra")
            .and_then(|extra| extra.get("contextInfo"))
            .and_then(|context| context.get("usage"))
            .and_then(|value| normalize_usage(value, "promptTokens", "completionTokens"))
        else {
            continue;
        };
        let session = non_empty(conversation).unwrap_or_else(|| format!("catpaw-moon-row{rowid}"));
        let message = non_empty(message).or_else(|| {
            payload
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .map(str::to_owned)
        });
        let mut record = Map::new();
        record.insert("session_id".to_owned(), Value::String(session.clone()));
        insert_optional(
            &mut record,
            "message_id",
            message.clone().map(Value::String),
        );
        insert_optional(&mut record, "timestamp", Some(json!(timestamp_ms)));
        record.insert("usage".to_owned(), usage);
        let mut row_events = generic_reader::events_from_value(
            "catpaw",
            &file.path,
            u64::try_from(rowid).unwrap_or(0),
            file.mtime_ms,
            &Value::Object(record),
        );
        let identity = message.unwrap_or_else(|| format!("row{rowid}"));
        apply_identity(&mut row_events, &session, &identity);
        events.extend(row_events);
    }
    let has_more = row_count > PAGE_SIZE;
    Ok(Some(Page {
        events,
        cursor: Cursor::Renamed {
            updated_at_ms: last.0,
            rowid: last.1,
        },
        has_more,
    }))
}

fn table_exists(db: &Connection, name: &str) -> bool {
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1")
        .and_then(|mut statement| statement.query_row([name], |_| Ok(())).optional())
        .unwrap_or(None)
        .is_some()
}

fn table_columns(db: &Connection, name: &str) -> Vec<String> {
    let Ok(mut statement) = db.prepare(&format!("PRAGMA table_info(\"{name}\")")) else {
        return Vec::new();
    };
    statement
        .query_map([], |row| row.get::<_, String>(1))
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

fn column_or_null(columns: &[String], name: &str, alias: &str) -> String {
    if columns.iter().any(|column| column == name) {
        format!("{alias}.\"{name}\"")
    } else {
        "NULL".to_owned()
    }
}

fn insert_optional(object: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(value) = value {
        object.insert(key.to_owned(), value);
    }
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}

fn project_label(path: &str) -> Option<String> {
    path.rsplit(|character| character == '/' || character == '\\')
        .find(|part| !part.is_empty())
        .map(str::to_owned)
}

fn apply_identity(events: &mut [Value], session: &str, identity: &str) {
    let dedupe_key = format!("{session}#{identity}");
    for event in events {
        event["sessionId"] = Value::String(session.to_owned());
        event["dedupeKey"] = Value::String(dedupe_key.clone());
    }
}

fn normalize_usage(usage: &Value, input_key: &str, output_key: &str) -> Option<Value> {
    let number = |key: &str| {
        usage
            .get(key)
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .max(0.0)
    };
    let input = number(input_key);
    let output = number(output_key);
    let cache_read = number("cacheReadTokens");
    let cache_write = number("cacheWriteTokens");
    if input == 0.0 && output == 0.0 && cache_read == 0.0 && cache_write == 0.0 {
        return None;
    }
    Some(json!({
        "input_tokens": input,
        "output_tokens": output,
        "cache_read_tokens": cache_read,
        "cache_write_tokens": cache_write,
    }))
}

fn sqlite_error(_: rusqlite::Error) -> String {
    "could not read local usage database".to_owned()
}

pub(super) fn cursor_path_key(path: &Path) -> String {
    let kind = match path.file_name().and_then(|name| name.to_str()) {
        Some("globalCache.sqlite") => "legacy",
        _ => "renamed",
    };
    format!("local-agent::catpaw::{kind}::{}", path.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn source_file(path: &Path) -> SourceFile {
        let metadata = std::fs::metadata(path).unwrap();
        SourceFile {
            path: path.to_path_buf(),
            kind: FileKind::Sqlite,
            size: metadata.len(),
            mtime_ms: 1_700_000_000_000,
        }
    }

    #[test]
    fn legacy_database_maps_usage_and_project_with_message_identity() {
        let dir = crate::shell::agent_usage::test_support::temp_dir("catpaw-legacy-reader");
        let path = dir.path().join("globalCache.sqlite");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE t_ui_messages (
                conversation_id TEXT,
                message_id TEXT,
                content TEXT,
                create_time INTEGER
            );
            CREATE TABLE t_conversation (conversation_id TEXT, project_path TEXT);",
        )
        .unwrap();
        db.execute(
            "INSERT INTO t_conversation VALUES (?1, ?2)",
            ("conversation-1", "/work/Orlaya"),
        )
        .unwrap();
        db.execute(
            "INSERT INTO t_ui_messages VALUES (?1, ?2, ?3, ?4)",
            (
                "conversation-1",
                "message-1",
                r#"{"actualUseModelName":"catpaw-model","tokenUsage":{"prompt_tokens":31,"cacheReadTokens":120,"cacheWriteTokens":4,"completion_tokens":7}}"#,
                1_700_000_000_000_i64,
            ),
        )
        .unwrap();
        drop(db);

        let page = read(&source_file(&path), None).unwrap().unwrap();
        assert_eq!(page.events.len(), 1);
        let event = &page.events[0];
        assert_eq!(event["tool"], "catpaw");
        assert_eq!(event["sessionId"], "conversation-1");
        assert_eq!(event["dedupeKey"], "conversation-1#message-1");
        assert_eq!(event["timestamp"], "2023-11-14T22:13:20.000Z");
        assert_eq!(event["projectPath"], "Orlaya");
        assert_eq!(event["model"], "catpaw-model");
        assert_eq!(event["inputTokens"], 31);
        assert_eq!(event["cacheReadTokens"], 120);
        assert_eq!(event["cacheCreationTokens"], 4);
        assert_eq!(event["outputTokens"], 7);
        assert_eq!(page.cursor, Cursor::Legacy { rowid: 1 });
    }

    #[test]
    fn renamed_database_uses_payload_id_and_updated_timestamp_fallback() {
        let dir = crate::shell::agent_usage::test_support::temp_dir("catpaw-renamed-reader");
        let path = dir.path().join("catpaw-memory-account.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE ui_sdk_messages (
                conversation_id TEXT,
                message_id TEXT,
                payload TEXT,
                created_at_ms INTEGER,
                updated_at_ms INTEGER
            );",
        )
        .unwrap();
        db.execute(
            "INSERT INTO ui_sdk_messages VALUES (?1, NULL, ?2, NULL, ?3)",
            (
                "moon-conversation",
                r#"{"id":"payload-message","extra":{"contextInfo":{"usage":{"promptTokens":23,"cacheReadTokens":8,"cacheWriteTokens":3,"completionTokens":5}}}}"#,
                1_700_000_008_000_i64,
            ),
        )
        .unwrap();
        drop(db);

        let page = read(&source_file(&path), None).unwrap().unwrap();
        assert_eq!(page.events.len(), 1);
        let event = &page.events[0];
        assert_eq!(event["tool"], "catpaw");
        assert_eq!(event["sessionId"], "moon-conversation");
        assert_eq!(event["dedupeKey"], "moon-conversation#payload-message");
        assert_eq!(event["timestamp"], "2023-11-14T22:13:28.000Z");
        assert_eq!(event["inputTokens"], 23);
        assert_eq!(event["cacheReadTokens"], 8);
        assert_eq!(event["cacheCreationTokens"], 3);
        assert_eq!(event["outputTokens"], 5);
        assert_eq!(
            page.cursor,
            Cursor::Renamed {
                updated_at_ms: 1_700_000_008_000,
                rowid: 1
            }
        );
    }

    #[test]
    fn usage_mapping_ignores_string_counts_and_unlisted_totals() {
        let legacy = json!({
            "prompt_tokens": "31",
            "completion_tokens": 0,
            "total_tokens": 31
        });
        let renamed = json!({
            "promptTokens": 23,
            "cacheReadTokens": 8,
            "cacheWriteTokens": 3,
            "completionTokens": 5,
            "totalTokens": 999
        });

        assert_eq!(
            normalize_usage(&legacy, "prompt_tokens", "completion_tokens"),
            None
        );
        assert_eq!(
            normalize_usage(&renamed, "promptTokens", "completionTokens"),
            Some(json!({
                "input_tokens": 23.0,
                "output_tokens": 5.0,
                "cache_read_tokens": 8.0,
                "cache_write_tokens": 3.0
            }))
        );
    }
}
