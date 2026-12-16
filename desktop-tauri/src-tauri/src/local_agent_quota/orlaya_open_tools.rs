use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};

fn safe_token(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty() && !value.chars().any(char::is_control)).then_some(value)
}

fn open_code_key(value: &Value) -> Option<String> {
    if !matches!(value.get("type")?.as_str()?, "api" | "key") {
        return None;
    }
    if value.pointer("/metadata/server").is_some() {
        return None;
    }
    Some(safe_token(value.get("key")?.as_str()?)?.to_owned())
}

fn open_code_root() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".local/share")))
        .map(|p| p.join("opencode"))
}

fn open_code_credential() -> Option<String> {
    let root = open_code_root()?;
    let db_path = std::env::var_os("OPENCODE_DB")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("opencode.db"));
    if db_path.is_file() {
        let db = Connection::open_with_flags(
            &db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?;
        let has_table: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='credential')", [], |r| r.get(0)).ok()?;
        if has_table {
            let mut stmt = db.prepare("SELECT value FROM credential WHERE integration_id = 'opencode-go' AND active = 1 LIMIT 2").ok()?;
            let rows: Vec<String> = stmt
                .query_map([], |row| row.get(0))
                .ok()?
                .collect::<Result<_, _>>()
                .ok()?;
            if rows.len() != 1 {
                return None;
            }
            return open_code_key(&serde_json::from_str::<Value>(&rows[0]).ok()?);
        }
    }
    let auth: Value = serde_json::from_slice(&std::fs::read(root.join("auth.json")).ok()?).ok()?;
    open_code_key(auth.get("opencode-go")?)
}

fn request(url: &str, token: &str, workspace: Option<&str>) -> Option<Value> {
    let agent = super::proxy::builder_for(url)
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let mut req = agent
        .get(url)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/json");
    if let Some(workspace) = workspace {
        req = req.set("x-vela-workspace-id", workspace);
    }
    req.call().ok()?.into_json().ok()
}

fn reset_ms(value: Option<&Value>) -> i64 {
    value
        .and_then(Value::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis())
        .unwrap_or(0)
}

fn opencode_samples(body: &Value) -> Vec<Value> {
    [("rolling", 300), ("weekly", 10080), ("monthly", 0)].into_iter().filter_map(|(id, minutes)| {
        let row = body.get("usage")?.get(id)?;
        let used = row.get("percent")?.as_f64()?;
        if !used.is_finite() { return None; }
        Some(json!({"id":id,"label":id,"used_percent":used.clamp(0.0,100.0),"window_minutes":minutes,"resets_at_ms":reset_ms(row.get("resetsAt"))}))
    }).collect()
}

fn design_key(body: &Value, profile: &str) -> Option<String> {
    if profile != "prod" {
        return None;
    }
    let profile = body.get("profiles")?.get(profile)?;
    if profile
        .get("pendingLogin")
        .is_some_and(|v| !v.is_null() && v != &Value::Bool(false))
    {
        return None;
    }
    if let Some(api) = profile
        .get("apiUrl")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        if api.trim_end_matches('/') != "https://amr-api.open-design.ai" {
            return None;
        }
    }
    let key = safe_token(profile.get("controlKey")?.as_str()?)?;
    key.starts_with("vela_ctrl_").then(|| key.to_owned())
}

fn design_credential() -> Option<String> {
    if let Ok(api) = std::env::var("VELA_API_URL") {
        let api = api.trim().trim_end_matches('/');
        if !api.is_empty() && api != "https://amr-api.open-design.ai" {
            return None;
        }
    }
    let profile = std::env::var("VELA_PROFILE").unwrap_or_else(|_| "prod".to_owned());
    let root = std::env::var_os("AMR_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".amr")))?;
    let config =
        serde_json::from_slice::<Value>(&std::fs::read(root.join("config.json")).ok()?).ok()?;
    design_key(&config, &profile)
}

fn workspace_id(body: &Value) -> Option<&str> {
    let id = body
        .get("activeWorkspaceId")
        .or_else(|| body.get("workspaceId"))?
        .as_str()?;
    (!id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then_some(id)
}

fn design_samples(body: &Value, workspace: &str) -> Vec<Value> {
    if body
        .get("workspaceId")
        .and_then(Value::as_str)
        .is_some_and(|id| id != workspace)
    {
        return Vec::new();
    }
    let Some(plan) = body.get("codingPlan") else {
        return Vec::new();
    };
    if plan
        .get("workspaceId")
        .and_then(Value::as_str)
        .is_some_and(|id| id != workspace)
    {
        return Vec::new();
    }
    let Some(windows) = plan.get("windows").and_then(Value::as_array) else {
        return Vec::new();
    };
    windows.iter().filter_map(|row| {
        let seconds = row.get("durationSeconds")?.as_i64()?;
        if seconds <= 0 { return None; }
        let number = |key| { let v = row.get(key)?; v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok()).filter(|n| n.is_finite()) };
        let (used, total) = (number("usedCredits")?, number("limitCredits")?);
        if total <= 0.0 || used < 0.0 { return None; }
        let id = format!("window_{seconds}");
        Some(json!({"id":id,"label":id,"used_percent":(used/total*100.0).clamp(0.0,100.0),"window_minutes":seconds/60,"resets_at_ms":reset_ms(row.get("resetsAt"))}))
    }).collect()
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    match tool {
        "opencode" => open_code_credential()
            .and_then(|key| request("https://opencode.ai/zen/go/v1/usage", &key, None))
            .map(|v| opencode_samples(&v))
            .unwrap_or_default(),
        "opendesign" => {
            let Some(key) = design_credential() else {
                return Vec::new();
            };
            let Some(current) = request(
                "https://amr-api.open-design.ai/api/v1/workspaces/current",
                &key,
                None,
            ) else {
                return Vec::new();
            };
            let Some(workspace) = workspace_id(&current) else {
                return Vec::new();
            };
            let url = format!(
                "https://amr-api.open-design.ai/api/v1/workspaces/{workspace}/billing/preflight"
            );
            request(&url, &key, Some(workspace))
                .map(|v| design_samples(&v, workspace))
                .unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selects_only_api_key_and_production_control_key() {
        assert_eq!(
            open_code_key(&json!({"type":"api","key":"example"})).as_deref(),
            Some("example")
        );
        assert!(open_code_key(&json!({"type":"oauth","key":"example"})).is_none());
        assert!(open_code_key(
            &json!({"type":"key","key":"x","metadata":{"server":"https://other"}})
        )
        .is_none());
        let config = json!({"profiles":{"prod":{"controlKey":"vela_ctrl_example","apiUrl":"https://amr-api.open-design.ai"}}});
        assert!(design_key(&config, "prod").is_some());
        assert!(design_key(&config, "local").is_none());
        assert!(workspace_id(&json!({"workspaceId":"../bad"})).is_none());
    }
    #[test]
    fn parses_quota_windows_and_checks_workspace() {
        let code = opencode_samples(
            &json!({"usage":{"rolling":{"percent":42,"resetsAt":"2026-12-01T10:00:00Z"},"weekly":{}}}),
        );
        assert_eq!(code.len(), 1);
        assert_eq!(code[0]["window_minutes"], 300);
        let body = json!({"workspaceId":"w1","codingPlan":{"workspaceId":"w1","windows":[{"durationSeconds":18000,"usedCredits":"25","limitCredits":"100","resetsAt":"2026-12-01T10:00:00Z"}]}});
        let rows = design_samples(&body, "w1");
        assert_eq!(rows[0]["used_percent"], 25.0);
        assert_eq!(rows[0]["window_minutes"], 300);
        assert!(design_samples(&body, "w2").is_empty());
    }
}
