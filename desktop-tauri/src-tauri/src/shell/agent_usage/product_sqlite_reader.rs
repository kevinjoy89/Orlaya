use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::source_registry::{FileKind, SourceFile};

const PAGE_SIZE: i64 = 5_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Cursor {
    Agnes { id: i64 },
    Hermes,
    Zcode { rowid: i64 },
}

pub(super) struct Page {
    pub events: Vec<Value>,
    pub cursor: Cursor,
    pub has_more: bool,
}

pub(super) fn read(
    tool: &str,
    file: &SourceFile,
    previous: Option<&Cursor>,
) -> Result<Option<Page>, String> {
    if file.kind != FileKind::Sqlite {
        return Ok(None);
    }
    if tool == "agnes" {
        let direct = open_readonly(file).and_then(|db| read_agnes(&db, file, previous));
        return match direct {
            Ok(result) => Ok(result),
            Err(error) => read_agnes_snapshot(file, previous)
                .map_err(|fallback| format!("{error}; Agnes snapshot failed: {fallback}")),
        };
    }
    let db = open_readonly(file)?;
    match tool {
        "hermes" => read_hermes(&db, &file.key()),
        "zcode" => read_zcode(&db, file, previous),
        _ => Ok(None),
    }
}

fn open_readonly(file: &SourceFile) -> Result<Connection, String> {
    let db = Connection::open_with_flags(
        &file.path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(sqlite_error)?;
    let _ = db.busy_timeout(std::time::Duration::from_millis(1500));
    Ok(db)
}

fn read_agnes_snapshot(
    file: &SourceFile,
    previous: Option<&Cursor>,
) -> Result<Option<Page>, String> {
    let temp = tempfile::tempdir().map_err(|error| error.to_string())?;
    let copy = temp.path().join("sessions.db");
    std::fs::copy(&file.path, &copy).map_err(|error| error.to_string())?;
    let mut wal = file.path.as_os_str().to_os_string();
    wal.push("-wal");
    match std::fs::copy(wal, temp.path().join("sessions.db-wal")) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    // Let SQLite rebuild WAL bookkeeping inside the private copy
    let db = Connection::open_with_flags(copy, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(sqlite_error)?;
    db.pragma_update(None, "query_only", true)
        .map_err(sqlite_error)?;
    read_agnes(&db, file, previous)
}

fn read_agnes(
    db: &Connection,
    file: &SourceFile,
    previous: Option<&Cursor>,
) -> Result<Option<Page>, String> {
    let ledger_exists = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'usage_ledger')",
        [],
        |row| row.get::<_, bool>(0),
    ).map_err(sqlite_error)?;
    if !ledger_exists {
        return Ok(None);
    }
    let source = file.key();
    let session_columns = table_columns(db, "sessions");
    let project = if session_columns.contains(&"id".to_owned())
        && session_columns.contains(&"working_dir".to_owned())
    {
        "(SELECT working_dir FROM sessions s WHERE s.id = u.session_id)"
    } else {
        "NULL"
    };
    let max_id = db
        .query_row("SELECT COALESCE(MAX(id), 0) FROM usage_ledger", [], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(sqlite_error)?;
    let after = match previous {
        Some(Cursor::Agnes { id }) => (*id).min(max_id),
        _ => 0,
    };
    let sql = format!(
        "SELECT u.id, u.session_id, u.created_timestamp, u.model, u.input_tokens, \
         u.output_tokens, u.cache_read_tokens, u.cache_write_tokens, {project} \
         FROM usage_ledger u WHERE u.id > ?1 ORDER BY u.id LIMIT ?2"
    );
    let mut statement = db.prepare(&sql).map_err(sqlite_error)?;
    let rows = statement
        .query_map([after, PAGE_SIZE + 1], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<i64>>(4)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(5)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(6)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(7)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<String>>(8)?,
            ))
        })
        .map_err(sqlite_error)?;

    let mut events = Vec::new();
    let mut last_id = after;
    let mut row_count = 0i64;
    for row in rows {
        let (id, session, seconds, model, prompt, output, cache_read, cache_write, cwd) =
            row.map_err(sqlite_error)?;
        row_count += 1;
        if row_count > PAGE_SIZE {
            break;
        }
        last_id = id;
        let session = session
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("agnes-row{id}"));
        let cached = cache_read.saturating_add(cache_write);
        let uncached = if prompt < cached {
            prompt
        } else {
            prompt - cached
        };
        if uncached
            .saturating_add(output)
            .saturating_add(cache_read)
            .saturating_add(cache_write)
            == 0
        {
            continue;
        }
        let Some(timestamp) = iso_timestamp(seconds_to_ms(seconds)) else {
            continue;
        };
        events.push(json!({
            "dedupeKey": format!("{session}#{id}"),
            "tool": "agnes",
            "timestamp": timestamp,
            "model": model.filter(|value| !value.is_empty()),
            "inputTokens": uncached,
            "outputTokens": output,
            "cacheCreationTokens": cache_write,
            "cacheReadTokens": cache_read,
            "thinkingTokens": 0,
            "sessionId": session,
            "projectPath": cwd.as_deref().and_then(basename),
            "source": source,
        }));
    }
    Ok(Some(Page {
        events,
        cursor: Cursor::Agnes {
            id: last_id.max(after),
        },
        has_more: row_count > PAGE_SIZE,
    }))
}

fn read_hermes(db: &Connection, source: &str) -> Result<Option<Page>, String> {
    if !table_exists(db, "session_model_usage") {
        return Ok(None);
    }
    let session_columns = table_columns(db, "sessions");
    let project = if session_columns.contains(&"id".to_owned())
        && session_columns.contains(&"cwd".to_owned())
    {
        "(SELECT cwd FROM sessions s WHERE s.id = u.session_id)"
    } else {
        "NULL"
    };
    let sql = format!(
        "SELECT u.session_id, u.model, u.billing_provider, u.billing_base_url, \
         u.billing_mode, u.task, u.input_tokens, u.output_tokens, u.cache_read_tokens, \
         u.cache_write_tokens, u.reasoning_tokens, u.last_seen, {project} \
         FROM session_model_usage u WHERE u.last_seen IS NOT NULL ORDER BY u.last_seen"
    );
    let mut statement = db.prepare(&sql).map_err(sqlite_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                row.get::<_, Option<i64>>(6)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(7)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(8)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(9)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(10)?.unwrap_or(0).max(0) as u64,
                row.get::<_, f64>(11)?,
                row.get::<_, Option<String>>(12)?,
            ))
        })
        .map_err(sqlite_error)?;

    let mut events = Vec::new();
    for row in rows {
        let (
            session,
            model,
            provider,
            base_url,
            mode,
            task,
            input,
            output,
            cache_read,
            cache_write,
            reasoning,
            seen,
            cwd,
        ) = row.map_err(sqlite_error)?;
        if input
            .saturating_add(output)
            .saturating_add(cache_read)
            .saturating_add(cache_write)
            == 0
        {
            continue;
        }
        let Some(timestamp) = iso_timestamp(seconds_float_to_ms(seen)) else {
            continue;
        };
        let identity = [
            session.as_str(),
            model.as_str(),
            provider.as_str(),
            base_url.as_str(),
            mode.as_str(),
            task.as_str(),
        ]
        .iter()
        .map(|part| key_segment(part))
        .collect::<Vec<_>>()
        .join("#");
        events.push(json!({
            "dedupeKey": format!("hermes#{identity}"),
            "tool": "hermes",
            "timestamp": timestamp,
            "model": model,
            "inputTokens": input,
            "outputTokens": output,
            "cacheCreationTokens": cache_write,
            "cacheReadTokens": cache_read,
            "thinkingTokens": reasoning,
            "sessionId": session,
            "projectPath": cwd.as_deref().and_then(basename),
            "source": source,
        }));
    }
    Ok(Some(Page {
        events,
        cursor: Cursor::Hermes,
        has_more: false,
    }))
}

fn read_zcode(
    db: &Connection,
    file: &SourceFile,
    previous: Option<&Cursor>,
) -> Result<Option<Page>, String> {
    if !table_exists(db, "model_usage") {
        return Ok(None);
    }
    let session_columns = table_columns(db, "session");
    let mut labels = ["directory", "path", "title"]
        .into_iter()
        .filter(|column| session_columns.iter().any(|name| name == column))
        .map(|column| format!("NULLIF(s.{column}, '')"))
        .collect::<Vec<_>>();
    let label = if labels.is_empty() || !session_columns.iter().any(|name| name == "id") {
        "NULL".to_owned()
    } else {
        labels.push("NULL".to_owned());
        format!(
            "(SELECT COALESCE({}) FROM session s WHERE s.id = m.session_id)",
            labels.join(", ")
        )
    };
    let source = file.key();
    let max_rowid = db
        .query_row(
            "SELECT COALESCE(MAX(rowid), 0) FROM model_usage",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(sqlite_error)?;
    let after = match previous {
        Some(Cursor::Zcode { rowid }) if *rowid <= max_rowid => *rowid,
        // Restart from the beginning when the database was rebuilt or truncated; gateway dedupeKey prevents duplicates
        Some(Cursor::Zcode { .. }) | None => 0,
        _ => 0,
    };
    let sql = format!(
        "SELECT m.rowid, m.session_id, m.logical_request_id, m.attempt_index, \
         m.model_id, m.completed_at, m.started_at, m.input_tokens, \
         m.cache_read_input_tokens, m.cache_creation_input_tokens, m.output_tokens, \
         m.reasoning_tokens, {label} FROM model_usage m WHERE m.rowid > ?1 \
         ORDER BY m.rowid LIMIT ?2"
    );
    let mut statement = db.prepare(&sql).map_err(sqlite_error)?;
    let rows = statement
        .query_map([after, PAGE_SIZE + 1], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?.unwrap_or(0),
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<i64>>(5)?
                    .or(row.get::<_, Option<i64>>(6)?),
                row.get::<_, Option<i64>>(7)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(8)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(9)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(10)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<i64>>(11)?.unwrap_or(0).max(0) as u64,
                row.get::<_, Option<String>>(12)?,
            ))
        })
        .map_err(sqlite_error)?;

    let mut events = Vec::new();
    let mut last_rowid = after;
    let mut row_count = 0i64;
    for row in rows {
        let (
            rowid,
            session,
            request,
            attempt,
            model,
            time,
            stored_input,
            cache_read,
            cache_write,
            output,
            reasoning,
            project,
        ) = row.map_err(sqlite_error)?;
        row_count += 1;
        if row_count > PAGE_SIZE {
            break;
        }
        last_rowid = rowid;
        let session = session
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("zcode-row{rowid}"));
        if stored_input
            .saturating_add(cache_read)
            .saturating_add(cache_write)
            .saturating_add(output)
            == 0
        {
            continue;
        }
        let Some(timestamp) = iso_timestamp(seconds_to_ms(time)) else {
            continue;
        };
        let dedupe_key = request
            .filter(|value| !value.is_empty())
            .map(|request| format!("{session}#{request}#{attempt}"));
        events.push(json!({
            "dedupeKey": dedupe_key,
            "tool": "zcode",
            "timestamp": timestamp,
            "model": model.filter(|value| !value.is_empty()),
            "inputTokens": stored_input.saturating_sub(cache_read),
            "outputTokens": output,
            "cacheCreationTokens": cache_write,
            "cacheReadTokens": cache_read,
            "thinkingTokens": reasoning.min(output),
            "sessionId": session,
            "projectPath": project.as_deref().and_then(basename),
            "source": source,
        }));
    }
    Ok(Some(Page {
        events,
        cursor: Cursor::Zcode {
            rowid: last_rowid.max(after),
        },
        has_more: row_count > PAGE_SIZE,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agnes_keeps_the_inclusive_prompt_when_cache_exceeds_it() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, working_dir TEXT);
             CREATE TABLE usage_ledger (
                id INTEGER PRIMARY KEY, session_id TEXT, created_timestamp INTEGER,
                model TEXT, input_tokens INTEGER, output_tokens INTEGER,
                cache_read_tokens INTEGER, cache_write_tokens INTEGER);
             INSERT INTO sessions VALUES ('session-1', '/workspace/project');
             INSERT INTO usage_ledger VALUES
                (1, 'session-1', 1700000000, 'model-a', 100, 10, 150, 0);",
        )
        .unwrap();
        let file = SourceFile {
            path: "sessions.db".into(),
            kind: FileKind::Sqlite,
            size: 0,
            mtime_ms: 0,
        };

        let page = read_agnes(&db, &file, None).unwrap().unwrap();
        assert_eq!(page.events.len(), 1);
        assert_eq!(page.events[0]["inputTokens"], 100);
        assert_eq!(page.events[0]["cacheReadTokens"], 150);
        assert_eq!(page.events[0]["dedupeKey"], "session-1#1");
        assert_eq!(page.events[0]["projectPath"], "project");
    }

    #[test]
    fn agnes_private_snapshot_reads_uncheckpointed_usage() {
        let dir = crate::shell::agent_usage::test_support::temp_dir("agnes-ledger-snapshot");
        let path = dir.join("sessions.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE usage_ledger (
                id INTEGER PRIMARY KEY, session_id TEXT, created_timestamp INTEGER,
                model TEXT, input_tokens INTEGER, output_tokens INTEGER,
                cache_read_tokens INTEGER, cache_write_tokens INTEGER);
             PRAGMA wal_checkpoint(TRUNCATE);
             INSERT INTO usage_ledger VALUES (1, 's1', 1700000000, 'm1', 12, 3, 0, 0);",
        )
        .unwrap();
        let file = SourceFile {
            path,
            kind: FileKind::Sqlite,
            size: 0,
            mtime_ms: 0,
        };
        let page = read_agnes_snapshot(&file, None).unwrap().unwrap();
        assert_eq!(page.events[0]["dedupeKey"], "s1#1");
        assert_eq!(page.events[0]["inputTokens"], 12);
    }

    #[test]
    fn hermes_preserves_the_full_source_slice_key_and_reasoning_count() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT);
             CREATE TABLE session_model_usage (
                session_id TEXT, model TEXT, billing_provider TEXT, billing_base_url TEXT,
                billing_mode TEXT, task TEXT, input_tokens INTEGER, output_tokens INTEGER,
                cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
                last_seen REAL);
             INSERT INTO sessions VALUES ('session-1', '/workspace/project');
             INSERT INTO session_model_usage VALUES
                ('session-1', 'model-a', 'provider', 'https://host/api/v4', 'mode', 'task',
                 10, 5, 2, 1, 9, 1700000000.456);",
        )
        .unwrap();

        let page = read_hermes(&db, "state.db").unwrap().unwrap();
        assert_eq!(page.events.len(), 1);
        assert_eq!(
            page.events[0]["dedupeKey"],
            "hermes#session-1#model-a#provider#https%3A//host/api/v4#mode#task"
        );
        assert_eq!(page.events[0]["timestamp"], "2023-11-14T22:13:20.456Z");
        assert_eq!(page.events[0]["thinkingTokens"], 9);
        assert_eq!(page.events[0]["projectPath"], "project");
    }

    #[test]
    fn zcode_database_keeps_the_source_identity_key() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE session(id TEXT, directory TEXT, path TEXT, title TEXT);
             INSERT INTO session VALUES ('session-1', '', '/work/project', 'title-1'),
                                        ('session-2', NULL, '', 'title-2');
             CREATE TABLE model_usage(
                session_id TEXT, logical_request_id TEXT, attempt_index INTEGER,
                model_id TEXT, completed_at INTEGER, started_at INTEGER,
                input_tokens INTEGER, cache_read_input_tokens INTEGER,
                cache_creation_input_tokens INTEGER, output_tokens INTEGER,
                reasoning_tokens INTEGER);
             INSERT INTO model_usage VALUES
                ('session-1','request-7',-2,'model-a',1700000000000,NULL,100,40,0,10,3),
                ('session-2',NULL,0,'model-b',1700000000000,NULL,5,0,0,1,0);",
        )
        .unwrap();
        let file = SourceFile {
            path: "zcode.db".into(),
            kind: FileKind::Sqlite,
            size: 0,
            mtime_ms: 0,
        };

        let page = read_zcode(&db, &file, None).unwrap().unwrap();
        assert_eq!(page.events[0]["dedupeKey"], "session-1#request-7#-2");
        assert!(page.events[1]["dedupeKey"].is_null());
        assert_eq!(page.events[0]["projectPath"], "project");
        assert_eq!(page.events[1]["projectPath"], "title-2");
        let directory = crate::shell::agent_usage::test_support::temp_dir("zcode-source-switch");
        let path = directory.join("model-io-sess_example.jsonl");
        let row = json!({
            "type": "model_io",
            "sessionId": "session-1",
            "requestId": "request-7",
            "attempt": -2,
            "completedAt": 1_700_000_000_000_i64,
            "response": {
                "providerMetadata": {
                    "provider": {"usage": {"prompt_tokens": 100, "cache_read_input_tokens": 40, "output_tokens": 10}}
                }
            }
        });
        let line = format!("{row}\n");
        std::fs::write(&path, &line).unwrap();
        let rollout = super::super::zcode_reader::read_file(&path, 0, line.len() as u64).unwrap();
        assert_eq!(rollout.events[0]["dedupeKey"], page.events[0]["dedupeKey"]);
        let resumed = read_zcode(&db, &file, Some(&Cursor::Zcode { rowid: 1 }))
            .unwrap()
            .unwrap();
        assert_eq!(resumed.events.len(), 1);
        assert_eq!(resumed.events[0]["sessionId"], "session-2");
        let reset = read_zcode(&db, &file, Some(&Cursor::Zcode { rowid: 3 }))
            .unwrap()
            .unwrap();
        assert_eq!(reset.events.len(), 2);
        assert_eq!(reset.cursor, Cursor::Zcode { rowid: 2 });
    }
}

fn table_exists(db: &Connection, name: &str) -> bool {
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1")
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
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .collect()
}

fn basename(path: &str) -> Option<String> {
    path.rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .map(str::to_owned)
}

fn key_segment(value: &str) -> String {
    value
        .replace('%', "%25")
        .replace('#', "%23")
        .replace(':', "%3A")
}

fn seconds_to_ms(value: Option<i64>) -> Option<i64> {
    let value = value.filter(|number| *number > 0)?;
    Some(if value < 10_000_000_000 {
        value.saturating_mul(1000)
    } else {
        value
    })
}

fn seconds_float_to_ms(value: f64) -> Option<i64> {
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    let millis = value * 1000.0;
    (millis <= i64::MAX as f64).then_some(millis as i64)
}

fn iso_timestamp(value: Option<i64>) -> Option<String> {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(value?)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

fn sqlite_error(error: rusqlite::Error) -> String {
    format!("could not read local usage database: {error}")
}
