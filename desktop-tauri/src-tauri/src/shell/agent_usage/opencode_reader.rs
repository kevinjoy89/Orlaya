//! Read OpenCode message usage from explicitly supplied local sources

use std::path::Path;

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct OpenCodeUsage {
    pub message_id: String,
    pub session_id: String,
    pub timestamp_ms: i64,
    pub model: Option<String>,
    pub project: Option<String>,
    pub input_tokens: f64,
    pub output_tokens: f64,
    pub reasoning_tokens: f64,
    pub cache_read_tokens: f64,
    pub cache_creation_tokens: f64,
}

fn field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key)?.as_str().filter(|s| !s.is_empty())
}

fn count(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        None | Some(Value::Null) => Some(0.0),
        Some(n) => n.as_f64().filter(|value| value.is_finite()),
    }
}

/// Parse an assistant message, using database columns when supplied
pub(crate) fn parse_message(
    data: &str,
    message_id: Option<&str>,
    session_id: Option<&str>,
    created_ms: Option<i64>,
    row_type: Option<&str>,
    session_project: Option<&str>,
) -> Option<OpenCodeUsage> {
    let v: Value = serde_json::from_str(data).ok()?;
    if row_type.or_else(|| field(&v, "role")) != Some("assistant") {
        return None;
    }
    if field(&v, "role").is_some_and(|role| role != "assistant") {
        return None;
    }
    let timestamp_ms = created_ms
        .or_else(|| v.pointer("/time/created").and_then(Value::as_i64))
        .map(normalise_ms)?;
    let message_id = message_id.or_else(|| field(&v, "id"))?.to_owned();
    let session_id = session_id.or_else(|| field(&v, "sessionID"))?.to_owned();
    if message_id.is_empty() || session_id.is_empty() {
        return None;
    }
    let tokens = v.get("tokens")?.as_object()?;
    let tokens = Value::Object(tokens.clone());
    let input = count(&tokens, "input")?;
    let output = count(&tokens, "output")?;
    let reasoning = count(&tokens, "reasoning")?;
    let cache = tokens.get("cache");
    let cache_read = cache.map_or(Some(0.0), |c| count(c, "read"))?;
    let cache_write = cache.map_or(Some(0.0), |c| count(c, "write"))?;
    let input = input.max(0.0);
    let output = output.max(0.0);
    let reasoning = reasoning.max(0.0);
    let cache_read = cache_read.max(0.0);
    let cache_write = cache_write.max(0.0);
    let output_tokens = output + reasoning;
    if input + output_tokens + cache_read + cache_write <= 0.0 {
        return None;
    }
    Some(OpenCodeUsage {
        message_id,
        session_id,
        timestamp_ms,
        model: field(&v, "modelID").map(str::to_owned),
        project: session_project
            .or_else(|| v.pointer("/path/cwd").and_then(Value::as_str))
            .map(str::to_owned),
        input_tokens: input,
        output_tokens,
        reasoning_tokens: reasoning,
        cache_read_tokens: cache_read,
        cache_creation_tokens: cache_write,
    })
}

fn normalise_ms(timestamp: i64) -> i64 {
    if timestamp < 10_000_000_000 {
        timestamp.saturating_mul(1000)
    } else {
        timestamp
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct TableCursor {
    forward: i64,
    audit: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SqliteCursor {
    v1: TableCursor,
    v2: TableCursor,
}

#[derive(Clone, Copy)]
struct SqliteDialect {
    table: &'static str,
    role_from_column: bool,
    max_rowid: i64,
    sibling_max: Option<i64>,
}

fn has_columns(conn: &Connection, table: &str, required: &[&str]) -> bool {
    let Ok(statement) = conn.prepare(&format!("SELECT * FROM {table} LIMIT 0")) else {
        return false;
    };
    let names: Vec<String> = (0..statement.column_count())
        .filter_map(|index| statement.column_name(index).ok().map(str::to_owned))
        .collect();
    required
        .iter()
        .all(|column| names.iter().any(|name| name == column))
}

fn select_dialect(conn: &Connection) -> Option<SqliteDialect> {
    let mut best: Option<SqliteDialect> = None;
    let mut sibling_max: Option<i64> = None;
    for (table, role_from_column) in [("message", false), ("session_message", true)] {
        if !has_columns(
            conn,
            table,
            &["id", "session_id", "data", "time_created", "time_updated"],
        ) {
            continue;
        }
        if role_from_column && !has_columns(conn, table, &["type"]) {
            continue;
        }
        let Ok(max_rowid) = conn.query_row(
            &format!("SELECT COALESCE(MAX(rowid), 0) FROM {table}"),
            [],
            |row| row.get::<_, i64>(0),
        ) else {
            continue;
        };
        match best {
            Some(current) if current.max_rowid >= max_rowid => {
                sibling_max = sibling_max.max(Some(max_rowid));
            }
            current => {
                sibling_max = current.map(|dialect| dialect.max_rowid);
                best = Some(SqliteDialect {
                    table,
                    role_from_column,
                    max_rowid,
                    sibling_max: None,
                });
            }
        }
    }
    best.map(|mut dialect| {
        dialect.sibling_max = sibling_max;
        dialect
    })
}

/// Read bounded forward and audit batches in one consistent read-only snapshot
pub(crate) fn read_sqlite_incremental(
    path: &Path,
    previous: &SqliteCursor,
    limit: i64,
) -> rusqlite::Result<(Vec<OpenCodeUsage>, SqliteCursor)> {
    if limit <= 0 {
        return Err(rusqlite::Error::InvalidParameterName("batch limit".into()));
    }
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Deferred)?;
    let mut next = previous.clone();
    let mut events = Vec::new();
    let Some(dialect) = select_dialect(&tx) else {
        return Err(rusqlite::Error::InvalidQuery);
    };
    let max = dialect.max_rowid;
    let state = if dialect.role_from_column {
        &mut next.v2
    } else {
        &mut next.v1
    };
    let cursor_is_stale = state.forward > max
        || state.forward < 0
        || state.audit < 0
        || (dialect.sibling_max == Some(state.forward) && max != state.forward);
    if cursor_is_stale {
        *state = TableCursor::default();
    }

    let has_session = has_columns(&tx, "session", &["id", "directory", "project_id"]);
    let has_project = has_columns(&tx, "project", &["id", "name"]);
    let (directory, project_name, joins) = match (has_session, has_project) {
        (true, true) => (
            "s.directory",
            "p.name",
            "LEFT JOIN session s ON s.id=m.session_id LEFT JOIN project p ON p.id=s.project_id",
        ),
        (true, false) => (
            "s.directory",
            "NULL",
            "LEFT JOIN session s ON s.id=m.session_id",
        ),
        _ => ("NULL", "NULL", ""),
    };
    let (role, role_filter) = if dialect.role_from_column {
        ("m.type", "m.type='assistant'")
    } else {
        (
            "NULL",
            "CASE WHEN json_valid(m.data) THEN json_extract(m.data,'$.role') ELSE NULL END='assistant'",
        )
    };
    let sql = format!(
        "SELECT m.rowid,m.id,m.session_id,m.time_created,m.time_updated,m.data,{role},{directory},{project_name} FROM {} m {joins} WHERE m.rowid>?1 AND m.rowid<=?2 AND {role_filter} ORDER BY m.rowid LIMIT ?3",
        dialect.table
    );
    let upper = state.forward;
    let now_ms = chrono::Local::now().timestamp_millis();
    'passes: for audit in [false, true] {
        let lower = if audit { state.audit } else { state.forward };
        let end = if audit { upper } else { max };
        if lower >= end {
            if audit {
                state.audit = 0;
            }
            continue;
        }
        let mut statement = tx.prepare(&sql)?;
        let mut rows = statement.query(rusqlite::params![lower, end, limit])?;
        let mut last = lower;
        let mut count = 0;
        while let Some(row) = rows.next()? {
            let rowid: i64 = row.get(0)?;
            let id: String = row.get(1)?;
            let session_id: String = row.get(2)?;
            let created_ms: i64 = row.get(3)?;
            let updated_ms: i64 = row.get(4)?;
            let data: String = row.get(5)?;
            let row_type: Option<String> = row.get(6)?;
            let directory: Option<String> = row.get(7)?;
            let project: Option<String> = row.get(8)?;
            let project = directory
                .filter(|value| !value.trim().is_empty())
                .or(project);
            let event = parse_message(
                &data,
                Some(&id),
                Some(&session_id),
                Some(created_ms),
                row_type.as_deref(),
                project.as_deref(),
            );
            if event.is_none()
                && is_recent_transient_zero(
                    &data,
                    created_ms,
                    updated_ms,
                    now_ms,
                    dialect.role_from_column,
                )
            {
                state.forward = last;
                state.audit = 0;
                break 'passes;
            }
            if let Some(event) = event {
                events.push(event);
            }
            last = rowid;
            count += 1;
        }
        if audit {
            state.audit = if count < limit || last >= end {
                0
            } else {
                last
            };
        } else if count > 0 {
            state.forward = last;
        } else {
            state.forward = max;
        }
    }
    tx.commit()?;
    Ok((events, next))
}

const RECENT_MS: i64 = 10 * 60 * 1000;

fn is_recent_transient_zero(
    data: &str,
    time_created: i64,
    time_updated: i64,
    now_ms: i64,
    role_from_column: bool,
) -> bool {
    let recent = |timestamp: i64| {
        let timestamp = normalise_ms(timestamp);
        timestamp > 0 && now_ms.saturating_sub(timestamp) < RECENT_MS
    };
    if !(recent(time_created) || recent(time_updated)) {
        return false;
    }
    role_from_column
        || data.contains("\"role\":\"assistant\"")
        || data.contains("\"role\": \"assistant\"")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Temp(std::path::PathBuf);
    impl Temp {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "orlaya-oc-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    const DATA: &str = r#"{"role":"assistant","id":"msg1","sessionID":"sess1","modelID":"model-a","path":{"cwd":"/work"},"time":{"created":1700000000000,"completed":1700000001000},"tokens":{"input":100,"output":10,"reasoning":5,"cache":{"read":20,"write":3}}}"#;

    #[test]
    fn keeps_fractional_counts_and_clamps_negative_stages_like_the_legacy_parser() {
        let fractional = DATA
            .replace("\"input\":100", "\"input\":1.5")
            .replace("\"output\":10", "\"output\":2.25")
            .replace("\"reasoning\":5", "\"reasoning\":-3")
            .replace("\"read\":20", "\"read\":-4")
            .replace("\"write\":3", "\"write\":0.75");
        let event = parse_message(&fractional, None, None, None, None, None).unwrap();
        assert_eq!(
            (
                event.input_tokens,
                event.output_tokens,
                event.reasoning_tokens,
                event.cache_read_tokens,
                event.cache_creation_tokens
            ),
            (1.5, 2.25, 0.0, 0.0, 0.75)
        );
    }

    #[test]
    fn accepts_legacy_messages_and_rejects_invalid_and_user_messages() {
        assert!(parse_message(
            &DATA.replace("\"completed\":1700000001000", "\"completed\":null"),
            None,
            None,
            None,
            None,
            None
        )
        .is_some());
        assert!(parse_message(
            &DATA.replace("\"assistant\"", "\"user\""),
            None,
            None,
            None,
            None,
            None
        )
        .is_none());
        let negative = parse_message(
            &DATA.replace("\"input\":100", "\"input\":-2"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(negative.input_tokens, 0.0);
        assert!(parse_message("{", None, None, None, None, None).is_none());
    }

    #[test]
    fn normalises_second_timestamps_before_reporting() {
        let event = parse_message(DATA, None, None, Some(1_700_000_000), None, None).unwrap();
        assert_eq!(event.timestamp_ms, 1_700_000_000_000);
    }

    #[test]
    fn ignores_unrelated_payload_type_when_the_database_role_is_assistant() {
        let data = DATA.replace("\"role\":\"assistant\",", "\"type\":\"message\",");
        assert!(parse_message(
            &data,
            Some("msg1"),
            Some("sess1"),
            Some(1_700_000_000_000),
            Some("assistant"),
            None,
        )
        .is_some());
    }

    #[test]
    fn selects_the_larger_dialect_and_prefers_session_project_metadata() {
        let temp = Temp::new();
        let path = temp.0.join("opencode.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY, name TEXT); CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT, project_id TEXT); CREATE TABLE session_message(id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, type TEXT, data TEXT); CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT); INSERT INTO project VALUES ('p1','/project-name'),('p2','/project-fallback'); INSERT INTO session VALUES ('s1','/session-dir','p1'),('s2','','p2');").unwrap();
        let v2 = DATA.replace("\"role\":\"assistant\",", "");
        db.execute(
            "INSERT INTO session_message VALUES (?1,'s1',1700000000000,1700000000000,'assistant',?2)",
            ("msg1", v2.as_str()),
        )
        .unwrap();
        db.execute(
            "INSERT INTO session_message VALUES (?1,'s2',1700000000001,1700000000001,'assistant',?2)",
            ("msg2", v2.as_str()),
        )
        .unwrap();
        db.execute(
            "INSERT INTO message VALUES ('old-table','s1',1700000000000,1700000000000,?1)",
            [DATA],
        )
        .unwrap();
        drop(db);
        let (events, cursor) =
            read_sqlite_incremental(&path, &SqliteCursor::default(), 10).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(
            (events[0].message_id.as_str(), events[0].project.as_deref()),
            ("msg1", Some("/session-dir"))
        );
        assert_eq!(events[1].message_id, "msg2");
        assert_eq!(events[1].project.as_deref(), Some("/project-fallback"));
        assert_eq!(cursor.v2.forward, 2);
        assert_eq!(cursor.v1.forward, 0);
    }

    #[test]
    fn dialect_ties_choose_the_message_table() {
        let temp = Temp::new();
        let path = temp.0.join("opencode.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE session_message(id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, type TEXT, data TEXT); CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);").unwrap();
        db.execute(
            "INSERT INTO session_message VALUES ('v2','s',1700000000000,1700000000000,'assistant',?1)",
            [DATA],
        )
        .unwrap();
        db.execute(
            "INSERT INTO message VALUES ('v1','s',1700000000000,1700000000000,?1)",
            [DATA],
        )
        .unwrap();
        drop(db);

        let (events, cursor) =
            read_sqlite_incremental(&path, &SqliteCursor::default(), 10).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].message_id, "v1");
        assert_eq!(cursor.v1.forward, 1);
        assert_eq!(cursor.v2.forward, 0);
    }

    #[test]
    fn incremental_scan_revisits_mutable_rows_and_advances_in_bounded_batches() {
        let temp = Temp::new();
        let path = temp.0.join("opencode.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);").unwrap();
        let pending = DATA
            .replace("\"input\":100", "\"input\":0")
            .replace("\"output\":10", "\"output\":0")
            .replace("\"reasoning\":5", "\"reasoning\":0")
            .replace("\"read\":20", "\"read\":0")
            .replace("\"write\":3", "\"write\":0");
        for id in 1..=5 {
            let data = if id == 1 { &pending } else { DATA };
            db.execute(
                "INSERT INTO message VALUES (?1,'sess1',1700000000000,1700000000000,?2)",
                (format!("msg{id}"), data),
            )
            .unwrap();
        }
        let (first, cursor1) = read_sqlite_incremental(&path, &SqliteCursor::default(), 2).unwrap();
        assert_eq!(
            first
                .iter()
                .map(|event| event.message_id.as_str())
                .collect::<Vec<_>>(),
            vec!["msg2"]
        );
        assert_eq!(cursor1.v1.forward, 2);
        db.execute("UPDATE message SET data=?1 WHERE id='msg1'", [DATA])
            .unwrap();
        let (second, cursor2) = read_sqlite_incremental(&path, &cursor1, 2).unwrap();
        assert!(second.iter().any(|event| event.message_id == "msg1"));
        assert!(second.iter().any(|event| event.message_id == "msg3"));
        assert!(second.iter().any(|event| event.message_id == "msg4"));
        assert_eq!(cursor2.v1.forward, 4);
        let (third, cursor3) = read_sqlite_incremental(&path, &cursor2, 2).unwrap();
        assert!(third.iter().any(|event| event.message_id == "msg5"));
        assert_eq!(cursor3.v1.forward, 5);
        let encoded = serde_json::to_string(&cursor3).unwrap();
        assert_eq!(
            serde_json::from_str::<SqliteCursor>(&encoded).unwrap(),
            cursor3
        );
    }

    #[test]
    fn recent_zero_usage_rows_stay_at_the_cursor_until_the_call_is_finished() {
        let temp = Temp::new();
        let path = temp.0.join("opencode.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);").unwrap();
        let pending = DATA
            .replace("\"input\":100", "\"input\":0")
            .replace("\"output\":10", "\"output\":0")
            .replace("\"reasoning\":5", "\"reasoning\":0")
            .replace("\"read\":20", "\"read\":0")
            .replace("\"write\":3", "\"write\":0");
        let now_ms = chrono::Local::now().timestamp_millis();
        let old_created_ms = now_ms - 30 * 24 * 60 * 60 * 1000;
        db.execute(
            "INSERT INTO message VALUES ('msg1','sess1',?1,?2,?3)",
            rusqlite::params![old_created_ms, now_ms, pending],
        )
        .unwrap();

        let (first, cursor) = read_sqlite_incremental(&path, &SqliteCursor::default(), 10).unwrap();
        assert!(first.is_empty());
        assert_eq!(cursor.v1.forward, 0);

        db.execute(
            "UPDATE message SET time_updated=?1,data=?2 WHERE id='msg1'",
            rusqlite::params![now_ms + 1, DATA],
        )
        .unwrap();
        let (finished, next) = read_sqlite_incremental(&path, &cursor, 10).unwrap();
        assert_eq!(finished.len(), 1);
        assert_eq!(finished[0].message_id, "msg1");
        assert_eq!(next.v1.forward, 1);
    }
}
