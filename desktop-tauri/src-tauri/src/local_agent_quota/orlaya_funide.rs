use base64::Engine as _;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const FUNIDE_BASE: &str = "https://fun.quqimeng.com/ide/api/v1";
const FUNIDE_REFRESH_PATH: &str = "/auth/refresh";
const FUNIDE_ACCESS_TOKEN_KEY: &str = "funide.cloud.accessToken";
const FUNIDE_REFRESH_TOKEN_KEY: &str = "funide.cloud.refreshToken";
const FUNIDE_USER_KEY: &str = "funide.cloud.user";
const FUNIDE_DEVICE_ID_KEY: &str = "funide.cloud.deviceId";
const FUNIDE_BASE_URL_KEY: &str = "funide.cloud.baseUrl";
// Reported to the cloud for release compatibility checks and mirrors FunIDE's own value
const FUNIDE_APP_VERSION: &str = "0.0.4.5";
// The cloud refused the refresh token, so only a fresh sign-in in FunIDE repairs it
const FUNIDE_SIGN_IN_AGAIN: &str =
    "FunIDE session has expired; sign in to FunIDE again to restore it";
// The cloud could not answer, so the stored credential stays valid for a later retry
const FUNIDE_CLOUD_UNAVAILABLE: &str =
    "FunIDE cloud is temporarily unavailable; your login is kept, retry later";

#[derive(Clone)]
struct FunideSession {
    token: String,
    refresh: Option<String>,
    device: Option<String>,
}

/// Tokens returned by the renewal endpoint before being merged into a session
struct FunideRenewed {
    token: String,
    refresh: Option<String>,
    user: Option<Value>,
}

/// Outcome of one renewal attempt, split by whether the stored credential survives it
enum FunideRefresh {
    Renewed(FunideRenewed),
    Denied,
    Unavailable(String),
}

fn funide_state_path() -> Option<std::path::PathBuf> {
    Some(dirs::config_dir()?.join("FunIDE/User/globalStorage/state.vscdb"))
}

fn funide_session_from_db(db: &rusqlite::Connection) -> Option<FunideSession> {
    let get = |key: &str| -> Option<String> {
        db.query_row("SELECT value FROM ItemTable WHERE key = ?1", [key], |row| {
            row.get::<_, String>(0)
        })
        .ok()
        .filter(|value| !value.is_empty() && !value.contains(['\r', '\n']))
    };
    if get(FUNIDE_BASE_URL_KEY).is_some_and(|url| url.trim_end_matches('/') != FUNIDE_BASE) {
        return None;
    }
    Some(FunideSession {
        token: get(FUNIDE_ACCESS_TOKEN_KEY)?,
        refresh: get(FUNIDE_REFRESH_TOKEN_KEY),
        device: get(FUNIDE_DEVICE_ID_KEY),
    })
}

fn funide_session() -> Option<FunideSession> {
    let db = rusqlite::Connection::open_with_flags(
        funide_state_path()?,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .ok()?;
    funide_session_from_db(&db)
}

/// Writes a renewed session back to the same keys FunIDE reads on its next start
fn funide_store_session(
    db: &rusqlite::Connection,
    session: &FunideSession,
    user: Option<&Value>,
) -> Result<(), String> {
    let mut rows: Vec<(&str, String)> = vec![(FUNIDE_ACCESS_TOKEN_KEY, session.token.clone())];
    if let Some(refresh) = session.refresh.as_deref().filter(|value| !value.is_empty()) {
        rows.push((FUNIDE_REFRESH_TOKEN_KEY, refresh.to_string()));
    }
    if let Some(user) = user {
        rows.push((
            FUNIDE_USER_KEY,
            serde_json::to_string(user).map_err(|error| error.to_string())?,
        ));
    }
    let tx = db
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    for (key, value) in rows {
        tx.execute(
            "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
            rusqlite::params![key, value],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())
}

fn funide_persist_session(session: &FunideSession, user: Option<&Value>) -> Result<(), String> {
    let path = funide_state_path().ok_or_else(|| "FunIDE storage was not found".to_string())?;
    let db = rusqlite::Connection::open(path).map_err(|error| error.to_string())?;
    // FunIDE may hold a write transaction for a moment, so wait instead of losing a renewal
    db.busy_timeout(Duration::from_secs(2))
        .map_err(|error| error.to_string())?;
    funide_store_session(&db, session, user)
}

fn funide_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build()
}

fn funide_device_name() -> String {
    std::process::Command::new("hostname")
        .output()
        .ok()
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty() && !name.contains(['\r', '\n']))
        .unwrap_or_else(|| "Orlaya".to_string())
}

fn funide_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

/// FunIDE keeps its own access token in memory, so renewing here while it runs would
/// leave that window holding a rotated token and force it to sign out
fn funide_is_running() -> bool {
    #[cfg(target_os = "windows")]
    {
        let output = std::process::Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq FunIDE.exe", "/NH"])
            .output();
        return output.is_ok_and(|output| {
            String::from_utf8_lossy(&output.stdout)
                .to_ascii_lowercase()
                .contains("funide.exe")
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        let output = std::process::Command::new("pgrep")
            .args(["-x", "FunIDE"])
            .output();
        return output.is_ok_and(|output| !output.stdout.is_empty());
    }
}

fn funide_classify_refresh(status: u16, body: Option<&Value>) -> FunideRefresh {
    let envelope = body.filter(|body| body.is_object());
    let accepted = (200..300).contains(&status)
        && envelope.is_some_and(|body| body.get("ok").and_then(Value::as_bool) != Some(false));
    if accepted {
        let data = envelope.and_then(|body| body.get("data"));
        let token = data
            .and_then(|data| data.get("access_token"))
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty() && !token.contains(['\r', '\n']));
        if let Some(token) = token {
            let refresh = data
                .and_then(|data| data.get("refresh_token"))
                .and_then(Value::as_str)
                .filter(|refresh| !refresh.is_empty() && !refresh.contains(['\r', '\n']))
                .map(str::to_string);
            return FunideRefresh::Renewed(FunideRenewed {
                token: token.to_string(),
                refresh,
                user: data.and_then(|data| data.get("user")).cloned(),
            });
        }
        return FunideRefresh::Unavailable(
            "FunIDE returned an unexpected refresh response".to_string(),
        );
    }
    if matches!(status, 401 | 403) {
        return FunideRefresh::Denied;
    }
    if let Some(error) = envelope.and_then(|body| body.get("error")) {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .filter(|message| !message.is_empty());
        if let Some(message) = message {
            let code = error
                .get("code")
                .and_then(Value::as_str)
                .unwrap_or_default();
            return FunideRefresh::Unavailable(format!("{code}: {message}"));
        }
    }
    FunideRefresh::Unavailable(format!("FunIDE returned HTTP {status}"))
}

fn funide_renew(refresh: &str, device: Option<&str>) -> FunideRefresh {
    let device_name = funide_device_name();
    let agent = funide_agent();
    let mut request = agent
        .post(&format!("{FUNIDE_BASE}{FUNIDE_REFRESH_PATH}"))
        .set("Accept", "application/json")
        .set("Content-Type", "application/json")
        .set("X-Device-Name", &device_name)
        .set("X-Platform", funide_platform())
        .set("X-Client-Version", FUNIDE_APP_VERSION);
    if let Some(device) = device {
        request = request.set("X-Device-Id", device);
    }
    let body = json!({
        "refresh_token": refresh,
        "device_name": device_name,
        "platform": funide_platform(),
        "app_version": FUNIDE_APP_VERSION,
    });
    match request.send_json(body) {
        Ok(response) => {
            let status = response.status();
            funide_classify_refresh(status, response.into_json::<Value>().ok().as_ref())
        }
        Err(ureq::Error::Status(status, response)) => {
            funide_classify_refresh(status, response.into_json::<Value>().ok().as_ref())
        }
        Err(ureq::Error::Transport(_)) => {
            FunideRefresh::Unavailable("FunIDE cloud could not be reached".to_string())
        }
    }
}

/// Exchanges the stored refresh token for a fresh pair and persists the result
fn funide_renew_session() -> Result<FunideSession, String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK
        .lock()
        .map_err(|_| FUNIDE_CLOUD_UNAVAILABLE.to_string())?;
    let Some(session) = funide_session() else {
        return Err(FUNIDE_SIGN_IN_AGAIN.to_string());
    };
    if !jwt_is_expired(&session.token, now_epoch_secs()) {
        return Ok(session);
    }
    if funide_is_running() {
        return Err(
            "FunIDE is running; it renews this login itself, so retry after it refreshes"
                .to_string(),
        );
    }
    let Some(refresh) = session.refresh.clone() else {
        return Err(FUNIDE_SIGN_IN_AGAIN.to_string());
    };
    match funide_renew(&refresh, session.device.as_deref()) {
        FunideRefresh::Renewed(renewed) => {
            let next = FunideSession {
                token: renewed.token,
                refresh: renewed.refresh.or(session.refresh),
                device: session.device,
            };
            // The cloud rotates the refresh token on every renewal, so a value kept only
            // in this process would break FunIDE's next start
            if let Err(error) = funide_persist_session(&next, renewed.user.as_ref()) {
                eprintln!("[funide] renewed tokens were not stored: {error}");
            }
            Ok(next)
        }
        FunideRefresh::Denied => {
            // Another writer may have rotated the token first, so retry once with its value
            let latest = funide_session();
            let latest_refresh = latest
                .as_ref()
                .and_then(|session| session.refresh.clone())
                .filter(|refresh| session.refresh.as_deref() != Some(refresh.as_str()));
            let Some(latest) = latest.filter(|_| latest_refresh.is_some()) else {
                return Err(FUNIDE_SIGN_IN_AGAIN.to_string());
            };
            let current = latest_refresh.unwrap_or_default();
            match funide_renew(&current, latest.device.as_deref()) {
                FunideRefresh::Renewed(renewed) => {
                    let next = FunideSession {
                        token: renewed.token,
                        refresh: renewed.refresh.or(Some(current)),
                        device: latest.device,
                    };
                    if let Err(error) = funide_persist_session(&next, renewed.user.as_ref()) {
                        eprintln!("[funide] renewed tokens were not stored: {error}");
                    }
                    Ok(next)
                }
                FunideRefresh::Denied => Err(FUNIDE_SIGN_IN_AGAIN.to_string()),
                FunideRefresh::Unavailable(message) => {
                    eprintln!("[funide] token renewal is unavailable: {message}");
                    Err(FUNIDE_CLOUD_UNAVAILABLE.to_string())
                }
            }
        }
        FunideRefresh::Unavailable(message) => {
            eprintln!("[funide] token renewal is unavailable: {message}");
            Err(FUNIDE_CLOUD_UNAVAILABLE.to_string())
        }
    }
}

fn funide_data(body: &Value) -> Option<&Value> {
    if body.get("ok").and_then(Value::as_bool) == Some(false)
        || body.get("error").is_some_and(|v| !v.is_null())
    {
        return None;
    }
    body.get("data").filter(|v| v.is_object())
}

fn funide_balance_samples(body: &Value) -> Vec<Value> {
    let Some(data) = funide_data(body) else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    if let Some(points) = data
        .get("points")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n >= 0.0)
    {
        rows.push(json!({"id":"funide-balance", "kind":"balance", "unit":"points", "label":"Points", "balance":points}));
    }
    if data
        .pointer("/checkin/today_checked")
        .and_then(Value::as_bool)
        == Some(true)
    {
        rows.push(json!({"id":"checkin", "label":"Checked in today", "used_percent":0, "window_minutes":0, "resets_at_ms":0}));
    }
    rows
}

fn auth_meta_sample() -> Value {
    json!({"kind": "meta", "id": "meta-auth", "note_type": "auth"})
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn jwt_is_expired(token: &str, now_secs: u64) -> bool {
    let mut parts = token.split('.');
    let (_, Some(payload_b64), Some(_), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let Ok(bytes) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload_b64.trim_end_matches('=')) else {
        return false;
    };
    let Ok(payload) = serde_json::from_slice::<Value>(&bytes) else {
        return false;
    };
    payload
        .get("exp")
        .and_then(|v| v.as_u64().or_else(|| v.as_f64().filter(|n| n.is_finite() && *n >= 0.0).map(|n| n as u64)))
        .is_some_and(|exp| exp <= now_secs)
}

fn funide_http_with_status(
    session: &FunideSession,
    method: &str,
    path: &str,
) -> Result<Value, (Option<u16>, String)> {
    let agent = funide_agent();
    let url = format!("{FUNIDE_BASE}{path}");
    let mut request = agent
        .request(method, &url)
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {}", session.token));
    if let Some(device) = &session.device {
        request = request.set("X-Device-Id", device);
    }
    let response = request.call().map_err(|error| match error {
        ureq::Error::Status(code, _) => (Some(code), format!("FunIDE returned HTTP {code}")),
        ureq::Error::Transport(_) => (
            None,
            "FunIDE could not reach its billing service".to_string(),
        ),
    })?;
    response
        .into_json::<Value>()
        .map_err(|_| (None, "FunIDE returned an invalid response".to_string()))
}

fn funide_http(session: &FunideSession, method: &str, path: &str) -> Result<Value, String> {
    funide_http_with_status(session, method, path).map_err(|(_, message)| message)
}

/// Runs one authenticated call, renewing the access token once when the cloud rejects it
fn funide_balance(session: &mut FunideSession) -> Result<Value, (Option<u16>, String)> {
    match funide_http_with_status(session, "GET", "/billing/balance") {
        Ok(body) => Ok(body),
        Err((Some(401 | 403), _)) => {
            *session = funide_renew_session().map_err(|message| (Some(401), message))?;
            funide_http_with_status(session, "GET", "/billing/balance")
        }
        Err(error) => Err(error),
    }
}

fn funide_fetch() -> Vec<Value> {
    let Some(mut session) = funide_session() else {
        return Vec::new();
    };
    if jwt_is_expired(&session.token, now_epoch_secs()) {
        match funide_renew_session() {
            Ok(next) => session = next,
            Err(_) => return vec![auth_meta_sample()],
        }
    }
    match funide_balance(&mut session) {
        Ok(body) => funide_balance_samples(&body),
        Err((Some(401 | 403), _)) => vec![auth_meta_sample()],
        Err(_) => Vec::new(),
    }
}

fn funide_checkin_state(balance: &Value) -> Option<bool> {
    let status = funide_data(balance)?.get("checkin")?;
    match (
        status.get("today_checked")?.as_bool()?,
        status.get("open").and_then(Value::as_bool),
    ) {
        (true, _) => Some(true),
        (false, Some(true)) => Some(false),
        _ => None,
    }
}

fn funide_claim_confirmed(response: &Value) -> bool {
    funide_data(response)
        .and_then(|data| data.get("balance"))
        .and_then(Value::as_f64)
        .is_some_and(|n| n.is_finite() && n >= 0.0)
}

fn funide_checkin() -> Result<(bool, String), String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK
        .lock()
        .map_err(|_| "FunIDE check-in is unavailable".to_string())?;
    let mut session = funide_session().ok_or_else(|| "FunIDE login not available".to_string())?;
    if jwt_is_expired(&session.token, now_epoch_secs()) {
        session = funide_renew_session()?;
    }
    let balance = funide_balance(&mut session).map_err(|(status, message)| {
        if matches!(status, Some(401 | 403)) {
            FUNIDE_SIGN_IN_AGAIN.to_string()
        } else {
            message
        }
    })?;
    match funide_checkin_state(&balance) {
        Some(true) => return Ok((true, "Already checked in today".to_string())),
        Some(false) => {}
        _ => return Err("FunIDE check-in is currently unavailable".to_string()),
    }
    let response = funide_http(&session, "POST", "/billing/checkin")?;
    if funide_claim_confirmed(&response)
        && funide_http(&session, "GET", "/billing/balance")
            .ok()
            .and_then(|body| funide_checkin_state(&body))
            == Some(true)
    {
        Ok((true, "Checked in today".to_string()))
    } else {
        Err("FunIDE did not confirm check-in; refresh its status before retrying".to_string())
    }
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    match tool {
        "funide" => funide_fetch(),
        _ => Vec::new(),
    }
}

pub(super) fn checkin(tool: &str) -> Result<(bool, String), String> {
    if tool == "funide" {
        return funide_checkin();
    }
    Err(format!(
        "Check-in for {tool} is unavailable: the local account protocol is not yet supported"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> rusqlite::Connection {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);")
            .unwrap();
        db
    }

    #[test]
    fn reads_only_exact_funide_storage_keys() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT); INSERT INTO ItemTable VALUES ('funide.cloud.accessToken', 'test-token'), ('funide.cloud.refreshToken', 'test-refresh'), ('funide.cloud.deviceId', 'device-1'), ('unrelated', 'other');").unwrap();
        let session = funide_session_from_db(&db).unwrap();
        assert_eq!(session.token, "test-token");
        assert_eq!(session.refresh.as_deref(), Some("test-refresh"));
        assert_eq!(session.device.as_deref(), Some("device-1"));
        db.execute(
            "INSERT INTO ItemTable VALUES ('funide.cloud.baseUrl', 'https://other.example')",
            [],
        )
        .unwrap();
        assert!(funide_session_from_db(&db).is_none());
    }

    #[test]
    fn stores_renewed_tokens_into_the_funide_table() {
        let db = memory_db();
        db.execute_batch("INSERT INTO ItemTable VALUES ('funide.cloud.accessToken', 'old-token'), ('funide.cloud.refreshToken', 'old-refresh');")
            .unwrap();
        let session = FunideSession {
            token: "new-token".to_string(),
            refresh: Some("new-refresh".to_string()),
            device: Some("device-1".to_string()),
        };
        let user = json!({"id": 34, "email": "user@example.com"});
        funide_store_session(&db, &session, Some(&user)).unwrap();

        let stored = funide_session_from_db(&db).unwrap();
        assert_eq!(stored.token, "new-token");
        assert_eq!(stored.refresh.as_deref(), Some("new-refresh"));
        let raw_user: String = db
            .query_row(
                "SELECT value FROM ItemTable WHERE key = ?1",
                [FUNIDE_USER_KEY],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(serde_json::from_str::<Value>(&raw_user).unwrap(), user);
    }

    #[test]
    fn classifies_refresh_responses_by_credential_survival() {
        let renewed = funide_classify_refresh(
            200,
            Some(&json!({
                "ok": true,
                "data": {"access_token": "rotated-access", "refresh_token": "rotated-refresh", "user": {"id": 34}}
            })),
        );
        let FunideRefresh::Renewed(renewed) = renewed else {
            panic!("a well-formed reply must renew the session");
        };
        assert_eq!(renewed.token, "rotated-access");
        assert_eq!(renewed.refresh.as_deref(), Some("rotated-refresh"));
        assert_eq!(renewed.user.unwrap()["id"], 34);

        assert!(matches!(
            funide_classify_refresh(401, Some(&json!({"ok": false}))),
            FunideRefresh::Denied
        ));
        assert!(matches!(
            funide_classify_refresh(403, None),
            FunideRefresh::Denied
        ));
        assert!(matches!(
            funide_classify_refresh(500, None),
            FunideRefresh::Unavailable(_)
        ));
        assert!(matches!(
            funide_classify_refresh(
                200,
                Some(&json!({"ok": false, "error": {"code": "E", "message": "denied"}}))
            ),
            FunideRefresh::Unavailable(_)
        ));
        assert!(matches!(
            funide_classify_refresh(200, Some(&json!({"ok": true, "data": {}}))),
            FunideRefresh::Unavailable(_)
        ));
    }

    #[test]
    fn rejects_refresh_values_that_cannot_be_stored_as_single_lines() {
        let outcome = funide_classify_refresh(
            200,
            Some(&json!({
                "ok": true,
                "data": {"access_token": "access\n2", "refresh_token": "rotated-refresh"}
            })),
        );
        assert!(matches!(outcome, FunideRefresh::Unavailable(_)));
    }

    #[test]
    fn funide_balance_and_checkin_require_explicit_success() {
        let ready =
            json!({"ok":true, "data":{"points":75, "checkin":{"today_checked":false,"open":true}}});
        let rows = funide_balance_samples(&ready);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["balance"], 75.0);
        assert_eq!(rows[0]["kind"], "balance");
        assert_eq!(funide_checkin_state(&ready), Some(false));
        let done = json!({"data":{"points":10,"checkin":{"today_checked":true}}});
        assert_eq!(funide_checkin_state(&done), Some(true));
        assert_eq!(funide_balance_samples(&done)[1]["id"], "checkin");
        assert_eq!(
            funide_checkin_state(&json!({"data":{"checkin":{"open":true}}})),
            None
        );
        assert!(!funide_claim_confirmed(
            &json!({"ok":false,"data":{"balance":100}})
        ));
        assert!(!funide_claim_confirmed(&json!({"data":{}})));
        assert!(funide_claim_confirmed(
            &json!({"ok":true,"data":{"balance":100}})
        ));
    }

    #[test]
    fn detects_expired_funide_jwt_and_emits_auth_meta_sample() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"exp":1000}"#);
        let token = format!("eyJhbGciOiJIUzI1NiJ9.{payload}.sig");
        assert!(jwt_is_expired(&token, 1000));
        assert!(jwt_is_expired(&token, 1001));
        assert!(!jwt_is_expired(&token, 999));
        assert!(!jwt_is_expired("not-a-jwt", 1000));
        let meta = auth_meta_sample();
        assert_eq!(meta["kind"], "meta");
        assert_eq!(meta["note_type"], "auth");
    }
}
