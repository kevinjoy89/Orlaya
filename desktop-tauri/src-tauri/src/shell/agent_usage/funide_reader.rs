use std::path::Path;

use serde_json::{json, Value};

pub(super) fn read_file(path: &Path, _size: u64, fallback_ms: i64) -> Result<Vec<Value>, String> {
    let body_bytes = std::fs::read(path).map_err(|_| "could not read local session".to_owned())?;
    let body: Value = serde_json::from_slice(&body_bytes)
        .map_err(|_| "local session is not valid JSON".to_owned())?;
    let header = header_for(path)
        .and_then(|header_path| std::fs::read(header_path).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    let field = |name: &str| {
        body.get(name)
            .or_else(|| header.as_ref().and_then(|value| value.get(name)))
    };
    let Some(session) = field("id").and_then(Value::as_str).map(str::to_owned) else {
        return Ok(Vec::new());
    };
    let model = field("activeModelId")
        .and_then(Value::as_str)
        .map(|value| value.strip_prefix("cloud:").unwrap_or(value).to_owned())
        .filter(|value| !value.is_empty());
    let project = field("workspaceKey")
        .and_then(Value::as_str)
        .map(|key| workspace_label(key, &body, header.as_ref()));
    let default_time = field("updatedAt")
        .and_then(Value::as_i64)
        .filter(|timestamp| *timestamp > 0)
        .unwrap_or(fallback_ms.max(0));
    let mut events = Vec::new();
    for (index, item) in body
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        if item.get("role").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let prompt = count(item.get("usagePrompt"));
        let cached = count(item.get("usageCached")).min(prompt);
        let output = count(item.get("usageCompletion"));
        if prompt + output == 0.0 {
            continue;
        }
        let turn = item
            .get("turnId")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty());
        let identity = turn
            .map(str::to_owned)
            .unwrap_or_else(|| format!("idx{index}"));
        let timestamp = turn
            .and_then(turn_timestamp)
            .or(Some(default_time))
            .and_then(iso_timestamp);
        let Some(timestamp) = timestamp else {
            continue;
        };
        events.push(json!({
            "dedupeKey": format!("funide#{session}#{identity}"),
            "tool": "funide",
            "timestamp": timestamp,
            "model": model,
            "inputTokens": prompt - cached,
            "outputTokens": output,
            "cacheCreationTokens": 0,
            "cacheReadTokens": cached,
            "thinkingTokens": 0,
            "sessionId": session,
            "projectPath": project,
        }));
    }
    Ok(events)
}

fn header_for(body: &Path) -> Option<std::path::PathBuf> {
    let name = body.file_name()?.to_str()?;
    let session = name.strip_suffix(".main.json")?;
    Some(body.with_file_name(format!("{session}.meta.json")))
}

fn count(value: Option<&Value>) -> f64 {
    value.and_then(Value::as_f64).unwrap_or(0.0).max(0.0)
}

fn turn_timestamp(value: &str) -> Option<i64> {
    value
        .split('_')
        .nth(1)?
        .parse::<i64>()
        .ok()
        .filter(|timestamp| *timestamp > 100_000_000_000)
}

fn workspace_label(workspace_key: &str, body: &Value, header: Option<&Value>) -> String {
    for source in [Some(body), header].into_iter().flatten() {
        if let Some((name, depth)) = observed_workspace(source) {
            if depth > 2 {
                return name;
            }
            break;
        }
    }
    let key = workspace_key.trim_end_matches(['/', '\\']);
    key.rsplit(['/', '\\'])
        .find(|segment| !segment.is_empty())
        .unwrap_or(key)
        .to_owned()
}

fn observed_workspace(value: &Value) -> Option<(String, usize)> {
    let observations = value.get("fileObservations")?.as_object()?;
    let mut folders = Vec::new();
    for uri in observations.keys() {
        let Some(path) = uri.strip_prefix("file://") else {
            continue;
        };
        if is_tool_owned_path(path) {
            continue;
        }
        let mut folder = path
            .split(['/', '\\'])
            .filter(|segment| !segment.is_empty())
            .map(percent_decode)
            .collect::<Vec<_>>();
        folder.pop();
        if !folder.is_empty() {
            folders.push(folder);
        }
    }
    let mut folders = folders.into_iter();
    let mut common = folders.next()?;
    for folder in folders {
        let shared = common
            .iter()
            .zip(&folder)
            .take_while(|(left, right)| left == right)
            .count();
        common.truncate(shared);
        if common.is_empty() {
            return None;
        }
    }
    Some((common.last()?.clone(), common.len()))
}

fn is_tool_owned_path(path: &str) -> bool {
    path.contains("/.funide/")
        || path.contains("/.vscode/")
        || path.contains("/.cursor/")
        || path.contains(".app/Contents/")
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let escape = std::str::from_utf8(&bytes[index + 1..index + 3])
                .ok()
                .and_then(|value| u8::from_str_radix(value, 16).ok());
            if let Some(byte) = escape {
                decoded.push(byte);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(decoded).unwrap_or_else(|_| text.to_owned())
}

fn iso_timestamp(value: i64) -> Option<String> {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(value.max(0))
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_numeric_stages_before_the_gateway_rounds_and_ignores_string_counts() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("funide-counts");
        let path = directory.path().join("session.json");
        std::fs::write(
            &path,
            r#"{"id":"s1","workspaceKey":"/work/project","updatedAt":1790685147111,
               "items":[
                 {"role":"assistant","turnId":"turn_1790510647992_1","usagePrompt":3.4,"usageCached":2.6,"usageCompletion":1.2},
                 {"role":"assistant","turnId":"turn_1790510647992_2","usagePrompt":"10","usageCompletion":"1"}
               ]}"#,
        )
        .unwrap();

        let events = read_file(&path, 0, 0).unwrap();
        assert_eq!(events.len(), 1);
        assert!((events[0]["inputTokens"].as_f64().unwrap() - 0.8).abs() < 1e-9);
        assert_eq!(events[0]["cacheReadTokens"], json!(2.6));
        assert_eq!(events[0]["outputTokens"], json!(1.2));
    }

    #[test]
    fn maps_split_header_turns_and_observed_workspace_paths() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("funide-reader");
        let path = directory.path().join("s.main.json");
        std::fs::write(
            &path,
            r#"{"items":[{"role":"assistant","turnId":"turn_1700000000000_2","usagePrompt":100,"usageCached":30,"usageCompletion":12},{"role":"assistant","usagePrompt":5,"usageCompletion":1}] ,"fileObservations":{"file:///Users/u/work/Orlaya/src/main.ts":{},"file:///Users/u/work/Orlaya/package.json":{},"file:///Users/u/.funide/extensions/x.js":{}}}"#,
        )
        .unwrap();
        std::fs::write(
            directory.path().join("s.meta.json"),
            r#"{"id":"session-1","activeModelId":"cloud:model-x","workspaceKey":"opaque-key","updatedAt":1700000005000}"#,
        )
        .unwrap();

        let events = read_file(&path, 400, 1_700_000_006_000).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(
            events[0]["dedupeKey"],
            "funide#session-1#turn_1700000000000_2"
        );
        assert_eq!(events[0]["projectPath"], "Orlaya");
        assert_eq!(events[0]["model"], "model-x");
        assert_eq!(events[0]["timestamp"], "2023-11-14T22:13:20.000Z");
        assert_eq!(events[1]["dedupeKey"], "funide#session-1#idx1");
        assert_eq!(events[1]["timestamp"], "2023-11-14T22:13:25.000Z");
    }

    #[test]
    fn body_workspace_observations_take_precedence_over_the_header() {
        let body = serde_json::json!({
            "fileObservations": {
                "file:///Users/demo/work/BodyProject/README.md": {},
            }
        });
        let header = serde_json::json!({
            "fileObservations": {
                "file:///Users/demo/work/OtherProject/README.md": {},
            }
        });
        assert_eq!(
            workspace_label("opaque-key", &body, Some(&header)),
            "BodyProject"
        );
    }

    #[test]
    fn does_not_create_a_session_without_the_product_session_id() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("funide-header-reader");
        let path = directory.path().join("s.main.json");
        std::fs::write(
            &path,
            r#"{"items":[{"role":"assistant","usagePrompt":10,"usageCompletion":2}]}"#,
        )
        .unwrap();
        assert!(read_file(&path, 100, 1_700_000_000_000).unwrap().is_empty());
    }
}
