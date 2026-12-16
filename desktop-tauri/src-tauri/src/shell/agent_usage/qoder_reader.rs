use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::TimeZone as _;
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};

use super::source_registry::{FileKind, SourceFile};

const PAGE_SIZE: i64 = 2_000;
pub(super) const MAX_BATCHES_PER_PASS: usize = 200;

pub(super) struct Page {
    pub events: Vec<Value>,
    pub rowid: u64,
    pub has_more: bool,
}

pub(super) fn discover(tool: &str) -> Vec<SourceFile> {
    let cn = tool == "qoder_cn";
    let ide_home_name = if cn { "QODER_CN_HOME" } else { "QODER_HOME" };
    let ide_home = std::env::var_os(ide_home_name);
    let home = dirs::home_dir();
    let config = dirs::config_dir().or_else(|| home.as_deref().map(|path| path.join(".config")));
    let Some(path) = locate_database(cn, ide_home.as_deref(), home.as_deref(), config.as_deref())
    else {
        return Vec::new();
    };
    let Ok(metadata) = std::fs::metadata(&path) else {
        return Vec::new();
    };
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
        .unwrap_or(0);
    vec![SourceFile {
        path,
        kind: FileKind::Sqlite,
        size: metadata.len(),
        mtime_ms,
    }
    .with_wal_activity()]
}

fn locate_database(
    cn: bool,
    ide_home: Option<&OsStr>,
    home: Option<&Path>,
    config: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(root) = ide_home.filter(|value| !value.is_empty()) {
        return cache_database_in(&PathBuf::from(root));
    }

    let config = config
        .map(Path::to_path_buf)
        .or_else(|| home.map(|path| path.join(".config")))?;
    let names: &[&str] = if cn {
        &["QoderCN", "Qoder CN", "Qoder CN IDE"]
    } else {
        &["Qoder"]
    };
    names
        .iter()
        .find_map(|name| cache_database_in(&config.join(name)))
}

fn cache_database_in(root: &Path) -> Option<PathBuf> {
    [
        root.join("SharedClientCache/cache/db/local.db"),
        root.join("cache/db/local.db"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

pub(super) fn read_page(
    tool: &str,
    path: &Path,
    after_rowid: u64,
    fallback_ms: i64,
) -> Result<Option<Page>, String> {
    read_page_with(tool, path, after_rowid, fallback_ms, PAGE_SIZE)
}

fn read_page_with(
    tool: &str,
    path: &Path,
    after_rowid: u64,
    fallback_ms: i64,
    page_size: i64,
) -> Result<Option<Page>, String> {
    let db = open_readonly(path)?;
    if !has_table(&db, "chat_message") {
        return Ok(None);
    }
    let required = [
        "id",
        "session_id",
        "request_id",
        "role",
        "token_info",
        "model_info",
        "gmt_create",
    ];
    let columns = table_columns(&db, "chat_message");
    if required
        .iter()
        .any(|column| !columns.iter().any(|found| found == column))
    {
        return Ok(None);
    }

    let max_rowid = db
        .query_row(
            "SELECT COALESCE(MAX(rowid), 0) FROM chat_message",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(sqlite_error)?;
    let after = i64::try_from(after_rowid)
        .unwrap_or(i64::MAX)
        .min(max_rowid)
        .max(0);
    let sql = "SELECT rowid, id, session_id, request_id, role, token_info, model_info, gmt_create \
               FROM chat_message WHERE rowid > ?1 ORDER BY rowid LIMIT ?2";
    let mut statement = db.prepare(sql).map_err(sqlite_error)?;
    let rows = statement
        .query_map([after, page_size + 1], |row| {
            Ok(Row {
                rowid: row.get(0)?,
                message: row
                    .get::<_, Option<String>>(1)?
                    .filter(|value| !value.is_empty()),
                session: row
                    .get::<_, Option<String>>(2)?
                    .filter(|value| !value.is_empty()),
                request: row
                    .get::<_, Option<String>>(3)?
                    .filter(|value| !value.is_empty()),
                role: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                token_info: row.get::<_, Option<String>>(5).unwrap_or(None),
                model_info: row.get::<_, Option<String>>(6).unwrap_or(None),
                created_at: row.get::<_, Option<SqlValue>>(7).unwrap_or(None),
            })
        })
        .map_err(sqlite_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sqlite_error)?;
    let has_more = rows.len() > page_size as usize;
    if rows.is_empty() {
        return Ok(Some(Page {
            events: Vec::new(),
            rowid: u64::try_from(after).unwrap_or(0),
            has_more: false,
        }));
    }
    let projects = session_projects(&db);
    let mut requests_seen = HashSet::new();
    let mut request_has_prior = HashMap::new();
    let mut events = Vec::new();
    let mut last_rowid = after;

    for row in rows.into_iter().take(page_size as usize) {
        last_rowid = last_rowid.max(row.rowid);
        if row.role != "assistant" {
            continue;
        }
        let Some(raw) = row.token_info.as_deref().map(str::trim) else {
            continue;
        };
        if raw.is_empty() || raw == "{}" {
            continue;
        }
        let Ok(usage) = serde_json::from_str::<Value>(raw) else {
            continue;
        };
        let Some(usage) = usage.as_object() else {
            continue;
        };
        let prompt = count(usage.get("prompt_tokens"));
        let cached = count(usage.get("cached_tokens")).min(prompt);
        let output = count(usage.get("completion_tokens"));
        if prompt + output == 0.0 {
            continue;
        }

        let message = row.message.unwrap_or_else(|| format!("row{}", row.rowid));
        let session = row
            .session
            .clone()
            .or_else(|| row.request.clone())
            .unwrap_or_else(|| format!("qoder-cache-row{}", row.rowid));
        let request = row.request.unwrap_or_default();
        let dedupe_key = if request.is_empty() {
            format!("{tool}#{message}")
        } else {
            let had_prior = if let Some(value) = request_has_prior.get(&request) {
                *value
            } else {
                let value = has_prior_billable_request(&db, &request, row.rowid)?;
                request_has_prior.insert(request.clone(), value);
                value
            };
            let first_in_page = requests_seen.insert(request.clone());
            if !had_prior && first_in_page {
                format!("{tool}#{request}")
            } else {
                format!("{tool}#{request}#{message}")
            }
        };
        let timestamp_ms = row
            .created_at
            .as_ref()
            .and_then(timestamp_ms)
            .unwrap_or(fallback_ms);
        let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(timestamp_ms)
            .or_else(|| chrono::DateTime::<chrono::Utc>::from_timestamp_millis(0))
            .expect("the Unix epoch is a valid fallback")
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let model = row
            .model_info
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .and_then(|value| {
                value
                    .get("model_key")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned)
            });
        let project = row
            .session
            .as_ref()
            .and_then(|session| projects.get(session))
            .cloned();
        events.push(json!({
            "dedupeKey": dedupe_key,
            "tool": tool,
            "timestamp": timestamp,
            "model": model,
            "inputTokens": (prompt - cached).max(0.0),
            "outputTokens": output,
            "cacheCreationTokens": 0,
            "cacheReadTokens": cached,
            "thinkingTokens": 0,
            "sessionId": session,
            "projectPath": project,
        }));
    }

    Ok(Some(Page {
        events,
        rowid: u64::try_from(last_rowid.max(after)).unwrap_or(0),
        has_more,
    }))
}

pub(super) fn has_rows_after(path: &Path, after_rowid: u64) -> Result<bool, String> {
    let db = open_readonly(path)?;
    if !has_table(&db, "chat_message") {
        return Ok(false);
    }
    let max_rowid = db
        .query_row(
            "SELECT COALESCE(MAX(rowid), 0) FROM chat_message",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(sqlite_error)?;
    Ok(i64::try_from(after_rowid).unwrap_or(i64::MAX) < max_rowid)
}

fn open_readonly(path: &Path) -> Result<Connection, String> {
    let attempts = [
        ("mode=ro&nolock=1", OpenFlags::SQLITE_OPEN_READ_ONLY, false),
        ("mode=ro", OpenFlags::SQLITE_OPEN_READ_ONLY, false),
        ("mode=rw", OpenFlags::SQLITE_OPEN_READ_WRITE, true),
    ];
    let mut last_error = "could not open the local quota database".to_owned();
    for (mode, access, fence_writes) in attempts {
        let uri = format!("file:{}?{mode}", encode_uri_path(path));
        let opened = Connection::open_with_flags(
            uri,
            OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX | access,
        );
        let db = match opened {
            Ok(db) => db,
            Err(error) => {
                last_error = error.to_string();
                continue;
            }
        };
        if fence_writes {
            if let Err(error) = db.execute_batch("PRAGMA query_only = 1;") {
                last_error = error.to_string();
                continue;
            }
        }
        let _ = db.busy_timeout(std::time::Duration::from_millis(1500));
        match db.query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_message LIMIT 1)",
            [],
            |row| row.get::<_, i64>(0),
        ) {
            Ok(_) => return Ok(db),
            Err(error) => last_error = error.to_string(),
        }
    }
    Err(last_error)
}

fn encode_uri_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut encoded = String::with_capacity(raw.len() + 8);
    for byte in raw.as_bytes() {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'.' | b'/' | b'-' | b'_' => {
                encoded.push(*byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

#[derive(Debug)]
struct Row {
    rowid: i64,
    message: Option<String>,
    session: Option<String>,
    request: Option<String>,
    role: String,
    token_info: Option<String>,
    model_info: Option<String>,
    created_at: Option<SqlValue>,
}

fn has_prior_billable_request(
    db: &Connection,
    request: &str,
    before_rowid: i64,
) -> Result<bool, String> {
    let mut statement = db
        .prepare(
            "SELECT token_info FROM chat_message WHERE request_id = ?1 AND role = 'assistant' \
             AND rowid < ?2 AND token_info IS NOT NULL AND trim(CAST(token_info AS TEXT)) NOT IN ('', '{}') \
             ORDER BY rowid",
        )
        .map_err(sqlite_error)?;
    let mut rows = statement
        .query(rusqlite::params![request, before_rowid])
        .map_err(sqlite_error)?;
    while let Some(row) = rows.next().map_err(sqlite_error)? {
        let raw = row.get::<_, Option<String>>(0).unwrap_or(None);
        let Some(usage) = raw
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .and_then(|value| value.as_object().cloned())
        else {
            continue;
        };
        if count(usage.get("prompt_tokens")) + count(usage.get("completion_tokens")) > 0.0 {
            return Ok(true);
        }
    }
    Ok(false)
}

fn session_projects(db: &Connection) -> HashMap<String, String> {
    if !has_table(db, "chat_session") {
        return HashMap::new();
    }
    let columns = table_columns(db, "chat_session");
    if !columns.iter().any(|column| column == "session_id") {
        return HashMap::new();
    }
    let project = if columns.iter().any(|column| column == "project_uri")
        && columns.iter().any(|column| column == "project_name")
    {
        "COALESCE(NULLIF(project_uri, ''), NULLIF(project_name, ''))"
    } else if columns.iter().any(|column| column == "project_uri") {
        "NULLIF(project_uri, '')"
    } else if columns.iter().any(|column| column == "project_name") {
        "NULLIF(project_name, '')"
    } else {
        return HashMap::new();
    };
    let sql =
        format!("SELECT session_id, {project} FROM chat_session WHERE session_id IS NOT NULL");
    let Ok(mut statement) = db.prepare(&sql) else {
        return HashMap::new();
    };
    let Ok(rows) = statement.query_map([], |row| {
        Ok((
            row.get::<_, Option<String>>(0)?,
            row.get::<_, Option<String>>(1)?,
        ))
    }) else {
        return HashMap::new();
    };
    rows.flatten()
        .filter_map(|(session, project)| Some((session?, project?)))
        .collect()
}

fn has_table(db: &Connection, table: &str) -> bool {
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1")
        .and_then(|mut statement| statement.query_row([table], |_| Ok(())).optional())
        .unwrap_or(None)
        .is_some()
}

fn table_columns(db: &Connection, table: &str) -> Vec<String> {
    let Ok(mut statement) = db.prepare(&format!("PRAGMA table_info(\"{table}\")")) else {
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

fn count(value: Option<&Value>) -> f64 {
    value
        .and_then(|value| {
            value.as_f64().or_else(|| {
                value
                    .as_str()
                    .and_then(|text| text.trim().parse::<f64>().ok())
            })
        })
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(0.0)
}

fn timestamp_ms(value: &SqlValue) -> Option<i64> {
    match value {
        SqlValue::Integer(value) => numeric_timestamp(*value as f64),
        SqlValue::Real(value) => numeric_timestamp(*value),
        SqlValue::Text(value) => text_timestamp(value),
        SqlValue::Null | SqlValue::Blob(_) => None,
    }
}

fn numeric_timestamp(value: f64) -> Option<i64> {
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    Some(if value < 1e12 {
        (value * 1000.0) as i64
    } else {
        value as i64
    })
}

fn text_timestamp(value: &str) -> Option<i64> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    if let Ok(date) = chrono::DateTime::parse_from_rfc3339(value) {
        return Some(date.timestamp_millis());
    }
    if let Ok(date) = chrono::NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f") {
        return chrono::Local
            .from_local_datetime(&date)
            .single()
            .map(|date| date.timestamp_millis());
    }
    let value = value.parse::<i64>().ok()?;
    Some(if value < 10_000_000_000 {
        value.saturating_mul(1000)
    } else {
        value
    })
}

fn sqlite_error(error: rusqlite::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "orlaya-qoder-reader-{}-{}",
                std::process::id(),
                NEXT_DIR.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> (TempDir, PathBuf) {
        let dir = TempDir::new();
        let path = dir.0.join("local.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE chat_session(session_id TEXT, project_uri TEXT, project_name TEXT);
             CREATE TABLE chat_message(
                 id TEXT PRIMARY KEY, session_id TEXT, request_id TEXT, role TEXT,
                 token_info TEXT, model_info TEXT, gmt_create);
             INSERT INTO chat_session VALUES ('s1', '/workspace/orlaya', 'Orlaya');",
        )
        .unwrap();
        drop(db);
        (dir, path)
    }

    fn insert(
        path: &Path,
        id: &str,
        request: &str,
        token_info: &str,
        model_info: &str,
        timestamp: i64,
    ) {
        let db = Connection::open(path).unwrap();
        db.execute(
            "INSERT INTO chat_message(id, session_id, request_id, role, token_info, model_info, gmt_create)
             VALUES (?1, 's1', ?2, 'assistant', ?3, ?4, ?5)",
            params![id, request, token_info, model_info, timestamp],
        )
        .unwrap();
    }

    #[test]
    fn maps_qoder_cache_inclusive_input_and_preserves_attribution() {
        let (_dir, path) = fixture();
        insert(
            &path,
            "m1",
            "req1",
            r#"{"prompt_tokens":100,"cached_tokens":60,"completion_tokens":10,"max_input_tokens":200000}"#,
            r#"{"model_key":"  qfmodel  "}"#,
            1_790_000_000_123,
        );
        let page = read_page_with("qoder", &path, 0, 0, 10).unwrap().unwrap();
        assert_eq!(page.events.len(), 1);
        let event = &page.events[0];
        assert_eq!(event["dedupeKey"], "qoder#req1");
        assert_eq!(event["model"], "qfmodel");
        assert_eq!(event["sessionId"], "s1");
        assert_eq!(event["projectPath"], "/workspace/orlaya");
        assert_eq!(event["inputTokens"], 40.0);
        assert_eq!(event["cacheReadTokens"], 60.0);
        assert_eq!(event["outputTokens"], 10.0);
        assert_eq!(event["timestamp"], "2026-09-21T14:13:20.123Z");
        assert_eq!(page.rowid, 1);
        assert!(!page.has_more);
    }

    #[test]
    fn readonly_open_supports_delete_and_wal_journals_without_writes() {
        let (_dir, base) = fixture();
        for mode in ["DELETE", "WAL"] {
            let path = base.with_file_name(format!("{mode} journal.db"));
            let writer = Connection::open(&path).unwrap();
            writer
                .execute_batch(&format!("PRAGMA journal_mode={mode};"))
                .unwrap();
            writer
                .execute_batch("CREATE TABLE chat_message(id TEXT PRIMARY KEY);")
                .unwrap();
            writer
                .execute("INSERT INTO chat_message VALUES ('row-1')", [])
                .unwrap();

            let reader = open_readonly(&path).unwrap();
            assert_eq!(
                reader
                    .query_row("SELECT count(*) FROM chat_message", [], |row| row
                        .get::<_, i64>(0))
                    .unwrap_or_else(|error| panic!("{mode}: {error}")),
                1
            );
            assert!(reader.execute("DELETE FROM chat_message", []).is_err());
        }
    }

    #[test]
    fn timestamp_preserves_legacy_sqlite_and_text_dialects() {
        assert_eq!(
            timestamp_ms(&SqlValue::Integer(17_000_000_000)),
            Some(17_000_000_000_000)
        );
        assert_eq!(
            timestamp_ms(&SqlValue::Real(1_790_000_000.25)),
            Some(1_790_000_000_250)
        );
        assert_eq!(
            timestamp_ms(&SqlValue::Real(17_000_000_000.75)),
            Some(17_000_000_000_750)
        );
        assert_eq!(timestamp_ms(&SqlValue::Integer(-1)), None);
        assert_eq!(timestamp_ms(&SqlValue::Real(f64::NAN)), None);
        assert_eq!(timestamp_ms(&SqlValue::Text(" -1 ".into())), Some(-1000));
        assert_eq!(
            timestamp_ms(&SqlValue::Text(" 2026-09-04T04:43:44.442 ".into())),
            chrono::NaiveDateTime::parse_from_str(
                "2026-09-04T04:43:44.442",
                "%Y-%m-%dT%H:%M:%S%.f"
            )
            .ok()
            .and_then(|date| chrono::Local.from_local_datetime(&date).single())
            .map(|date| date.timestamp_millis())
        );
    }

    #[test]
    fn paginates_without_losing_request_identity_or_cn_scope() {
        let (_dir, path) = fixture();
        let valid = r#"{"prompt_tokens":10,"cached_tokens":2,"completion_tokens":3}"#;
        for (id, request) in [
            ("m1", "req1"),
            ("m2", "req1"),
            ("m3", "req1"),
            ("m4", "req2"),
        ] {
            insert(&path, id, request, valid, "{}", 1_790_000_000_000);
        }
        let first = read_page_with("qoder", &path, 0, 0, 2).unwrap().unwrap();
        assert_eq!(first.events.len(), 2);
        assert_eq!(first.events[0]["dedupeKey"], "qoder#req1");
        assert_eq!(first.events[1]["dedupeKey"], "qoder#req1#m2");
        assert_eq!(first.rowid, 2);
        assert!(first.has_more);
        assert!(has_rows_after(&path, first.rowid).unwrap());

        let second = read_page_with("qoder_cn", &path, first.rowid, 0, 2)
            .unwrap()
            .unwrap();
        assert_eq!(second.events[0]["dedupeKey"], "qoder_cn#req1#m3");
        assert_eq!(second.events[1]["dedupeKey"], "qoder_cn#req2");
        assert_eq!(second.rowid, 4);
        assert!(!second.has_more);
        assert!(!has_rows_after(&path, second.rowid).unwrap());
    }

    #[test]
    fn env_home_is_an_exclusive_database_override() {
        let (_dir, path) = fixture();
        let root = path.parent().unwrap();
        let direct = root.join("cache/db/local.db");
        std::fs::create_dir_all(direct.parent().unwrap()).unwrap();
        std::fs::copy(&path, &direct).unwrap();
        assert_eq!(
            locate_database(false, Some(root.as_os_str()), None, None),
            Some(direct)
        );
        let missing = root.join("missing");
        assert_eq!(
            locate_database(false, Some(missing.as_os_str()), None, Some(root)),
            None,
            "a configured location does not fall through to another account"
        );
    }
}
