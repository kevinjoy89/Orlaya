use std::collections::{HashMap, HashSet};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
mod keychain;
mod proxy;
mod orlaya_agnes;
mod orlaya_antigravity;
mod orlaya_catpaw;
mod orlaya_claude;
mod orlaya_cli_a;
mod orlaya_codely;
mod orlaya_codex;
mod orlaya_cola;
mod orlaya_copilot;
mod orlaya_desktop_a;
mod orlaya_desktop_b;
mod orlaya_dsh;
mod orlaya_funide;
mod orlaya_gemini;
mod orlaya_joycode;
mod orlaya_minimax;
mod orlaya_minimax_oauth;
mod orlaya_open_tools;
#[allow(dead_code)]
mod orlaya_qoder;
#[allow(dead_code)]
mod orlaya_trae;
#[allow(dead_code)]
mod orlaya_workbuddy;
mod orlaya_workbuddy_ipc;
mod orlaya_workbuddy_oauth;
mod orlaya_zcode;

const CACHE_TTL: Duration = Duration::from_secs(300);
const SNAPSHOT_BUDGET: Duration = Duration::from_secs(5);
const PROBE_STACK_SIZE: usize = 1024 * 1024;
const SUPPORTED_AGENTS: &[&str] = &[
    "claude",
    "agnes",
    "antigravity",
    "antigravity_ide",
    "atomcode",
    "cola",
    "kimicode",
    "minimaxcode",
    "funide",
    "cline",
    "codely",
    "opencode",
    "opendesign",
    "codex",
    "copilot",
    "gemini",
    "joycode",
    "qoder",
    "qoder_cn",
    "workbuddy",
    "workbuddy_cn",
    "catpaw",
    "codebuddy",
    "zcode",
    "dsh",
    "trae",
    "trae_cn",
];
const CHECKIN_AGENTS: &[&str] = &[
    "trae_cn",
    "qoder",
    "qoder_cn",
    "minimaxcode",
    "workbuddy_cn",
    "funide",
];

#[derive(Clone)]
struct CachedProbe {
    sampled_at: Instant,
    refresh_failed: bool,
    captured_at: String,
    samples: Vec<Value>,
}

static PROBE_CACHE: OnceLock<Mutex<HashMap<String, CachedProbe>>> = OnceLock::new();

fn probe_cache() -> &'static Mutex<HashMap<String, CachedProbe>> {
    PROBE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cached_probe(tool: &str, fresh_only: bool) -> Option<Vec<Value>> {
    let cache = probe_cache().lock().ok()?;
    let entry = cache.get(tool)?;
    if fresh_only && (entry.refresh_failed || entry.samples.is_empty() || entry.sampled_at.elapsed() > CACHE_TTL) {
        return None;
    }
    if fresh_only && tool == "zcode" && entry.samples.iter().any(|sample| {
        sample.pointer("/pending_plan/startsAt").and_then(Value::as_str)
            .and_then(|date| chrono::DateTime::parse_from_rfc3339(date).ok())
            .is_some_and(|start| start <= chrono::Utc::now())
    }) {
        return None;
    }
    let mut samples = entry.samples.clone();
    if !fresh_only && matches!(tool, "antigravity" | "antigravity_ide") {
        if let Some(first) = samples.first_mut() {
            first["cached_at"] = json!(entry.captured_at);
        }
    }
    Some(samples)
}

fn store_probe(tool: &str, samples: Vec<Value>) {
    if let Ok(mut cache) = probe_cache().lock() {
        cache.insert(
            tool.to_string(),
            CachedProbe {
                sampled_at: Instant::now(),
                refresh_failed: false,
                captured_at: chrono::Utc::now().to_rfc3339(),
                samples,
            },
        );
    }
}

fn clear_probe_cache(tool: &str) {
    if let Ok(mut cache) = probe_cache().lock() {
        cache.remove(tool);
    }
}

fn independent_probe(tool: &str, force: bool) -> Vec<Value> {
    match tool {
        "claude" => orlaya_claude::fetch(force),
        "antigravity" | "antigravity_ide" => orlaya_antigravity::fetch(tool),
        "codex" => orlaya_codex::fetch(),
        "agnes" => orlaya_agnes::fetch(),
        "catpaw" => orlaya_catpaw::fetch(),
        "joycode" => orlaya_joycode::fetch(),
        "dsh" => orlaya_dsh::fetch(),
        "cola" => orlaya_cola::fetch(),
        "kimicode" => orlaya_cli_a::fetch(tool),
        "codely" => orlaya_codely::fetch(),
        "copilot" => orlaya_copilot::fetch(),
        "minimaxcode" => orlaya_minimax::fetch(force),
        "funide" => orlaya_funide::fetch(tool),
        "atomcode" => orlaya_desktop_a::fetch(tool),
        "cline" => orlaya_desktop_b::fetch(tool),
        "gemini" => orlaya_gemini::fetch(),
        "opencode" | "opendesign" => orlaya_open_tools::fetch(tool),
        "qoder" | "qoder_cn" => orlaya_qoder::fetch(tool),
        "trae" | "trae_cn" => orlaya_trae::fetch(tool),
        "workbuddy" | "workbuddy_cn" | "codebuddy" => orlaya_workbuddy::fetch(tool),
        "zcode" => orlaya_zcode::fetch(force),
        _ => Vec::new(),
    }
}

fn run_probe(tool: &str, force: bool) -> (String, Vec<Value>) {
    // A visible card may request the same probe while the snapshot worker is still running
    static AGY: Mutex<()> = Mutex::new(());
    let _guard = if tool == "antigravity" {
        let guard = AGY.lock().ok();
        if !force {
            if let Some(rows) = cached_probe(tool, true) {
                return (tool.to_string(), rows);
            }
        }
        guard
    } else {
        None
    };
    let samples = independent_probe(tool, force);
    if !samples.is_empty() || cached_probe(&tool, false).is_none() {
        store_probe(&tool, samples.clone());
    }
    if samples.is_empty() && matches!(tool, "antigravity" | "antigravity_ide") {
        if let Ok(mut cache) = probe_cache().lock() {
            if let Some(entry) = cache.get_mut(tool) {
                entry.refresh_failed = true;
            }
        }
    }
    let retained = if samples.is_empty() {
        cached_probe(&tool, false).unwrap_or_default()
    } else {
        samples
    };
    (tool.to_string(), retained)
}

fn collect_probes(force: bool) -> Vec<(String, Vec<Value>)> {
    let mut immediate = HashMap::new();
    let mut pending = Vec::new();
    let (sender, receiver) = mpsc::channel();

    for &tool in SUPPORTED_AGENTS {
        if !force {
            if let Some(samples) = cached_probe(tool, true) {
                immediate.insert(tool.to_string(), samples);
                continue;
            }
        }
        if let Some(stale) = cached_probe(tool, false) {
            immediate.insert(tool.to_string(), stale);
        }
        let result_sender = sender.clone();
        let started = std::thread::Builder::new()
            .stack_size(PROBE_STACK_SIZE)
            .spawn(move || {
                let (tool, samples) = run_probe(tool, force);
                let _ = result_sender.send((tool, samples));
            });
        if started.is_ok() {
            pending.push(tool.to_string());
        }
    }
    drop(sender);

    let deadline = Instant::now() + SNAPSHOT_BUDGET;
    let mut completed = HashSet::new();
    while completed.len() < pending.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match receiver.recv_timeout(remaining) {
            Ok((tool, samples)) => {
                immediate.insert(tool.clone(), samples);
                completed.insert(tool);
            }
            Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    SUPPORTED_AGENTS
        .iter()
        .map(|&tool| {
            let samples = immediate
                .remove(tool)
                .or_else(|| cached_probe(tool, false))
                .unwrap_or_default();
            (tool.to_string(), samples)
        })
        .collect()
}

fn quota_rows(samples: &[Value]) -> Vec<Value> {
    samples
        .iter()
        .filter(|sample| {
            sample.get("kind").and_then(Value::as_str) != Some("meta")
                && !sample
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id == "checkin" || id.starts_with("checkin-"))
        })
        .filter_map(|sample| {
            if sample.get("kind").and_then(Value::as_str) == Some("balance") {
                let amount = sample.get("balance")?.as_f64()?;
                if !amount.is_finite() {
                    return None;
                }
                return Some(json!({
                    "name": sample.get("label").and_then(Value::as_str).unwrap_or("Balance"),
                    "remaining": amount,
                    "total": amount,
                    "isCreditBalance": true,
                    "currency": sample.get("unit").and_then(Value::as_str),
                    "id": sample.get("id").cloned().unwrap_or(Value::Null),
                }));
            }
            let used = sample.get("used_percent")?.as_f64()?.clamp(0.0, 100.0);
            let remaining = 100.0 - used;
            let window_minutes = sample
                .get("window_minutes")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let name = sample
                .get("label")
                .and_then(Value::as_str)
                .filter(|v| !v.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| match window_minutes {
                    300 => "5h".into(),
                    1_440 => "Daily".into(),
                    10_080 => "Weekly".into(),
                    43_200 => "Monthly".into(),
                    n if n > 0 => format!("{n} min"),
                    _ => "Quota".into(),
                });
            let reset_at = sample
                .get("resets_at_ms")
                .and_then(Value::as_i64)
                .filter(|value| *value > 0)
                .and_then(chrono::DateTime::<chrono::Utc>::from_timestamp_millis)
                .map(|value| value.to_rfc3339());
            let mut row = json!({
                "name": name,
                "used": used,
                "total": 100,
                "remaining": remaining,
                "remainingPercentage": remaining,
                "isCreditBalance": false,
                "resetAt": reset_at,
                "windowMinutes": window_minutes,
                "id": sample.get("id").cloned().unwrap_or(Value::Null),
            });
            if let Some(actual_total) = sample
                .get("actual_total")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
            {
                let actual_remaining = sample
                    .get("actual_remaining")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v >= 0.0);
                let actual_used = sample
                    .get("actual_used")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v >= 0.0);
                if let Some(obj) = row.as_object_mut() {
                    obj.insert("actualTotal".to_string(), json!(actual_total));
                    if let Some(rem) = actual_remaining {
                        obj.insert("actualRemaining".to_string(), json!(rem));
                    }
                    if let Some(u) = actual_used {
                        obj.insert("actualUsed".to_string(), json!(u));
                    }
                }
            }
            if let Some(expiring_remaining) = sample
                .get("expiring_remaining")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
            {
                row["expiringRemaining"] = json!(expiring_remaining);
            }
            if let Some(pack_count) = sample
                .get("pack_count")
                .and_then(Value::as_u64)
                .filter(|v| *v > 1)
            {
                if let Some(obj) = row.as_object_mut() {
                    obj.insert("packCount".to_string(), json!(pack_count));
                }
            }
            Some(row)
        })
        .collect()
}

fn checkin_done(samples: &[Value]) -> bool {
    samples.iter().any(|sample| {
        sample
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|id| id == "checkin" || id.starts_with("checkin_"))
            || sample
                .get("label")
                .and_then(Value::as_str)
                .is_some_and(|label| {
                    let normalized = label.to_ascii_lowercase();
                    label.contains("已签到")
                        || label.contains("已自动签到")
                        || (normalized.contains("checked in")
                            && !normalized.contains("not checked in"))
                })
    })
}

fn local_agent_present(tool: &str) -> bool {
    let platform_evidence = match tool {
        "workbuddy" | "workbuddy_cn" | "codebuddy" => {
            orlaya_workbuddy::has_credentials(tool)
                || orlaya_workbuddy::client_offline(tool)
                || orlaya_workbuddy::has_oauth_record(tool)
        }
        "minimaxcode" => {
            orlaya_minimax::has_credentials()
                || orlaya_minimax::has_local_credentials()
                || orlaya_minimax::has_oauth_record()
        }
        "zcode" => orlaya_zcode::has_local_store(),
        "antigravity" => {
            orlaya_antigravity::agy_path().is_some()
                || (cfg!(target_os = "macos")
                    && std::path::Path::new("/Applications/Antigravity.app").is_dir())
        }
        "antigravity_ide" => {
            cfg!(target_os = "macos")
                && std::path::Path::new("/Applications/Antigravity IDE.app").is_dir()
        }
        _ => false,
    };
    platform_evidence || crate::shell::agent_usage::has_local_usage_source(tool)
}

fn sample_meta_str<'a>(samples: &'a [Value], key: &str) -> Option<&'a str> {
    samples.iter().find_map(|sample| {
        sample
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
    })
}

fn quota_payload_with_offline(samples: &[Value], client_offline: bool) -> Value {
    let rows = quota_rows(samples);
    let note = sample_meta_str(samples, "note_type").or_else(|| rows.is_empty().then_some("noquota"));
    let plan = sample_meta_str(samples, "plan");
    let cached_at = sample_meta_str(samples, "cached_at");
    let membership_level = sample_meta_str(samples, "membership_level");
    let offline = rows.is_empty() && client_offline;
    let mut raw = serde_json::Map::new();
    raw.insert(
        "checkin".to_string(),
        json!({ "done": checkin_done(samples) }),
    );
    raw.insert("membershipLevel".to_string(), json!(membership_level));
    if let Some(reset_credits) = samples
        .iter()
        .find_map(|sample| sample.get("reset_credits"))
        .filter(|value| value.is_object())
    {
        raw.insert("resetCredits".to_string(), reset_credits.clone());
    }
    let pending_plans: Vec<_> = samples.iter().filter_map(|sample| sample.get("pending_plan")).collect();
    if !pending_plans.is_empty() {
        raw.insert("pendingPlans".into(), json!(pending_plans));
    }
    if offline {
        raw.insert("clientOffline".to_string(), json!(true));
    }
    if samples
        .iter()
        .any(|sample| sample.get("preserve_cache").and_then(Value::as_bool) == Some(true))
    {
        raw.insert("preserveCached".to_string(), json!(true));
    }
    json!({
        "quotas": rows,
        "noteType": note,
        "message": sample_meta_str(samples, "note_type"),
        "plan": plan,
        "cachedAt": cached_at,
        "isCachedSnapshot": cached_at.is_some(),
        "raw": Value::Object(raw),
    })
}

fn quota_payload_for(tool: Option<&str>, samples: &[Value]) -> Value {
    let offline = tool.is_some_and(orlaya_workbuddy::client_offline);
    let mut payload = quota_payload_with_offline(samples, offline);
    if matches!(tool, Some("antigravity" | "antigravity_ide")) && samples.is_empty() {
        payload["raw"]["preserveCached"] = json!(true);
        payload["noteType"] = json!("unavailable");
        payload["message"] = json!("Quota refresh failed");
    }
    if let Some(t) = tool.filter(|t| matches!(*t, "workbuddy" | "workbuddy_cn")) {
        let auth = orlaya_workbuddy_oauth::auth_status(t);
        if let Some(raw) = payload.get_mut("raw").and_then(Value::as_object_mut) {
            if let Ok(auth_val) = serde_json::to_value(&auth) {
                raw.insert("workbuddyAuth".to_string(), auth_val);
            }
        }
        let no_rows = payload
            .get("quotas")
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty);
        if no_rows
            && !offline
            && auth.mode == orlaya_workbuddy_oauth::AccessMode::Browser
            && !auth.authorized
        {
            let kind = if auth.expired { "auth" } else { "credentials" };
            payload["noteType"] = json!(kind);
            payload["message"] = json!(kind);
        }
    }
    if tool == Some("minimaxcode") {
        let auth = orlaya_minimax_oauth::auth_status();
        if let Some(raw) = payload.get_mut("raw").and_then(Value::as_object_mut) {
            if let Ok(auth_val) = serde_json::to_value(&auth) {
                raw.insert("minimaxAuth".to_string(), auth_val);
            }
        }
        let no_rows = payload
            .get("quotas")
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty);
        if no_rows
            && !offline
            && auth.mode == orlaya_minimax_oauth::AccessMode::Browser
            && !auth.authorized
        {
            let kind = if auth.expired { "auth" } else { "credentials" };
            payload["noteType"] = json!(kind);
            payload["message"] = json!(kind);
        }
    }
    payload
}

#[cfg(test)]
fn quota_payload(samples: &[Value]) -> Value {
    quota_payload_for(None, samples)
}

fn snapshot_value(probes: Vec<(String, Vec<Value>)>, is_present: impl Fn(&str) -> bool) -> Value {
    let mut connections = Vec::new();
    let mut quota_data = serde_json::Map::new();
    for (tool, samples) in probes {
        if samples.is_empty() && !is_present(&tool) {
            continue;
        }
        let id = format!("local-agent-{tool}");
        let provider = id.clone();
        let can_checkin = CHECKIN_AGENTS.contains(&tool.as_str());
        connections.push(json!({
            "id": id,
            "provider": provider,
            "authType": "local_agent",
            "localAgentId": tool,
            "isActive": true,
            "canCheckin": can_checkin,
        }));
        quota_data.insert(id, quota_payload_for(Some(&tool), &samples));
    }
    json!({ "connections": connections, "quotaData": quota_data })
}

fn probe_one(tool: &str, force: bool) -> Result<Value, String> {
    if !force {
        if let Some(samples) = cached_probe(tool, true) {
            return Ok(quota_payload_for(Some(tool), &samples));
        }
    }
    if !SUPPORTED_AGENTS.contains(&tool) {
        return Err("Unknown local agent quota probe".to_string());
    }
    let (_, samples) = run_probe(tool, force);
    Ok(quota_payload_for(Some(tool), &samples))
}

pub mod commands {
    use super::{
        clear_probe_cache, collect_probes, local_agent_present, orlaya_codex, orlaya_funide,
        orlaya_minimax, orlaya_minimax_oauth, orlaya_workbuddy, orlaya_workbuddy_oauth, probe_one,
        snapshot_value,
    };
    use serde_json::{json, Value};

    #[tauri::command]
    pub async fn local_agent_quota_snapshot(force: Option<bool>) -> Result<Value, String> {
        tokio::task::spawn_blocking(move || {
            snapshot_value(collect_probes(force.unwrap_or(false)), local_agent_present)
        })
        .await
        .map_err(|error| format!("Local agent quota task failed: {error}"))
    }

    #[tauri::command]
    pub async fn local_agent_quota(tool: String, force: Option<bool>) -> Result<Value, String> {
        tokio::task::spawn_blocking(move || probe_one(&tool, force.unwrap_or(false)))
            .await
            .map_err(|error| format!("Local agent quota task failed: {error}"))?
    }

    #[tauri::command]
    pub async fn local_agent_checkin(tool: String) -> Result<Value, String> {
        tokio::task::spawn_blocking(move || {
            let result = match tool.as_str() {
                "funide" => orlaya_funide::checkin(&tool),
                "minimaxcode" => orlaya_minimax::checkin(),
                "workbuddy_cn" => orlaya_workbuddy::checkin(&tool),
                "trae_cn" => super::orlaya_trae::checkin(&tool),
                "qoder" | "qoder_cn" => super::orlaya_qoder::checkin(&tool),
                _ => Err("Check-in is not available for this local agent".into()),
            };
            match result {
                Ok((done, message)) => {
                    if done {
                        clear_probe_cache(&tool);
                    }
                    Ok(json!({ "ok": done, "done": done, "message": message }))
                }
                Err(message) => Ok(json!({ "ok": false, "done": false, "message": message })),
            }
        })
        .await
        .map_err(|error| format!("Local agent check-in task failed: {error}"))?
    }

    #[tauri::command]
    pub async fn local_agent_workbuddy_oauth_start(tool: String) -> Result<Value, String> {
        tokio::task::spawn_blocking(move || orlaya_workbuddy_oauth::start_oauth(&tool))
            .await
            .map_err(|error| format!("WorkBuddy authorization start failed: {error}"))?
    }

    #[tauri::command]
    pub async fn local_agent_workbuddy_oauth_poll(
        app: tauri::AppHandle,
        tool: String,
        state: String,
    ) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        tokio::task::spawn_blocking(move || {
            let res = orlaya_workbuddy_oauth::poll_oauth(Some(&data_dir), &tool, &state)?;
            if res.get("status").and_then(Value::as_str) == Some("authorized") {
                clear_probe_cache(&tool);
            }
            Ok(res)
        })
        .await
        .map_err(|error| format!("WorkBuddy authorization poll failed: {error}"))?
    }

    #[tauri::command]
    pub async fn local_agent_workbuddy_oauth_status(
        app: tauri::AppHandle,
        tool: String,
    ) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        let status = orlaya_workbuddy_oauth::auth_status_in(Some(&data_dir), &tool);
        serde_json::to_value(status).map_err(|error| format!("Failed to serialize auth status: {error}"))
    }

    #[tauri::command]
    pub async fn local_agent_workbuddy_oauth_disconnect(
        app: tauri::AppHandle,
        tool: String,
    ) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        orlaya_workbuddy_oauth::disconnect_oauth(Some(&data_dir), &tool)?;
        clear_probe_cache(&tool);
        Ok(json!({ "ok": true }))
    }

    #[tauri::command]
    pub async fn local_agent_workbuddy_set_mode(
        app: tauri::AppHandle,
        tool: String,
        mode: String,
    ) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        let status = orlaya_workbuddy_oauth::set_access_mode(Some(&data_dir), &tool, &mode)?;
        clear_probe_cache(&tool);
        Ok(json!({ "ok": true, "status": status }))
    }

    #[tauri::command]
    pub async fn local_agent_minimax_oauth_start(site: Option<String>) -> Result<Value, String> {
        tokio::task::spawn_blocking(move || orlaya_minimax_oauth::start_oauth(site.as_deref()))
            .await
            .map_err(|error| format!("MiniMax authorization start failed: {error}"))?
    }

    #[tauri::command]
    pub async fn local_agent_minimax_oauth_poll(
        app: tauri::AppHandle,
        state: String,
    ) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        tokio::task::spawn_blocking(move || {
            let res = orlaya_minimax_oauth::poll_oauth(Some(&data_dir), &state)?;
            if res.get("status").and_then(Value::as_str) == Some("authorized") {
                clear_probe_cache("minimaxcode");
            }
            Ok(res)
        })
        .await
        .map_err(|error| format!("MiniMax authorization poll failed: {error}"))?
    }

    #[tauri::command]
    pub async fn local_agent_minimax_oauth_status(app: tauri::AppHandle) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        let status = orlaya_minimax_oauth::auth_status_in(Some(&data_dir));
        serde_json::to_value(status)
            .map_err(|error| format!("Failed to serialize MiniMax auth status: {error}"))
    }

    #[tauri::command]
    pub async fn local_agent_minimax_oauth_disconnect(
        app: tauri::AppHandle,
    ) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        orlaya_minimax_oauth::disconnect_oauth(Some(&data_dir))?;
        clear_probe_cache("minimaxcode");
        Ok(json!({ "ok": true }))
    }

    #[tauri::command]
    pub async fn local_agent_minimax_set_mode(
        app: tauri::AppHandle,
        mode: String,
    ) -> Result<Value, String> {
        let data_dir = crate::gateway::resolve_data_dir(&app)?;
        let status = orlaya_minimax_oauth::set_access_mode(Some(&data_dir), &mode)?;
        clear_probe_cache("minimaxcode");
        Ok(json!({ "ok": true, "status": status }))
    }

    #[tauri::command]
    pub async fn local_agent_consume_codex_reset_credit() -> Result<Value, String> {
        tokio::task::spawn_blocking(orlaya_codex::consume_reset_credit)
            .await
            .map_err(|error| format!("Local agent Codex reset task failed: {error}"))?
    }
}

#[cfg(test)]
mod tests {
    use super::{
        quota_payload, quota_payload_with_offline, quota_rows, snapshot_value, CHECKIN_AGENTS,
        SUPPORTED_AGENTS,
    };
    use serde_json::json;
    use std::collections::HashSet;

    #[test]
    fn marks_antigravity_snapshots_without_overwriting_live_samples() {
        let tool = "antigravity";
        super::store_probe(tool, vec![json!({"used_percent": 25.0, "label": "Gemini"})]);
        let stale = super::cached_probe(tool, false).unwrap();
        let live = super::cached_probe(tool, true).unwrap();
        assert_eq!(super::quota_payload_for(Some(tool), &stale)["isCachedSnapshot"], true);
        assert_eq!(super::quota_payload_for(Some(tool), &live)["isCachedSnapshot"], false);
        assert_eq!(super::quota_payload_for(Some(tool), &[])["raw"]["preserveCached"], true);
        super::clear_probe_cache(tool);
    }

    #[test]
    fn keeps_detected_agents_and_checkin_only_results_without_quota_rows() {
        let snapshot = snapshot_value(
            vec![
                ("antigravity".into(), vec![]),
                ("zcode".into(), vec![]),
                (
                    "workbuddy_cn".into(),
                    vec![json!({"id": "checkin", "used_percent": 0})],
                ),
                ("workbuddy".into(), vec![]),
            ],
            |tool| matches!(tool, "antigravity" | "zcode"),
        );
        let connections = snapshot["connections"].as_array().unwrap();
        assert_eq!(connections.len(), 3);
        assert_eq!(connections[0]["canCheckin"], false);
        assert_eq!(connections[1]["canCheckin"], false);
        assert_eq!(connections[2]["canCheckin"], true);
        assert_eq!(
            snapshot["quotaData"]["local-agent-zcode"]["noteType"],
            "noquota"
        );
        assert_eq!(
            snapshot["quotaData"]["local-agent-workbuddy_cn"]["raw"]["checkin"]["done"],
            true
        );
    }

    #[test]
    fn supported_agent_registry_is_unique_and_complete() {
        let ours: HashSet<_> = SUPPORTED_AGENTS.iter().copied().collect();
        assert_eq!(ours.len(), SUPPORTED_AGENTS.len());
        assert_eq!(ours.len(), 27);
    }

    #[test]
    fn checkin_agent_registry_is_unique_and_complete() {
        let ours: HashSet<_> = CHECKIN_AGENTS.iter().copied().collect();
        assert_eq!(ours.len(), CHECKIN_AGENTS.len());
        assert_eq!(ours.len(), 6);
    }

    #[test]
    fn distinguishes_balance_from_percentage_windows() {
        let rows = quota_rows(&[
            json!({"kind":"balance", "balance":27.5, "label":"Points", "unit":"points"}),
            json!({"label":"Credits", "used_percent":60.0, "window_minutes":300}),
            json!({"id":"checkin", "used_percent":0.0}),
        ]);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["isCreditBalance"], true);
        assert_eq!(rows[0]["remaining"], 27.5);
        assert!(rows[0].get("remainingPercentage").is_none());
        assert_eq!(rows[1]["isCreditBalance"], false);
        assert_eq!(rows[1]["remainingPercentage"], 40.0);
    }

    #[test]
    fn forwards_membership_metadata_without_creating_quota_rows() {
        let payload = quota_payload(&[
            json!({"id": "weekly", "used_percent": 0.0, "window_minutes": 10080}),
            json!({"kind": "meta", "id": "meta-membership", "plan": "free", "membership_level": "LEVEL_FREE"}),
        ]);
        let quotas = payload["quotas"].as_array().unwrap();
        assert_eq!(quotas.len(), 1);
        assert_eq!(payload["plan"], "free");
        assert_eq!(payload["raw"]["membershipLevel"], "LEVEL_FREE");
    }

    #[test]
    fn forwards_optional_actual_credit_counts_on_percentage_windows() {
        let rows = quota_rows(&[json!({
            "id": "credit_group_plan_base",
            "label": "套餐基础积分",
            "used_percent": 20.0,
            "window_minutes": 44639,
            "actual_total": 500.0,
            "actual_used": 100.0,
            "actual_remaining": 400.0,
        })]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["remainingPercentage"], 80.0);
        assert_eq!(rows[0]["actualTotal"], 500.0);
        assert_eq!(rows[0]["actualRemaining"], 400.0);
        assert_eq!(rows[0]["actualUsed"], 100.0);
    }

    #[test]
    fn forwards_pack_count_only_when_multiple_packs_are_merged() {
        let rows = quota_rows(&[
            json!({"id": "g1", "label": "每日签到", "used_percent": 0.0, "actual_total": 3100.0, "actual_remaining": 3100.0, "pack_count": 31}),
            json!({"id": "g2", "label": "每月登录赠送", "used_percent": 0.0, "actual_total": 500.0, "actual_remaining": 500.0, "pack_count": 1}),
        ]);
        assert_eq!(rows[0]["packCount"], 31);
        assert!(rows[1].get("packCount").is_none());
    }

    #[test]
    fn sets_client_offline_flag_only_when_empty_and_offline() {
        let offline = quota_payload_with_offline(&[], true);
        assert_eq!(offline["raw"]["clientOffline"], true);
        let with_rows = quota_payload_with_offline(
            &[json!({"id": "summary_0", "used_percent": 0.0, "window_minutes": 0})],
            true,
        );
        assert!(with_rows["raw"].get("clientOffline").is_none());
    }

    #[test]
    fn forwards_codex_reset_credits_metadata_without_creating_quota_rows() {
        let payload = quota_payload(&[
            json!({"id": ":primary_window", "label": "5h", "used_percent": 100.0, "window_minutes": 300}),
            json!({
                "kind": "meta",
                "id": "meta-codex-reset-credits",
                "plan": "plus",
                "reset_credits": {
                    "availableCount": 1,
                    "expiresAt": "2026-12-26T13:30:00Z",
                    "credits": [{"status": "available", "expiresAt": "2026-12-26T13:30:00Z"}]
                }
            }),
        ]);
        assert_eq!(payload["quotas"].as_array().unwrap().len(), 1);
        assert_eq!(payload["plan"], "plus");
        assert_eq!(payload["raw"]["resetCredits"]["availableCount"], 1);
        assert_eq!(
            payload["raw"]["resetCredits"]["expiresAt"],
            "2026-12-26T13:30:00Z"
        );
    }
}
