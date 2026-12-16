use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::orlaya_minimax_oauth::{self, AccessMode, MiniMaxSite};

const SIGN_SECRET: &str = "I*7Cf%WZ#S&%1RlZJ&C2";
const CHECKIN_QUERY: [(&str, &str); 3] = [
    ("device_platform", "web"),
    ("is_desktop", "1"),
    ("desktop_version", "0.6.12"),
];
const LEDGER_PAGE_SIZE: usize = 20;
const LEDGER_MAX_PAGES: usize = 10;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct MiniMaxIdentity {
    pub(super) real_user_id: String,
    pub(super) name: Option<String>,
    pub(super) email: Option<String>,
    pub(super) phone: Option<String>,
}

#[derive(Clone, Debug, Default)]
struct MembershipInfo {
    has_token_plan: Option<bool>,
    op_group_id: Option<String>,
    tier: Option<String>,
    balance: Option<f64>,
    unknown: bool,
}

#[derive(Debug)]
enum CallError {
    AuthRejected,
    OtherSite,
    Transport,
    Timeout,
    Http(u16, Option<Value>),
    Api,
}

impl CallError {
    fn is_unreached(&self) -> bool {
        matches!(self, Self::Transport)
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn encode_component(value: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn http_agent(timeout_read_secs: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(timeout_read_secs))
        .build()
}

fn clean_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains(['\r', '\n', '\0']))
        .map(str::to_owned)
}

fn parse_number(val: Option<&Value>) -> Option<f64> {
    let val = val?;
    let n = val.as_f64().or_else(|| {
        let s = val.as_str()?.replace(',', "");
        s.trim().parse::<f64>().ok()
    })?;
    n.is_finite().then_some(n)
}

fn parse_ledger_amount(val: Option<&Value>, clamp_negative: bool) -> Option<f64> {
    let val = val?;
    if let Some(n) = val.as_f64() {
        if !n.is_finite() {
            return None;
        }
        if clamp_negative && n < 0.0 {
            return Some(0.0);
        }
        return (n >= 0.0).then_some(n);
    }
    let text = val.as_str()?.replace(',', "");
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if clamp_negative && trimmed.starts_with('-') {
        let rest = &trimmed[1..];
        let parsed = rest.parse::<f64>().ok()?;
        return (parsed.is_finite() && parsed >= 0.0).then_some(0.0);
    }
    let parsed = trimmed.parse::<f64>().ok()?;
    (parsed.is_finite() && parsed >= 0.0).then_some(parsed)
}

pub(super) fn auth_meta_sample() -> Value {
    json!({"kind": "meta", "id": "meta-auth", "note_type": "auth"})
}

fn minimax_data_dir() -> Option<PathBuf> {
    std::env::var_os("MINIMAX_DATA_DIR")
        .or_else(|| std::env::var_os("MAVIS_DATA_DIR"))
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|path| path.join(".minimax")))
}

fn local_auth_file_paths(root: &std::path::Path) -> [(MiniMaxSite, PathBuf); 2] {
    [
        (
            MiniMaxSite::Cn,
            root.join("auth/prod/cn/mcode-public/auth.json"),
        ),
        (
            MiniMaxSite::En,
            root.join("auth/prod/en/mcode-public/auth.json"),
        ),
    ]
}

fn token_from_auth(body: &Value, now_ms: u64) -> Option<&str> {
    body.get("records")?
        .as_object()?
        .values()
        .filter(|entry| entry.get("clientId").and_then(Value::as_str) == Some("mcode-public"))
        .filter_map(|entry| {
            let expiry = entry.get("expiresAtMs")?.as_u64()?;
            let token = entry.get("accessToken")?.as_str()?;
            (expiry > now_ms && !token.is_empty()).then_some((expiry, token))
        })
        .max_by_key(|(expiry, _)| *expiry)
        .map(|(_, token)| token)
}

fn has_expired_auth_record(body: &Value, now_ms: u64) -> bool {
    body.get("records")
        .and_then(Value::as_object)
        .is_some_and(|records| {
            records.values().any(|entry| {
                entry.get("clientId").and_then(Value::as_str) == Some("mcode-public")
                    && entry
                        .get("accessToken")
                        .and_then(Value::as_str)
                        .is_some_and(|token| !token.is_empty())
                    && entry
                        .get("expiresAtMs")
                        .and_then(Value::as_u64)
                        .is_some_and(|expiry| expiry <= now_ms)
            })
        })
}

fn local_sessions() -> (Vec<(MiniMaxSite, String)>, bool) {
    let Some(root) = minimax_data_dir() else {
        return (Vec::new(), false);
    };
    let now = now_ms();
    let mut sessions = Vec::new();
    let mut saw_expired = false;
    for (site, path) in local_auth_file_paths(&root) {
        let Some(body) = std::fs::read(path)
            .ok()
            .filter(|bytes| bytes.len() <= 1_048_576)
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            continue;
        };
        if let Some(token) =
            token_from_auth(&body, now).filter(|token| !token.chars().any(char::is_control))
        {
            sessions.push((site, token.to_owned()));
        } else if has_expired_auth_record(&body, now) {
            saw_expired = true;
        }
    }
    (sessions, saw_expired)
}

pub(super) fn has_local_credentials() -> bool {
    let Some(root) = minimax_data_dir() else {
        return false;
    };
    local_auth_file_paths(&root)
        .iter()
        .any(|(_, path)| path.is_file())
}

pub(super) fn has_credentials() -> bool {
    match orlaya_minimax_oauth::access_mode() {
        AccessMode::Browser => orlaya_minimax_oauth::auth_status().authorized,
        AccessMode::Desktop => !local_sessions().0.is_empty(),
    }
}

pub(super) fn has_oauth_record() -> bool {
    orlaya_minimax_oauth::has_oauth_record()
}

fn build_signed_url_and_headers(
    host: &str,
    path: &str,
    site: MiniMaxSite,
    user_id: Option<&str>,
    extra_query: &[(&str, &str)],
    body_json: Option<&str>,
    now_millis: i64,
    tz_offset_secs: i32,
    os_name: &str,
) -> (String, String, String, String) {
    let seconds = now_millis / 1000;
    let language = if user_id.is_some() {
        site.lang()
    } else {
        "en"
    };
    let mut pairs: Vec<(&str, String)> = Vec::new();
    let has_extra = |key: &str| extra_query.iter().any(|(k, _)| *k == key);
    if !has_extra("device_platform") {
        let platform = if user_id.is_some() { "web" } else { "mcode" };
        pairs.push(("device_platform", platform.to_string()));
    }
    pairs.push(("biz_id", "3".to_string()));
    pairs.push(("app_id", "3001".to_string()));
    pairs.push(("version_code", "22201".to_string()));
    if user_id.is_some() && !has_extra("is_desktop") {
        pairs.push(("is_desktop", "1".to_string()));
        pairs.push(("desktop_version", "0.6.12".to_string()));
    }
    for (k, v) in extra_query {
        pairs.push((k, (*v).to_string()));
    }
    pairs.push(("unix", now_millis.to_string()));
    pairs.push(("timezone_offset", tz_offset_secs.to_string()));
    pairs.push(("sys_language", language.to_string()));
    pairs.push(("lang", language.to_string()));
    pairs.push(("device_id", "0".to_string()));
    pairs.push(("os_name", os_name.to_string()));
    pairs.push(("browser_name", "mcode".to_string()));
    pairs.push((
        "user_id",
        user_id
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or("0")
            .to_string(),
    ));
    pairs.push(("client", "mcode".to_string()));

    let query_string = pairs
        .iter()
        .map(|(k, v)| format!("{}={}", encode_component(k), encode_component(v)))
        .collect::<Vec<_>>()
        .join("&");
    let at = format!("{path}?{query_string}");
    let url = format!("{host}{at}");
    let timestamp_digest = md5::compute(now_millis.to_string());
    let body_for_yy = body_json.unwrap_or("{}");
    let yy = format!(
        "{:x}",
        md5::compute(format!(
            "{}_{}{timestamp_digest:x}ooui",
            encode_component(&at),
            body_for_yy
        ))
    );
    let body_for_sig = body_json.unwrap_or("");
    let signature = format!(
        "{:x}",
        md5::compute(format!("{seconds}{SIGN_SECRET}{body_for_sig}"))
    );
    (url, yy, seconds.to_string(), signature)
}

fn is_minimax_auth_rejected(body: &Value) -> bool {
    body.pointer("/statusInfo/code").and_then(Value::as_i64) == Some(1000048)
        || matches!(
            body.pointer("/base_resp/status_code").and_then(Value::as_i64),
            Some(1004 | 1000048)
        )
}

fn check_body_envelope(body: &Value) -> Result<(), CallError> {
    if is_minimax_auth_rejected(body) {
        return Err(CallError::AuthRejected);
    }
    if let Some(code) = body.pointer("/statusInfo/code").and_then(Value::as_i64) {
        if code != 0 {
            return Err(CallError::Api);
        }
    }
    if let Some(code) = body.pointer("/base_resp/status_code").and_then(Value::as_i64) {
        if code != 0 {
            return Err(CallError::Api);
        }
    }
    Ok(())
}

fn send_no_cross_host_redirects<F>(
    initial_url: &str,
    initial_method: &str,
    body_json: Option<&str>,
    apply_headers: F,
) -> Result<(u16, Value), CallError>
where
    F: Fn(ureq::Request) -> ureq::Request,
{
    let mut current =
        tauri::Url::parse(initial_url).map_err(|_| CallError::Transport)?;
    let mut method = initial_method.to_string();
    let mut payload = body_json;

    for hop in 0..=5 {
        let req = match method.as_str() {
            "POST" => ureq::AgentBuilder::new()
                .redirects(0)
                .timeout_connect(Duration::from_secs(4))
                .timeout_read(Duration::from_secs(12))
                .build()
                .post(current.as_str()),
            _ => ureq::AgentBuilder::new()
                .redirects(0)
                .timeout_connect(Duration::from_secs(4))
                .timeout_read(Duration::from_secs(12))
                .build()
                .get(current.as_str()),
        };
        let req = apply_headers(req);
        let outcome = if method == "POST" {
            if let Some(json_str) = payload {
                req.set("Content-Type", "application/json")
                    .send_string(json_str)
            } else {
                req.set("Content-Type", "application/json")
                    .send_string("{}")
            }
        } else {
            req.call()
        };

        match outcome {
            Ok(ok_resp) => {
                let status = ok_resp.status();
                let value = ok_resp.into_json::<Value>().map_err(|_| CallError::Api)?;
                return Ok((status, value));
            }
            Err(ureq::Error::Status(status, err_resp)) => {
                if (301..=308).contains(&status) && status != 304 && status != 305 && status != 306
                {
                    if let Some(location) = err_resp.header("location") {
                        let Ok(next_url) = current.join(location) else {
                            return Err(CallError::Http(status, None));
                        };
                        if next_url.host_str() != current.host_str() {
                            return Err(CallError::OtherSite);
                        }
                        if hop >= 5 {
                            return Err(CallError::Http(status, None));
                        }
                        if status != 307 && status != 308 && method != "GET" && method != "HEAD" {
                            method = "GET".to_string();
                            payload = None;
                        }
                        current = next_url;
                        continue;
                    }
                }
                let err_body = err_resp.into_json::<Value>().ok();
                return Err(CallError::Http(status, err_body));
            }
            Err(ureq::Error::Transport(transport)) => {
                let msg = transport.to_string();
                if matches!(transport.kind(), ureq::ErrorKind::Io)
                    && msg.to_ascii_lowercase().contains("timed out")
                {
                    return Err(CallError::Timeout);
                }
                return Err(CallError::Transport);
            }
        }
    }
    Err(CallError::Transport)
}

fn account_call(
    site: MiniMaxSite,
    token: &str,
    path: &str,
    user_id: Option<&str>,
    extra_query: &[(&str, &str)],
    post_body: Option<&Value>,
) -> Result<Value, CallError> {
    let os_name = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let now = chrono::Local::now();
    let millis = now.timestamp_millis();
    let tz = now.offset().local_minus_utc();
    let body_string = post_body.map(Value::to_string);
    let method = if post_body.is_some() { "POST" } else { "GET" };

    let call_host = |host: &str| -> Result<Value, CallError> {
        let (url, yy, ts, sig) = build_signed_url_and_headers(
            host,
            path,
            site,
            user_id,
            extra_query,
            body_string.as_deref(),
            millis,
            tz,
            os_name,
        );
        match send_no_cross_host_redirects(&url, method, body_string.as_deref(), |req| {
            req.set("Authorization", &format!("Bearer {token}"))
                .set("Accept", "application/json")
                .set("User-Agent", "MiniMaxCode")
                .set("yy", &yy)
                .set("x-timestamp", &ts)
                .set("x-signature", &sig)
        }) {
            Ok((_status, val)) => {
                check_body_envelope(&val)?;
                Ok(val)
            }
            Err(CallError::Http(401 | 403, _)) => Err(CallError::AuthRejected),
            Err(CallError::Http(status, Some(body))) => {
                if is_minimax_auth_rejected(&body) {
                    return Err(CallError::AuthRejected);
                }
                Err(CallError::Http(status, Some(body)))
            }
            Err(other) => Err(other),
        }
    };

    match call_host(site.agent_host()) {
        Ok(val) => Ok(val),
        Err(err) if err.is_unreached() => {
            if let Some(fallback) = site.agent_fallback_host() {
                call_host(fallback)
            } else {
                Err(err)
            }
        }
        Err(err) => Err(err),
    }
}

fn platform_get(
    agent: &ureq::Agent,
    site: MiniMaxSite,
    token: &str,
    path: &str,
    op_group_id: Option<&str>,
) -> Result<Value, CallError> {
    let url = format!("{}{path}", site.platform_host());
    let _ = agent;
    match send_no_cross_host_redirects(&url, "GET", None, |mut req| {
        req = req
            .set("Authorization", &format!("Bearer {token}"))
            .set("Accept", "application/json");
        if let Some(group) = op_group_id {
            req = req.set("X-Group-Id", group);
        }
        req
    }) {
        Ok((_status, val)) => {
            check_body_envelope(&val)?;
            Ok(val)
        }
        Err(CallError::Http(401 | 403, _)) => Err(CallError::AuthRejected),
        Err(CallError::Http(status, Some(body))) => {
            if is_minimax_auth_rejected(&body) {
                return Err(CallError::AuthRejected);
            }
            Err(CallError::Http(status, Some(body)))
        }
        Err(other) => Err(other),
    }
}

const IDENTITY_POINTERS: [&str; 8] = [
    "/data/userInfo",
    "/data/user_info",
    "/userInfo",
    "/user_info",
    "/data/user",
    "/user",
    "/data",
    "",
];

fn identity_containers(root: &Value) -> Vec<&Value> {
    IDENTITY_POINTERS
        .iter()
        .filter_map(|ptr| {
            if ptr.is_empty() {
                root.is_object().then_some(root)
            } else {
                root.pointer(ptr).filter(|v| v.is_object())
            }
        })
        .collect()
}

fn clean_id_or_str(val: Option<&Value>) -> Option<String> {
    val.and_then(|v| {
        v.as_str()
            .map(str::trim)
            .map(str::to_owned)
            .or_else(|| v.as_u64().map(|n| n.to_string()))
    })
    .filter(|s| !s.is_empty() && !s.contains(['\r', '\n', '\0']))
}

fn pick_identity_value(
    containers: &[&Value],
    keys: &[&str],
    allow_numeric_id: bool,
    exclude: Option<&str>,
) -> Option<String> {
    for container in containers {
        for key in keys {
            let val = container.get(*key);
            let candidate = if allow_numeric_id {
                clean_id_or_str(val)
            } else {
                clean_str(val)
            };
            if let Some(text) = candidate {
                if exclude.is_some_and(|uid| text == uid) {
                    continue;
                }
                return Some(text);
            }
        }
    }
    None
}

pub(super) fn mask_phone(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains(['\r', '\n', '\0']) {
        return None;
    }
    if trimmed.contains('*') {
        return Some(trimmed.to_string());
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() >= 7 {
        let head: String = chars[..3].iter().collect();
        let tail: String = chars[chars.len() - 4..].iter().collect();
        Some(format!("{head}****{tail}"))
    } else {
        Some(trimmed.to_string())
    }
}

pub(super) fn extract_identity_from_payload(
    payload: &Value,
    uid_hint: Option<&str>,
) -> MiniMaxIdentity {
    let containers = identity_containers(payload);
    let uid = pick_identity_value(
        &containers,
        &[
            "realUserID",
            "real_user_id",
            "realUserId",
            "userID",
            "user_id",
            "uid",
            "id",
        ],
        true,
        None,
    )
    .or_else(|| {
        uid_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    })
    .unwrap_or_default();

    let exclude = (!uid.is_empty()).then_some(uid.as_str());
    // Skip placeholder names equal to the numeric UID so real nickname keys still win
    let name = pick_identity_value(
        &containers,
        &[
            "nickName",
            "nickname",
            "nick_name",
            "userNickName",
            "user_nick_name",
            "userNick",
            "user_nick",
            "displayName",
            "display_name",
            "name",
            "userName",
            "user_name",
            "accountName",
            "account_name",
            "preferred_username",
        ],
        false,
        exclude,
    );
    let email = pick_identity_value(
        &containers,
        &["userEmail", "email", "userMail", "user_email", "mail"],
        false,
        exclude,
    )
    .filter(|v| v.contains('@'));
    let phone = pick_identity_value(
        &containers,
        &[
            "userPhone",
            "phone",
            "phoneNumber",
            "phone_number",
            "mobile",
            "userMobile",
            "user_mobile",
            "tel",
            "telephone",
        ],
        false,
        exclude,
    )
    .and_then(|v| mask_phone(&v));

    MiniMaxIdentity {
        real_user_id: uid,
        name,
        email,
        phone,
    }
}

fn merge_identity(base: &mut MiniMaxIdentity, extra: MiniMaxIdentity) {
    if base.real_user_id.is_empty() && !extra.real_user_id.is_empty() {
        base.real_user_id = extra.real_user_id;
    }
    if base.name.is_none() {
        base.name = extra.name;
    }
    if base.email.is_none() {
        base.email = extra.email;
    }
    if base.phone.is_none() {
        base.phone = extra.phone;
    }
}

pub(super) fn resolve_account_label(
    identity: Option<&MiniMaxIdentity>,
    claim_nickname: Option<&str>,
    claim_email: Option<&str>,
    claim_phone: Option<&str>,
    claim_account: &str,
) -> String {
    let uid = identity
        .map(|id| id.real_user_id.as_str())
        .filter(|s| !s.is_empty());
    let clean_claim = |raw: Option<&str>| -> Option<String> {
        let trimmed = raw?.trim();
        if trimmed.is_empty() || trimmed.contains(['\r', '\n', '\0']) {
            return None;
        }
        if uid.is_some_and(|u| trimmed == u) {
            return None;
        }
        Some(trimmed.to_string())
    };

    if let Some(id) = identity {
        if let Some(name) = id.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return name.to_string();
        }
    }
    if let Some(name) = clean_claim(claim_nickname) {
        return name;
    }
    if let Some(id) = identity {
        if let Some(email) = id.email.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return email.to_string();
        }
    }
    if let Some(email) = clean_claim(claim_email).filter(|v| v.contains('@')) {
        return email;
    }
    if let Some(id) = identity {
        if let Some(phone) = id.phone.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return phone.to_string();
        }
    }
    if let Some(phone) = clean_claim(claim_phone).and_then(|v| mask_phone(&v)) {
        return phone;
    }
    if let Some(u) = uid {
        return u.to_string();
    }
    claim_account.trim().to_string()
}

fn fetch_oauth_userinfo(site: MiniMaxSite, token: &str) -> Result<Value, CallError> {
    let url = format!("{}/oauth2/userinfo", site.account_host());
    let (_status, val) = send_no_cross_host_redirects(&url, "GET", None, |req| {
        req.set("Authorization", &format!("Bearer {token}"))
            .set("Accept", "application/json")
    })?;
    check_body_envelope(&val)?;
    Ok(val)
}

pub(super) fn fetch_identity_with_token(
    site: MiniMaxSite,
    token: &str,
) -> Option<MiniMaxIdentity> {
    fetch_identity_result(site, token).ok()
}

fn fetch_identity_result(site: MiniMaxSite, token: &str) -> Result<MiniMaxIdentity, CallError> {
    let account = account_call(site, token, "/v1/api/user/info", None, &[], None)?;
    let mut identity = extract_identity_from_payload(&account, None);
    if identity.real_user_id.is_empty() {
        return Err(CallError::Api);
    }

    if identity.name.is_none() {
        let uid = identity.real_user_id.clone();
        if let Ok(detailed) = account_call(site, token, "/v1/api/user/info", Some(&uid), &[], None) {
            merge_identity(
                &mut identity,
                extract_identity_from_payload(&detailed, Some(&uid)),
            );
        }
        if identity.name.is_none() {
            if let Ok(userinfo) = fetch_oauth_userinfo(site, token) {
                merge_identity(
                    &mut identity,
                    extract_identity_from_payload(&userinfo, Some(&uid)),
                );
            }
        }
        if identity.name.is_none() {
            if let Ok(extra) = account_call(
                site,
                token,
                "/matrix/api/v1/user/get_user_extra_info",
                Some(&uid),
                &[],
                Some(&json!({})),
            ) {
                merge_identity(
                    &mut identity,
                    extract_identity_from_payload(&extra, Some(&uid)),
                );
            }
        }
        if identity.name.is_none() {
            let agent = http_agent(6);
            if let Ok(platform) = platform_get(&agent, site, token, "/v1/api/user/info", None) {
                merge_identity(
                    &mut identity,
                    extract_identity_from_payload(&platform, Some(&uid)),
                );
            }
        }
    }

    Ok(identity)
}



fn membership_of(value: &Value) -> MembershipInfo {
    let data = value.get("data");
    let pick = |key: &str| value.get(key).or_else(|| data.and_then(|d| d.get(key)));
    let has_token_plan = pick("has_token_plan").and_then(Value::as_bool);
    let op_group_id = clean_str(pick("op_group_id"));
    let tier = clean_str(pick("token_plan_tier"));
    let balance = pick("op_credit_summary")
        .and_then(|sum| sum.get("total_remaining_amount"))
        .and_then(|v| parse_number(Some(v)))
        .or_else(|| parse_number(pick("opcredit_balance")));
    MembershipInfo {
        has_token_plan,
        op_group_id,
        tier,
        balance,
        unknown: false,
    }
}

fn fetch_membership(
    site: MiniMaxSite,
    token: &str,
    user_id: &str,
) -> Result<MembershipInfo, CallError> {
    let extra_res = account_call(
        site,
        token,
        "/matrix/api/v1/user/get_user_extra_info",
        Some(user_id),
        &[],
        Some(&json!({})),
    );
    let mut workspace: Option<(Value, MembershipInfo)> = None;
    let extra_err = match extra_res {
        Ok(env) => {
            let list = env
                .get("workspaces")
                .or_else(|| env.pointer("/data/workspaces"))
                .and_then(Value::as_array);
            if let Some(items) = list {
                for item in items {
                    if parse_number(item.get("workspace_type")).map(|n| n as i64) != Some(0) {
                        continue;
                    }
                    if let Some(id) = item.get("workspace_id") {
                        if !id.is_null() {
                            workspace = Some((id.clone(), membership_of(item)));
                            break;
                        }
                    }
                }
            }
            None
        }
        Err(CallError::AuthRejected | CallError::OtherSite) => {
            return Err(extra_res.unwrap_err());
        }
        Err(err) => Some(err),
    };

    if let Some((ws_id, ws_info)) = workspace {
        match account_call(
            site,
            token,
            "/matrix/api/v1/commerce/get_membership_info",
            Some(user_id),
            &[],
            Some(&json!({ "workspace_id": ws_id })),
        ) {
            Ok(env) => {
                let m = membership_of(&env);
                let has = if ws_info.has_token_plan == Some(true) || m.has_token_plan == Some(true)
                {
                    Some(true)
                } else if ws_info.has_token_plan == Some(false)
                    || m.has_token_plan == Some(false)
                {
                    Some(false)
                } else {
                    None
                };
                return Ok(MembershipInfo {
                    has_token_plan: has,
                    op_group_id: ws_info.op_group_id.or(m.op_group_id),
                    tier: m.tier.or(ws_info.tier),
                    balance: m.balance.or(ws_info.balance),
                    unknown: false,
                });
            }
            Err(CallError::AuthRejected | CallError::OtherSite) => {
                return Err(CallError::AuthRejected);
            }
            Err(_) => return Ok(ws_info),
        }
    }

    if let Some(err) = extra_err {
        match account_call(
            site,
            token,
            "/matrix/api/v1/commerce/get_membership_info",
            Some(user_id),
            &[],
            Some(&json!({})),
        ) {
            Ok(env) => return Ok(membership_of(&env)),
            Err(CallError::AuthRejected | CallError::OtherSite) => {
                return Err(CallError::AuthRejected);
            }
            Err(CallError::Http(404, _)) if matches!(err, CallError::Http(404, _)) => {
                return Ok(MembershipInfo {
                    unknown: true,
                    ..Default::default()
                });
            }
            Err(_) => return Ok(MembershipInfo::default()),
        }
    }

    Ok(MembershipInfo::default())
}

fn membership_plan_label(info: &MembershipInfo) -> Option<String> {
    if info.has_token_plan == Some(true) {
        if let Some(tier) = info.tier.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let lower = tier.to_ascii_lowercase();
            let prefix = if matches!(lower.as_str(), "plus" | "max" | "ultra") {
                "Token Plan "
            } else {
                "M Plan "
            };
            return Some(format!("{prefix}{tier}"));
        }
        return Some("M Plan".to_string());
    }
    if info.unknown {
        return None;
    }
    Some("Free".to_string())
}

fn fetch_plan_windows(
    agent: &ureq::Agent,
    site: MiniMaxSite,
    token: &str,
    op_group_id: &str,
) -> Result<Vec<Value>, CallError> {
    if let Ok(body) = platform_get(
        agent,
        site,
        token,
        "/backend/account/token_plan/remains_percent",
        Some(op_group_id),
    ) {
        let rows = minimax_windows(&body);
        if !rows.is_empty() {
            return Ok(rows);
        }
    }
    let body = platform_get(
        agent,
        site,
        token,
        "/v1/api/openplatform/coding_plan/remains",
        Some(op_group_id),
    )?;
    Ok(minimax_windows(&body))
}

fn ledger_batches(site: MiniMaxSite, token: &str, user_id: &str) -> Result<Option<Vec<Value>>, CallError> {
    let mut batches = Vec::new();
    for page in 1..=LEDGER_MAX_PAGES {
        let page_str = page.to_string();
        let size_str = LEDGER_PAGE_SIZE.to_string();
        let query = [
            CHECKIN_QUERY[0],
            CHECKIN_QUERY[1],
            CHECKIN_QUERY[2],
            ("page_number", page_str.as_str()),
            ("page_size", size_str.as_str()),
            ("include_expired", "true"),
        ];
        let env = account_call(
            site,
            token,
            "/minimax-cloud/api/v1/credit/details",
            Some(user_id),
            &query,
            None,
        )?;
        let container = if env.get("details").is_some_and(Value::is_array) {
            Some(&env)
        } else {
            env.get("data").filter(|d| d.is_object())
        };
        let Some(data) = container else {
            return Ok(None);
        };
        let Some(details) = data.get("details").and_then(Value::as_array) else {
            return Ok(None);
        };
        let Some(total_count) = data
            .get("total_count")
            .and_then(|v| v.as_u64().or_else(|| v.as_i64().and_then(|n| u64::try_from(n).ok())))
        else {
            return Ok(None);
        };
        batches.extend(details.iter().cloned());
        if batches.len() >= total_count as usize || details.is_empty() {
            return Ok((batches.len() >= total_count as usize).then_some(batches));
        }
    }
    Ok(None)
}

fn credits_window_sample(batches: &[Value], now: u64) -> Option<Value> {
    let mut total = 0.0_f64;
    let mut left = 0.0_f64;
    let mut soonest: Option<(u64, f64)> = None;

    for batch in batches {
        let credit_type = batch.get("credit_type").and_then(Value::as_i64);
        if !matches!(credit_type, Some(1 | 2)) {
            continue;
        }
        let granted = parse_ledger_amount(batch.get("granted_amount"), false)?;
        let rest = parse_ledger_amount(batch.get("remaining_amount"), true)?;
        let expire_at = batch.get("expire_at_ms").and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_i64().and_then(|n| u64::try_from(n).ok()))
                .or_else(|| v.as_str()?.trim().parse::<u64>().ok())
        })?;
        if expire_at <= now {
            continue;
        }
        total += granted;
        left += rest.min(granted);
        if rest > 0.0 {
            let replace = match soonest {
                None => true,
                Some((cur_exp, _)) => expire_at < cur_exp,
            };
            if replace {
                soonest = Some((expire_at, rest));
            }
        }
    }

    if !(total > 0.0) {
        return None;
    }

    let used = (total - left).max(0.0);
    let used_percent = ((used / total) * 100.0).clamp(0.0, 100.0);
    let mut sample = json!({
        "id": "credits",
        "label": "Account credits",
        "used_percent": used_percent,
        "actual_total": round2(total),
        "actual_remaining": round2(left),
        "actual_used": round2(used),
        "window_minutes": 0,
        "resets_at_ms": soonest.map(|(exp, _)| exp).unwrap_or(0),
    });
    if let Some((_, expiring_amount)) = soonest {
        if expiring_amount > 0.0 {
            sample["expiring_remaining"] = json!(round2(expiring_amount));
        }
    }
    Some(sample)
}

fn minimax_today(body: &Value) -> Option<(i64, i64)> {
    if body
        .pointer("/base_resp/status_code")
        .and_then(Value::as_i64)?
        != 0
    {
        return None;
    }
    let days = body.pointer("/data/days")?.as_array()?;
    if days.len() != 7 {
        return None;
    }
    let mut numbers = HashSet::new();
    let mut today = None;
    let mut claimable = 0;
    for day in days {
        let number = day
            .get("day_no")?
            .as_i64()
            .filter(|number| (1..=7).contains(number))?;
        let status = day
            .get("status")?
            .as_i64()
            .filter(|status| (1..=4).contains(status))?;
        if !numbers.insert(number) {
            return None;
        }
        if status == 2 {
            claimable += 1;
        }
        if day.get("is_today")?.as_bool()? && today.replace((number, status)).is_some() {
            return None;
        }
    }
    if claimable > 1 {
        return None;
    }
    today
}

fn minimax_claim<F>(status: &Value, mut send: F) -> Option<Result<(bool, String), String>>
where
    F: FnMut() -> Result<Value, String>,
{
    let (day, state) = minimax_today(status)?;
    match state {
        3 => Some(Ok((true, "Already checked in today".into()))),
        2 => Some((|| {
            let claim = send()?;
            let result = claim.pointer("/data/claim_result").and_then(Value::as_i64);
            let panel = json!({
                "base_resp": {"status_code": claim.pointer("/base_resp/status_code")},
                "data": claim.pointer("/data/panel")
            });
            if matches!(result, Some(1 | 2))
                && claim.pointer("/data/day_no").and_then(Value::as_i64) == Some(day)
                && claim
                    .pointer("/data/claim_id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| !id.is_empty())
                && minimax_today(&panel) == Some((day, 3))
            {
                Ok((true, "Checked in today".into()))
            } else {
                Err(
                    "MiniMax Code did not confirm check-in; refresh its status before retrying"
                        .into(),
                )
            }
        })()),
        _ => None,
    }
}

fn minimax_is_claimed_today(status: &Value) -> bool {
    matches!(minimax_today(status), Some((_, 3)))
}

fn minimax_checkin_sample(status: &Value) -> Option<Value> {
    minimax_is_claimed_today(status).then(|| {
        json!({
            "id": "checkin",
            "label": "Checked in today",
            "used_percent": 0,
            "window_minutes": 0,
            "resets_at_ms": 0,
        })
    })
}

fn minimax_windows(body: &Value) -> Vec<Value> {
    if body
        .pointer("/base_resp/status_code")
        .and_then(Value::as_i64)
        .is_some_and(|code| code != 0)
    {
        return Vec::new();
    }
    let Some(models) = body.get("model_remains").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    for model in models {
        let Some(name) = model
            .get("model_name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        for (id, remain, used_pct_key, status, start, end, fallback) in [
            (
                "interval",
                "current_interval_remaining_percent",
                "current_interval_used_percent",
                "current_interval_status",
                "start_time",
                "end_time",
                0,
            ),
            (
                "weekly",
                "current_weekly_remaining_percent",
                "current_weekly_used_percent",
                "current_weekly_status",
                "weekly_start_time",
                "weekly_end_time",
                10080,
            ),
        ] {
            let state = model.get(status).and_then(Value::as_i64).unwrap_or(0);
            if state == 3 {
                continue;
            }
            let used_percent = if state == 2 {
                100.0
            } else if let Some(used_pct) = parse_number(model.get(used_pct_key)) {
                used_pct.clamp(0.0, 100.0)
            } else if let Some(n) = model
                .get(remain)
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite())
            {
                100.0 - n.clamp(0.0, 100.0)
            } else {
                continue;
            };
            let timestamp = |key| {
                model
                    .get(key)
                    .and_then(Value::as_i64)
                    .filter(|n| *n > 0)
                    .map(|n| {
                        if n < 1_000_000_000_000 {
                            n.saturating_mul(1000)
                        } else {
                            n
                        }
                    })
                    .unwrap_or(0)
            };
            let begin = timestamp(start);
            let reset = timestamp(end);
            let minutes = if reset > begin && begin > 0 {
                (reset - begin) / 60_000
            } else {
                fallback
            };
            rows.push(json!({
                "id": format!("{name}:{id}"),
                "label": format!("{name} {id}"),
                "used_percent": used_percent,
                "window_minutes": minutes,
                "resets_at_ms": reset,
            }));
        }
    }
    rows
}

fn fetch_with_session(
    site: MiniMaxSite,
    token: &str,
    cached_user_id: Option<&str>,
) -> Result<Vec<Value>, CallError> {
    let agent = http_agent(10);
    let user_id = if let Some(uid) = cached_user_id.map(str::trim).filter(|s| !s.is_empty()) {
        uid.to_owned()
    } else {
        fetch_identity_result(site, token)?.real_user_id
    };

    let membership = fetch_membership(site, token, &user_id)?;
    let plan_label = membership_plan_label(&membership);
    let mut rows = Vec::new();

    if membership.has_token_plan == Some(true) {
        if let Some(group) = membership.op_group_id.as_deref() {
            match fetch_plan_windows(&agent, site, token, group) {
                Ok(plan_rows) => rows.extend(plan_rows),
                Err(CallError::AuthRejected | CallError::OtherSite) => {
                    return Err(CallError::AuthRejected);
                }
                Err(_) => {}
            }
        }
    }

    let now = now_ms();
    let mut added_credits = false;
    match ledger_batches(site, token, &user_id) {
        Ok(Some(batches)) => {
            if let Some(credits_row) = credits_window_sample(&batches, now) {
                rows.push(credits_row);
                added_credits = true;
            }
        }
        Ok(None) => {}
        Err(CallError::AuthRejected | CallError::OtherSite) => {
            return Err(CallError::AuthRejected);
        }
        Err(_) => {}
    }

    if !added_credits {
        if let Some(balance) = membership.balance.filter(|b| b.is_finite() && *b >= 0.0) {
            rows.push(json!({
                "kind": "balance",
                "balance": balance,
                "unit": "credits",
                "label": "Account credits",
                "id": "credits",
            }));
        }
    }

    match account_call(
        site,
        token,
        "/minimax-cloud/api/v1/signin/status",
        Some(&user_id),
        &CHECKIN_QUERY,
        None,
    ) {
        Ok(status) => {
            if let Some(checkin) = minimax_checkin_sample(&status) {
                rows.push(checkin);
            }
        }
        Err(CallError::AuthRejected | CallError::OtherSite) => {
            return Err(CallError::AuthRejected);
        }
        Err(_) => {}
    }

    if let Some(plan) = plan_label {
        if let Some(first_row) = rows.first_mut().and_then(Value::as_object_mut) {
            first_row.insert("plan".to_string(), json!(plan));
        } else {
            rows.push(json!({ "kind": "meta", "id": "meta-plan", "plan": plan }));
        }
    }

    Ok(rows)
}

fn backfill_browser_identity(session: &orlaya_minimax_oauth::OAuthSession, force: bool) {
    let now = now_ms() as i64;
    if !orlaya_minimax_oauth::should_refresh_identity_label(session, force, now) {
        return;
    }
    let (claim_nickname, claim_email, claim_phone, claim_account) =
        orlaya_minimax_oauth::token_identity_hints(&session.access_token);
    if let Ok(identity) = fetch_identity_result(session.site, &session.access_token) {
        let next_label = resolve_account_label(
            Some(&identity),
            claim_nickname.as_deref(),
            claim_email.as_deref(),
            claim_phone.as_deref(),
            session
                .real_user_id
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or(&claim_account),
        );
        let _ = orlaya_minimax_oauth::update_account_identity(
            None,
            &session.access_token,
            (!identity.real_user_id.is_empty()).then_some(identity.real_user_id.as_str()),
            (!next_label.is_empty()).then_some(next_label.as_str()),
            now,
        );
    } else {
        let next_label = resolve_account_label(
            None,
            claim_nickname.as_deref(),
            claim_email.as_deref(),
            claim_phone.as_deref(),
            "",
        );
        let _ = orlaya_minimax_oauth::update_account_identity(
            None,
            &session.access_token,
            None,
            (!next_label.is_empty()).then_some(next_label.as_str()),
            now,
        );
    }
}

fn fetch_browser_mode(force: bool) -> Vec<Value> {
    let status = orlaya_minimax_oauth::auth_status();
    if !status.authorized {
        return Vec::new();
    }
    let Some(session) = orlaya_minimax_oauth::fresh_session(false, None) else {
        return vec![auth_meta_sample()];
    };
    backfill_browser_identity(&session, force);
    match fetch_with_session(
        session.site,
        &session.access_token,
        session.real_user_id.as_deref(),
    ) {
        Ok(rows) => rows,
        Err(CallError::AuthRejected) => {
            let Some(refreshed) =
                orlaya_minimax_oauth::fresh_session(true, Some(&session.access_token))
            else {
                return vec![auth_meta_sample()];
            };
            backfill_browser_identity(&refreshed, force);
            fetch_with_session(
                refreshed.site,
                &refreshed.access_token,
                refreshed.real_user_id.as_deref(),
            )
            .unwrap_or_else(|err| {
                if matches!(err, CallError::AuthRejected) {
                    vec![auth_meta_sample()]
                } else {
                    Vec::new()
                }
            })
        }
        Err(_) => Vec::new(),
    }
}

fn fetch_desktop_mode() -> Vec<Value> {
    let (sessions, saw_expired) = local_sessions();
    let mut rows = Vec::new();
    let mut saw_auth_error = saw_expired;
    for (site, token) in sessions {
        match fetch_with_session(site, &token, None) {
            Ok(session_rows) => rows.extend(session_rows),
            Err(CallError::AuthRejected) => saw_auth_error = true,
            Err(_) => {}
        }
    }
    if rows.is_empty() && saw_auth_error {
        return vec![auth_meta_sample()];
    }
    rows
}

pub(super) fn fetch(force: bool) -> Vec<Value> {
    match orlaya_minimax_oauth::access_mode() {
        AccessMode::Browser => fetch_browser_mode(force),
        AccessMode::Desktop => fetch_desktop_mode(),
    }
}

fn checkin_with_session(
    site: MiniMaxSite,
    token: &str,
    cached_user_id: Option<&str>,
) -> Result<Result<(bool, String), String>, CallError> {
    let user_id = if let Some(uid) = cached_user_id.map(str::trim).filter(|s| !s.is_empty()) {
        uid.to_owned()
    } else {
        fetch_identity_result(site, token)?.real_user_id
    };
    let status = account_call(
        site,
        token,
        "/minimax-cloud/api/v1/signin/status",
        Some(&user_id),
        &CHECKIN_QUERY,
        None,
    )?;
    if let Some(result) = minimax_claim(&status, || {
        account_call(
            site,
            token,
            "/minimax-cloud/api/v1/signin/claim",
            Some(&user_id),
            &CHECKIN_QUERY,
            Some(&json!({})),
        )
        .map_err(|err| match err {
            CallError::AuthRejected => {
                "MiniMax Code session has expired; please sign in again".to_string()
            }
            _ => "MiniMax Code check-in could not be confirmed; refresh its status before retrying"
                .to_string(),
        })
    }) {
        return Ok(result);
    }
    Ok(Err(
        "MiniMax Code could not read the account or check-in status".into(),
    ))
}

fn checkin_browser_mode() -> Result<(bool, String), String> {
    let auth = orlaya_minimax_oauth::auth_status();
    if !auth.authorized {
        return Err(if auth.expired {
            "MiniMax Code authorization expired; please re-authorize in browser".to_string()
        } else {
            "MiniMax Code browser authorization is required; sign in in browser first".to_string()
        });
    }
    let Some(session) = orlaya_minimax_oauth::fresh_session(false, None) else {
        return Err("MiniMax Code authorization expired; please re-authorize in browser".into());
    };
    match checkin_with_session(
        session.site,
        &session.access_token,
        session.real_user_id.as_deref(),
    ) {
        Ok(res) => res,
        Err(CallError::AuthRejected) => {
            let Some(refreshed) =
                orlaya_minimax_oauth::fresh_session(true, Some(&session.access_token))
            else {
                return Err(
                    "MiniMax Code authorization expired; please re-authorize in browser".into(),
                );
            };
            match checkin_with_session(
                refreshed.site,
                &refreshed.access_token,
                refreshed.real_user_id.as_deref(),
            ) {
                Ok(res) => res,
                Err(CallError::AuthRejected) => Err(
                    "MiniMax Code authorization expired; please re-authorize in browser".into(),
                ),
                Err(_) => Err("MiniMax Code could not read the account or check-in status".into()),
            }
        }
        Err(_) => Err("MiniMax Code could not read the account or check-in status".into()),
    }
}

fn checkin_desktop_mode() -> Result<(bool, String), String> {
    let (sessions, saw_expired) = local_sessions();
    if sessions.is_empty() {
        return Err(if saw_expired {
            "MiniMax Code session has expired; open MiniMax Code to refresh your login".into()
        } else {
            "MiniMax Code session was not found".into()
        });
    }
    let mut saw_auth_error = saw_expired;
    for (site, token) in sessions {
        match checkin_with_session(site, &token, None) {
            Ok(res) => return res,
            Err(CallError::AuthRejected) => saw_auth_error = true,
            Err(_) => {}
        }
    }
    if saw_auth_error {
        return Err(
            "MiniMax Code session has expired; open MiniMax Code to refresh your login".into(),
        );
    }
    Err("MiniMax Code could not read the account or check-in status".into())
}

pub(super) fn checkin() -> Result<(bool, String), String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = match LOCK.lock() {
        Ok(guard) => guard,
        Err(_) => return Err("MiniMax Code check-in is unavailable".into()),
    };
    match orlaya_minimax_oauth::access_mode() {
        AccessMode::Browser => checkin_browser_mode(),
        AccessMode::Desktop => checkin_desktop_mode(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_unexpired_mcode_record() {
        let body = json!({
            "records": {
                "a": {"clientId": "mcode-public", "expiresAtMs": 50, "accessToken": "expired"},
                "b": {"clientId": "mcode-public", "expiresAtMs": 150, "accessToken": "valid"},
                "c": {"clientId": "other", "expiresAtMs": 300, "accessToken": "wrong"}
            }
        });
        assert_eq!(token_from_auth(&body, 100), Some("valid"));
        assert_eq!(token_from_auth(&body, 200), None);
        assert!(has_expired_auth_record(&body, 200));
        assert!(!has_expired_auth_record(
            &json!({"records": {"c": {"clientId": "other", "expiresAtMs": 10, "accessToken": "wrong"}}}),
            200
        ));
    }

    #[test]
    fn minimax_claim_requires_today_and_does_not_retry_an_unconfirmed_post() {
        let panel = |today_status| {
            json!({
                "days": (1..=7)
                    .map(|day| json!({"day_no": day, "is_today": day == 1, "status": if day == 1 { today_status } else { 1 }}))
                    .collect::<Vec<_>>()
            })
        };
        let status = json!({"base_resp": {"status_code": 0}, "data": panel(2)});
        let success = json!({
            "base_resp": {"status_code": 0},
            "data": {"claim_result": 1, "claim_id": "claim", "day_no": 1, "panel": panel(3)}
        });
        let mut calls = 0;
        let result = minimax_claim(&status, || {
            calls += 1;
            Ok(success.clone())
        })
        .unwrap();
        assert!(result.unwrap().0);
        assert_eq!(calls, 1);
        let failed = minimax_claim(&status, || {
            calls += 1;
            Err("uncertain".into())
        })
        .unwrap();
        assert!(failed.is_err());
        assert_eq!(calls, 2);
        let done = json!({"base_resp": {"status_code": 0}, "data": panel(3)});
        assert!(
            minimax_claim(&done, || panic!("already claimed"))
                .unwrap()
                .unwrap()
                .0
        );
        let mut ambiguous = status.clone();
        ambiguous["data"]["days"][1]["is_today"] = json!(true);
        assert!(minimax_claim(&ambiguous, || panic!("ambiguous status")).is_none());
        assert!(
            minimax_claim(&status, || Ok(json!({"base_resp": {"status_code": 0}, "data": {"claim_result": 1}})))
                .unwrap()
                .is_err()
        );
    }

    #[test]
    fn parses_only_present_and_active_windows() {
        let body = json!({
            "base_resp": {"status_code": 0},
            "model_remains": [{
                "model_name": "general",
                "current_interval_remaining_percent": 75,
                "start_time": 1700000000_i64,
                "end_time": 1700018000_i64,
                "current_weekly_status": 3
            }]
        });
        let rows = minimax_windows(&body);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["used_percent"], 25.0);
        assert_eq!(rows[0]["window_minutes"], 300);
        assert_eq!(rows[0]["resets_at_ms"], 1700018000000_i64);
        assert!(
            minimax_windows(&json!({"base_resp": {"status_code": 1}, "model_remains": []}))
                .is_empty()
        );
    }

    #[test]
    fn emits_checkin_sample_only_when_today_is_claimed() {
        let panel = |today_status| {
            json!({
                "base_resp": {"status_code": 0},
                "data": {
                    "days": (1..=7)
                        .map(|day| json!({"day_no": day, "is_today": day == 6, "status": if day == 6 { today_status } else { 1 }}))
                        .collect::<Vec<_>>()
                }
            })
        };
        assert!(minimax_checkin_sample(&panel(2)).is_none());
        let claimed = minimax_checkin_sample(&panel(3)).unwrap();
        assert_eq!(claimed["id"], "checkin");
        assert_eq!(claimed["label"], "Checked in today");
    }

    #[test]
    fn calculates_credits_window_with_live_batches_and_soonest_expiry() {
        let batches = vec![
            json!({"credit_type": 1, "granted_amount": "1,000.00", "remaining_amount": "900", "expire_at_ms": 5000_u64}),
            json!({"credit_type": 2, "granted_amount": "800", "remaining_amount": "15.29", "expire_at_ms": 2000_u64}),
            json!({"credit_type": 2, "granted_amount": "400", "remaining_amount": "400", "expire_at_ms": 500_u64}),
            json!({"credit_type": 9, "granted_amount": "999", "remaining_amount": "999", "expire_at_ms": 9999_u64}),
        ];
        let sample = credits_window_sample(&batches, 1000).unwrap();
        assert_eq!(sample["id"], "credits");
        assert_eq!(sample["actual_total"], 1800.0);
        assert_eq!(sample["actual_remaining"], 915.29);
        assert_eq!(sample["actual_used"], 884.71);
        assert_eq!(sample["resets_at_ms"], 2000_u64);
        assert_eq!(sample["expiring_remaining"], 15.29);
    }

    #[test]
    fn identifies_free_vs_token_plan_membership() {
        let free = MembershipInfo {
            has_token_plan: Some(false),
            op_group_id: Some("g1".into()),
            ..Default::default()
        };
        assert_eq!(membership_plan_label(&free).as_deref(), Some("Free"));
        let paid = MembershipInfo {
            has_token_plan: Some(true),
            tier: Some("Max".into()),
            ..Default::default()
        };
        assert_eq!(
            membership_plan_label(&paid).as_deref(),
            Some("Token Plan Max")
        );
    }

    #[test]
    fn prefers_nickname_over_email_masked_phone_and_uid() {
        let with_nickname = extract_identity_from_payload(
            &json!({
                "data": {
                    "userInfo": {
                        "realUserID": "485564352740995081",
                        "userName": "485564352740995081",
                        "nickName": "MiniMaxer",
                        "userEmail": "user@example.com",
                        "userPhone": "13812345678"
                    }
                }
            }),
            None,
        );
        assert_eq!(with_nickname.real_user_id, "485564352740995081");
        assert_eq!(with_nickname.name.as_deref(), Some("MiniMaxer"));
        assert_eq!(with_nickname.email.as_deref(), Some("user@example.com"));
        assert_eq!(with_nickname.phone.as_deref(), Some("138****5678"));
        assert_eq!(
            resolve_account_label(Some(&with_nickname), None, None, None, ""),
            "MiniMaxer"
        );

        let phone_only = extract_identity_from_payload(
            &json!({
                "data": {
                    "user_info": {
                        "real_user_id": 485564352740995081_u64,
                        "mobile": "13900001234"
                    }
                }
            }),
            None,
        );
        assert_eq!(
            resolve_account_label(Some(&phone_only), None, None, None, ""),
            "139****1234"
        );

        let email_and_claim_nick = extract_identity_from_payload(
            &json!({
                "data": {
                    "userInfo": {
                        "realUserID": "485564352740995081",
                        "email": "fallback@example.com"
                    }
                }
            }),
            None,
        );
        assert_eq!(
            resolve_account_label(
                Some(&email_and_claim_nick),
                Some("ClaimNick"),
                None,
                None,
                ""
            ),
            "ClaimNick"
        );
        assert_eq!(
            resolve_account_label(Some(&email_and_claim_nick), None, None, None, ""),
            "fallback@example.com"
        );
    }
}
