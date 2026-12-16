use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::{json, Value};

use super::source_registry::{FileKind, SourceFile};

const TASK_HISTORY: &str = "JoyCode.joycoder-editor/task_history";

pub(super) fn discover() -> Vec<SourceFile> {
    let override_root = std::env::var_os("JOYCODE_TASK_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let mut bases = Vec::new();
    if let Some(data) = dirs::data_dir() {
        bases.push(data.join("JoyCode/User/workspaceStorage"));
    }
    if let Some(home) = dirs::home_dir() {
        bases.push(home.join(".joycode"));
    }
    let roots = task_dirs(override_root, &bases);
    discover_in_dirs(&roots)
}

fn task_dirs(override_root: Option<PathBuf>, bases: &[PathBuf]) -> Vec<PathBuf> {
    if let Some(root) = override_root {
        return root.is_dir().then_some(root).into_iter().collect();
    }
    let mut roots = Vec::new();
    for base in bases {
        let Ok(entries) = std::fs::read_dir(base) else {
            continue;
        };
        for entry in entries.flatten() {
            let root = entry.path().join(TASK_HISTORY);
            if root.is_dir() && !roots.contains(&root) {
                roots.push(root);
            }
        }
    }
    roots
}

fn discover_in_dirs(roots: &[PathBuf]) -> Vec<SourceFile> {
    let mut seen_names = std::collections::HashSet::new();
    let mut files = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if !kind.is_file()
                || !name.starts_with("task-")
                || !name.ends_with(".json")
                || !seen_names.insert(name.to_owned())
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
    files
}

pub(super) fn read_file(path: &Path, _size: u64, mtime_ms: i64) -> Result<Vec<Value>, String> {
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    let record = serde_json::from_str::<Value>(&text).map_err(|error| error.to_string())?;
    Ok(event_from_task(path, mtime_ms, &record)
        .into_iter()
        .collect())
}

fn event_from_task(path: &Path, mtime_ms: i64, record: &Value) -> Option<Value> {
    let count = |key: &str| {
        record
            .get(key)
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .max(0.0)
    };
    let input = count("tokensIn");
    let output = count("tokensOut");
    let cache_creation = count("cacheWrites");
    let cache_read = count("cacheReads");
    if input + output + cache_creation + cache_read == 0.0 {
        return None;
    }
    let id = record
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| {
            path.file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
        })
        .unwrap_or_default();
    let project = record
        .get("workspacePath")
        .and_then(Value::as_str)
        .and_then(|path| path.rsplit(['/', '\\']).find(|part| !part.is_empty()))
        .map(str::to_owned);
    let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(mtime_ms.max(0))?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    Some(json!({
        "dedupeKey": format!("joycode#{id}"),
        "tool": "joycode",
        "timestamp": timestamp,
        "model": null,
        "inputTokens": input,
        "outputTokens": output,
        "cacheCreationTokens": cache_creation,
        "cacheReadTokens": cache_read,
        "thinkingTokens": 0,
        "sessionId": id,
        "projectPath": project,
        "source": path.to_string_lossy(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_root_replaces_both_default_trees() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("joycode-override");
        let override_root = directory.path().join("override");
        let default_root = directory.path().join("default");
        std::fs::create_dir_all(&override_root).unwrap();
        std::fs::create_dir_all(
            default_root.join("workspace/JoyCode.joycoder-editor/task_history"),
        )
        .unwrap();
        assert_eq!(
            task_dirs(Some(override_root.clone()), &[default_root]),
            vec![override_root]
        );
    }

    #[test]
    fn duplicate_task_names_use_the_first_storage_tree() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("joycode-duplicates");
        let first = directory.path().join("first/task_history");
        let second = directory.path().join("second/task_history");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(first.join("task-a.json"), "first").unwrap();
        std::fs::write(second.join("task-a.json"), "second").unwrap();
        std::fs::write(first.join("other.json"), "ignored").unwrap();

        let files = discover_in_dirs(&[first.clone(), second]);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, first.join("task-a.json"));
    }

    #[test]
    fn emits_one_cumulative_task_event_with_the_legacy_identity() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("joycode-reader");
        let path = directory.path().join("task-a.json");
        let record = json!({
            "id":"task-1",
            "ts":123,
            "tokensIn":100.0,
            "tokensOut":20.0,
            "cacheWrites":4.0,
            "cacheReads":7.0,
            "workspacePath":"/work/project"
        });
        let event = event_from_task(&path, 1_700_000_000_000, &record).unwrap();
        assert_eq!(event["dedupeKey"], "joycode#task-1");
        assert_eq!(event["timestamp"], "2023-11-14T22:13:20.000Z");
        assert_eq!(event["sessionId"], "task-1");
        assert_eq!(event["projectPath"], "project");
        assert!(event["model"].is_null());
        assert!(event_from_task(&path, 1_700_000_000_000, &json!({"tokensIn":0})).is_none());
    }
}
