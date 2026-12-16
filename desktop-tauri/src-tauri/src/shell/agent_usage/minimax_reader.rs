use super::kimi_reader::amount;
use chrono::TimeZone as _;
use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, BufReader, Read};
use std::path::Path;

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn context(path: &Path) -> Option<(String, Option<String>)> {
    let dir = path.parent()?;
    let session = session_from_metadata(dir)
        .or_else(|| dir.file_name().map(|v| v.to_string_lossy().into_owned()))?;
    let parts: Vec<_> = path.components().collect();
    let at = parts
        .windows(2)
        .rposition(|p| p[0].as_os_str() == "v2" && p[1].as_os_str() == "sessions")?;
    let root: std::path::PathBuf = parts[..at].iter().collect();
    let workspace = rusqlite::Connection::open_with_flags(
        root.join("v2/sqlite/runtime-state.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .ok()
    .and_then(|db| {
        db.query_row("SELECT workspace_dir FROM local_runtime_sessions WHERE session_id=?1 AND workspace_dir IS NOT NULL AND workspace_dir<>'' LIMIT 1", [&session], |row| row.get(0)).ok()
    });
    Some((session, workspace))
}

fn session_from_metadata(dir: &Path) -> Option<String> {
    ["manifest.json", "history-catalog.json"]
        .iter()
        .find_map(|name| {
            let bytes = std::fs::read(dir.join(name)).ok()?;
            let data: Value = serde_json::from_slice(&bytes).ok()?;
            text(&data, "sessionId").map(str::to_owned)
        })
}

fn parse(
    raw: &str,
    path: &Path,
    session: &str,
    workspace: Option<&str>,
    ordinal: usize,
    fallback_ms: i64,
) -> Option<Value> {
    let row: Value = serde_json::from_str(raw).ok()?;
    let message = row.get("message")?;
    if message.get("role").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    let usage = message.get("usage")?;
    let input = amount(usage, "input");
    let output = amount(usage, "output");
    let read = amount(usage, "cacheRead");
    let write = amount(usage, "cacheWrite");
    let reasoning = amount(usage, "reasoning");
    if input == 0 && output == 0 && read == 0 && write == 0 {
        return None;
    }
    let model = text(message, "model");
    let when = timestamp(message.get("timestamp")).filter(|n| *n > 0);
    let key = if let Some(id) = text(&row, "message_id") {
        format!("minimaxcode#{id}")
    } else if let Some(time) = when {
        format!(
            "minimaxcode#{session}#{}#{time}#{}#{input}#{write}#{read}#{output}",
            text(&row, "turn_id").unwrap_or("-"),
            model.unwrap_or("-")
        )
    } else {
        format!("minimaxcode#{session}#{}#{ordinal}", path.display())
    };
    let time =
        chrono::DateTime::<chrono::Utc>::from_timestamp_millis(when.unwrap_or(fallback_ms).max(0))?;
    Some(
        json!({"dedupeKey":key,"tool":"minimaxcode","timestamp":time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),"model":model,"inputTokens":input,"outputTokens":output,"cacheReadTokens":read,"cacheCreationTokens":write,"thinkingTokens":reasoning,"sessionId":session,"projectPath":workspace}),
    )
}

fn timestamp(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    if let Some(text) = value.as_str() {
        let text = text.trim();
        if let Ok(date) = chrono::DateTime::parse_from_rfc3339(text) {
            return Some(date.timestamp_millis());
        }
        if let Ok(date) = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f") {
            return chrono::Local
                .from_local_datetime(&date)
                .single()
                .map(|date| date.timestamp_millis());
        }
        let value = text.parse::<i64>().ok()?;
        return Some(if value < 10_000_000_000 {
            value.saturating_mul(1000)
        } else {
            value
        });
    }
    let value = value.as_f64()?.floor();
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    let value = value as i64;
    Some(if value < 100_000_000_000 {
        value.saturating_mul(1000)
    } else {
        value
    })
}

pub(super) fn read_file(path: &Path, mtime_ms: i64) -> io::Result<Vec<Value>> {
    let (session, workspace) = context(path)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "session context unavailable"))?;
    let file = File::open(path)?;
    let metadata = file.metadata()?;
    let mut reader = BufReader::new(file.take(metadata.len()));
    let mut rows = Vec::new();
    let mut ordinal = 0usize;
    loop {
        let mut bytes = Vec::new();
        let n = super::codex_reader::read_complete_line(&mut reader, &mut bytes)?;
        if n == 0 || bytes.last() != Some(&b'\n') {
            break;
        }
        if let Ok(line) = std::str::from_utf8(&bytes) {
            if let Some(row) = parse(
                line,
                path,
                &session,
                workspace.as_deref(),
                ordinal,
                mtime_ms,
            ) {
                rows.push(row);
            }
        }
        ordinal = ordinal.saturating_add(1);
    }
    let file = reader.into_inner().into_inner();
    let after = file.metadata()?;
    let current = std::fs::metadata(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.dev() != current.dev() || metadata.ino() != current.ino() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "session log was replaced",
            ));
        }
    }
    if after.len() < metadata.len() || current.len() < metadata.len() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "session log was truncated",
        ));
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_preserves_distinct_legacy_string_and_number_boundaries() {
        assert_eq!(
            timestamp(Some(&json!(17_000_000_000_i64))),
            Some(17_000_000_000_000)
        );
        assert_eq!(timestamp(Some(&json!("17000000000"))), Some(17_000_000_000));
        assert_eq!(timestamp(Some(&json!("1700000000.25"))), None);
        assert_eq!(timestamp(Some(&json!("-1"))), Some(-1000));
        assert_eq!(timestamp(Some(&json!(-1))), None);
        let local = chrono::NaiveDateTime::parse_from_str(
            "2026-09-04T04:43:44.442",
            "%Y-%m-%dT%H:%M:%S%.f",
        )
        .unwrap();
        let expected = chrono::Local
            .from_local_datetime(&local)
            .single()
            .unwrap()
            .timestamp_millis();
        assert_eq!(
            timestamp(Some(&json!("2026-09-04T04:43:44.442"))),
            Some(expected)
        );
    }
    #[test]
    fn maps_usage_and_uses_existing_message_identity() {
        let row = r#"{"message_id":"m1","message":{"role":"assistant","model":"model","timestamp":1700000000,"usage":{"input":4,"output":7,"cacheRead":8,"cacheWrite":2,"reasoning":3}}}"#;
        let event = parse(row, Path::new("/x"), "s", Some("/w"), 0, 0).unwrap();
        assert_eq!(event["dedupeKey"], "minimaxcode#m1");
        assert_eq!(event["outputTokens"], 7);
        assert_eq!(event["thinkingTokens"], 3);
        assert_eq!(event["cacheReadTokens"], 8);
    }

    #[test]
    fn reads_session_identity_from_large_metadata_files() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("minimax-large-metadata");
        let raw = format!(
            "{{\"sessionId\":\"session-1\",\"padding\":\"{}\"}}",
            "x".repeat(1024 * 1024 + 1)
        );
        std::fs::write(directory.path().join("manifest.json"), raw).unwrap();

        assert_eq!(
            session_from_metadata(directory.path()).as_deref(),
            Some("session-1")
        );
    }

    #[test]
    fn still_emits_usage_when_workspace_database_is_missing() {
        let directory =
            crate::shell::agent_usage::test_support::temp_dir("minimax-no-workspace-db");
        let path = directory
            .path()
            .join("home/v2/sessions/session-1/messages.jsonl");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            r#"{"message_id":"message-1","message":{"role":"assistant","timestamp":1700000000000,"usage":{"input":4,"output":2}}}
"#,
        )
        .unwrap();

        let events = read_file(&path, 1_700_000_000_000).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["sessionId"], "session-1");
        assert!(events[0]["projectPath"].is_null());
    }

    #[test]
    fn role_matching_keeps_the_legacy_exact_value_rule() {
        let row =
            r#"{"message_id":"message-1","message":{"role":" assistant ","usage":{"input":4}}}"#;
        assert!(parse(row, Path::new("/x"), "s", Some("/w"), 0, 0).is_none());
    }
}
