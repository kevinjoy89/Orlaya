use std::fs::File;
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub(super) fn amount(value: &Value, key: &str) -> u64 {
    value
        .get(key)
        .and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str()?.trim().parse().ok())
        })
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| n.round() as u64)
        .unwrap_or(0)
}

pub(super) fn timestamp(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    let n = value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())?
        .floor();
    if !n.is_finite() || n <= 0.0 {
        return None;
    }
    let n = n as i64;
    Some(if n < 100_000_000_000 {
        n.saturating_mul(1000)
    } else {
        n
    })
}

fn session_parts(path: &Path) -> Option<(String, String, std::path::PathBuf)> {
    let parts: Vec<_> = path.components().collect();
    let at = parts
        .iter()
        .rposition(|part| part.as_os_str() == "sessions")?;
    let root: std::path::PathBuf = parts[..at].iter().collect();
    let path_dir = path.parent()?;
    let name = |path: Option<&Path>| {
        path.and_then(Path::file_name)
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    let (workspace, session) = match (parts.get(at + 1), parts.get(at + 2)) {
        (Some(workspace), Some(session)) if at + 2 < parts.len() - 1 => (
            workspace.as_os_str().to_string_lossy().into_owned(),
            session.as_os_str().to_string_lossy().into_owned(),
        ),
        // The previous reader derived these two labels from the file's parent
        // directories even when a log did not follow a recognized session layout.
        _ => (name(path_dir.parent()), name(Some(path_dir))),
    };
    Some((workspace, session, root))
}

fn project(root: &Path, workspace: &str) -> Option<String> {
    let mut files = super::source_registry::kimicode_workspaces_files();
    let local = root.join("workspaces.json");
    if !files.contains(&local) {
        files.push(local);
    }
    project_from_files(&files, workspace)
}

fn project_from_files(files: &[PathBuf], workspace: &str) -> Option<String> {
    files.iter().find_map(|path| {
        let raw = std::fs::read(path).ok()?;
        let data: Value = serde_json::from_slice(&raw).ok()?;
        text(data.get("workspaces")?.get(workspace)?, "root").map(str::to_owned)
    })
}

fn parse(
    raw: &str,
    path: &Path,
    session: &str,
    project: Option<&str>,
    ordinal: usize,
    mtime_ms: i64,
) -> Option<Value> {
    let row: Value = serde_json::from_str(raw).ok()?;
    let (usage, model, who, id, when, fields) = if text(&row, "type") == Some("usage.record") {
        (
            row.get("usage")?,
            text(&row, "model"),
            text(&row, "agentId"),
            None,
            timestamp(row.get("time")),
            [
                "inputOther",
                "output",
                "inputCacheRead",
                "inputCacheCreation",
            ],
        )
    } else {
        let message = row.get("message")?;
        if text(message, "type") != Some("StatusUpdate") {
            return None;
        }
        let payload = message.get("payload")?;
        (
            payload.get("token_usage")?,
            text(payload, "model"),
            text(payload, "agent_id"),
            text(payload, "message_id"),
            timestamp(row.get("timestamp")),
            [
                "input_other",
                "output",
                "input_cache_read",
                "input_cache_creation",
            ],
        )
    };
    let input = amount(usage, fields[0]);
    let output = amount(usage, fields[1]);
    let read = amount(usage, fields[2]);
    let write = amount(usage, fields[3]);
    if input == 0 && output == 0 && read == 0 && write == 0 {
        return None;
    }
    let model = model.map(|value| value.strip_prefix("kimi-code/").unwrap_or(value));
    let key = if let Some(id) = id {
        format!("kimicode#{id}")
    } else if let Some(time) = when.filter(|n| *n > 0) {
        format!(
            "kimicode#{}#{time}#{}",
            who.unwrap_or(""),
            model.unwrap_or("-")
        )
    } else {
        format!(
            "kimicode#{}#{}#{session}#{ordinal}",
            who.unwrap_or(""),
            path.to_string_lossy()
        )
    };
    let stamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(
        when.filter(|n| *n > 0).unwrap_or(mtime_ms).max(0),
    )?;
    Some(
        json!({"dedupeKey":key,"tool":"kimicode","timestamp":stamp.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),"model":model,"inputTokens":input,"outputTokens":output,"cacheReadTokens":read,"cacheCreationTokens":write,"thinkingTokens":0,"sessionId":session,"projectPath":project}),
    )
}

pub(super) fn read_file(path: &Path, mtime_ms: i64) -> io::Result<Vec<Value>> {
    let (workspace, session, root) = session_parts(path)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "unrecognized session path"))?;
    let project = project(&root, &workspace);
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
            if let Some(row) = parse(line, path, &session, project.as_deref(), ordinal, mtime_ms) {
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
    fn timestamps_keep_the_numeric_wire_dialect() {
        assert_eq!(
            timestamp(Some(&json!(17_000_000_000_i64))),
            Some(17_000_000_000_000)
        );
        assert_eq!(
            timestamp(Some(&json!("17000000000"))),
            Some(17_000_000_000_000)
        );
        assert_eq!(
            timestamp(Some(&json!("1700000000.75"))),
            Some(1_700_000_000_000)
        );
        assert_eq!(timestamp(Some(&json!("2026-09-04T04:43:44.442Z"))), None);
        assert_eq!(timestamp(Some(&json!("-1"))), None);
        assert_eq!(
            timestamp(Some(&json!(" 17000000000 "))),
            Some(17_000_000_000_000)
        );
        assert_eq!(amount(&json!({"tokens":" 12.5 "}), "tokens"), 13);
    }

    #[test]
    fn reads_current_and_legacy_usage_with_compatible_keys() {
        let path = Path::new("/home/test/sessions/ws/sess/agents/main/wire.jsonl");
        let current = r#"{"type":"usage.record","agentId":"main","model":"kimi","time":1700000000000,"usage":{"inputOther":10,"output":5,"inputCacheRead":20,"inputCacheCreation":3}}"#;
        let row = parse(current, path, "sess", Some("/project"), 0, 0).unwrap();
        assert_eq!(row["dedupeKey"], "kimicode#main#1700000000000#kimi");
        assert_eq!(row["inputTokens"], 10);
        assert_eq!(row["cacheReadTokens"], 20);
        let old = r#"{"timestamp":1700000000,"message":{"type":"StatusUpdate","payload":{"message_id":"id1","token_usage":{"input_other":4,"output":2}}}}"#;
        assert_eq!(
            parse(old, path, "sess", None, 1, 0).unwrap()["dedupeKey"],
            "kimicode#id1"
        );
        assert!(parse("{}", path, "sess", None, 0, 0).is_none());
        assert_eq!(session_parts(path).unwrap().1, "sess");
    }

    #[test]
    fn shallow_wire_paths_keep_the_legacy_directory_fallback() {
        assert_eq!(
            session_parts(Path::new("/home/.kimi/sessions/wire.jsonl")),
            Some((
                ".kimi".into(),
                "sessions".into(),
                PathBuf::from("/home/.kimi")
            ))
        );
        assert_eq!(
            session_parts(Path::new("/home/.kimi/sessions/group/wire.jsonl")),
            Some((
                "sessions".into(),
                "group".into(),
                PathBuf::from("/home/.kimi")
            ))
        );
    }

    #[test]
    fn resolves_project_from_a_large_workspace_index() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("kimi-large-index");
        let raw = format!(
            "{{\"workspaces\":{{\"workspace\":{{\"root\":\"/project\"}}}},\"padding\":\"{}\"}}",
            "x".repeat(4 * 1024 * 1024 + 1)
        );
        std::fs::write(directory.path().join("workspaces.json"), raw).unwrap();

        assert_eq!(
            project(directory.path(), "workspace"),
            Some("/project".to_owned())
        );
    }

    #[test]
    fn workspace_ids_merge_across_homes_and_the_first_match_wins() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("kimi-workspace-homes");
        let first = directory.path().join("cli-workspaces.json");
        let second = directory.path().join("desktop-workspaces.json");
        std::fs::write(
            &first,
            r#"{"workspaces":{"wd_cli":{"root":"/home/cli-proj"}}}"#,
        )
        .unwrap();
        std::fs::write(
            &second,
            r#"{"workspaces":{"wd_desktop":{"root":"/home/desktop-proj"},"wd_cli":{"root":"/home/shadowed"}}}"#,
        )
        .unwrap();

        let files = vec![first, second];
        assert_eq!(
            project_from_files(&files, "wd_desktop").as_deref(),
            Some("/home/desktop-proj")
        );
        assert_eq!(
            project_from_files(&files, "wd_cli").as_deref(),
            Some("/home/cli-proj")
        );
    }

    #[test]
    fn keeps_usage_when_workspace_metadata_is_missing() {
        let directory =
            crate::shell::agent_usage::test_support::temp_dir("kimi-missing-workspaces");
        let wire = directory
            .path()
            .join("sessions/workspace/session/agents/main/wire.jsonl");
        std::fs::create_dir_all(wire.parent().unwrap()).unwrap();
        std::fs::write(
            &wire,
            "{\"type\":\"usage.record\",\"agentId\":\"main\",\"model\":\"kimi\",\"time\":1700000000000,\"usage\":{\"inputOther\":10,\"output\":5}}\n",
        )
        .unwrap();

        let events = read_file(&wire, 1_700_000_000_000).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["projectPath"], Value::Null);
        assert_eq!(events[0]["inputTokens"], 10);
    }
}
