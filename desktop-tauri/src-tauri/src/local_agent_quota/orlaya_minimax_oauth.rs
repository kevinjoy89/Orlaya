use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const CLIENT_ID: &str = "mcode-public";
const SCOPE: &str = "agent.default";
const AUDIENCE: &str = "agent-backend";
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
const STORE_DIR_NAME: &str = "local-agent-auth";
const STORE_FILE_NAME: &str = "minimax-oauth.json";
const MAX_STORE_BYTES: u64 = 256 * 1024;
const EARLY_REFRESH_MS: i64 = 120_000;
const DEFAULT_POLL_TIMEOUT_MS: i64 = 600_000;
const MAX_PENDING_FLOWS: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub(super) enum MiniMaxSite {
    #[default]
    Cn,
    En,
}

impl MiniMaxSite {
    pub(super) fn parse(raw: Option<&str>) -> Result<Self, String> {
        let Some(value) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(Self::Cn);
        };
        match value.to_ascii_lowercase().as_str() {
            "cn" | "minimax-code" | "minimaxi" | "china" => Ok(Self::Cn),
            "en" | "global" | "minimax-code-global" | "intl" => Ok(Self::En),
            _ => Err("Unsupported MiniMax site region".to_string()),
        }
    }

    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Cn => "cn",
            Self::En => "en",
        }
    }

    pub(super) fn account_host(self) -> &'static str {
        match self {
            Self::Cn => "https://account.minimax.cn",
            Self::En => "https://account.minimax.io",
        }
    }

    pub(super) fn agent_host(self) -> &'static str {
        match self {
            Self::Cn => "https://agent.minimaxi.com",
            Self::En => "https://agent.minimax.io",
        }
    }

    pub(super) fn agent_fallback_host(self) -> Option<&'static str> {
        match self {
            Self::Cn => Some("https://agent.minimax.cn"),
            Self::En => None,
        }
    }

    pub(super) fn platform_host(self) -> &'static str {
        match self {
            Self::Cn => "https://www.minimaxi.com",
            Self::En => "https://platform.minimax.io",
        }
    }

    pub(super) fn lang(self) -> &'static str {
        match self {
            Self::Cn => "zh",
            Self::En => "en",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub(super) enum AccessMode {
    #[default]
    Desktop,
    Browser,
}

impl AccessMode {
    pub(super) fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "desktop" => Some(Self::Desktop),
            "browser" => Some(Self::Browser),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredAccount {
    #[serde(default)]
    pub(super) site: MiniMaxSite,
    #[serde(default)]
    pub(super) access_token: String,
    #[serde(default)]
    pub(super) refresh_token: String,
    #[serde(default)]
    pub(super) expires_at_ms: i64,
    #[serde(default)]
    pub(super) real_user_id: String,
    #[serde(default)]
    pub(super) account_label: String,
    #[serde(default)]
    pub(super) identity_checked_at_ms: i64,
    #[serde(default)]
    pub(super) expired: bool,
    #[serde(default)]
    pub(super) updated_at_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoreFile {
    #[serde(default = "default_store_version")]
    version: u32,
    #[serde(default)]
    mode: AccessMode,
    #[serde(default)]
    has_explicit_mode: bool,
    #[serde(default)]
    account: Option<StoredAccount>,
}

fn default_store_version() -> u32 {
    1
}

impl Default for StoreFile {
    fn default() -> Self {
        Self {
            version: 1,
            mode: AccessMode::Desktop,
            has_explicit_mode: false,
            account: None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AuthStatus {
    pub(super) mode: AccessMode,
    pub(super) authorized: bool,
    pub(super) expired: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) site: Option<MiniMaxSite>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) account_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) expires_at_ms: Option<i64>,
}

#[derive(Clone, Debug)]
pub(super) struct OAuthSession {
    pub(super) site: MiniMaxSite,
    pub(super) access_token: String,
    pub(super) real_user_id: Option<String>,
    pub(super) account_label: Option<String>,
    pub(super) identity_checked_at_ms: i64,
}

#[derive(Clone, Debug)]
struct PendingFlow {
    site: MiniMaxSite,
    code_verifier: String,
    poll_key: &'static str,
    poll_value: String,
    deadline_ms: i64,
}

#[derive(Debug)]
struct OAuthHttpResponse {
    status: u16,
    body: Option<Value>,
}

static STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static REFRESH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static PENDING_FLOWS: OnceLock<Mutex<HashMap<String, PendingFlow>>> = OnceLock::new();

fn store_lock() -> &'static Mutex<()> {
    STORE_LOCK.get_or_init(|| Mutex::new(()))
}

fn refresh_lock() -> &'static Mutex<()> {
    REFRESH_LOCK.get_or_init(|| Mutex::new(()))
}

fn pending_flows() -> &'static Mutex<HashMap<String, PendingFlow>> {
    PENDING_FLOWS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn clean_header_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains(['\r', '\n', '\0']) {
        return None;
    }
    Some(trimmed.to_owned())
}

fn is_valid_state(state: &str) -> bool {
    let len = state.len();
    (1..=128).contains(&len)
        && state
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn random_bytes(len: usize) -> Result<Vec<u8>, String> {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes).map_err(|_| "Failed to generate random token bytes".to_string())?;
    Ok(bytes)
}

fn url_encode(value: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn encode_form(fields: &[(&str, &str)]) -> String {
    fields
        .iter()
        .map(|(k, v)| format!("{}={}", url_encode(k), url_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn is_allowed_auth_host(site: MiniMaxSite, host: &str) -> bool {
    let normalized = host.trim().to_ascii_lowercase();
    match site {
        MiniMaxSite::Cn => matches!(
            normalized.as_str(),
            "account.minimax.cn"
                | "www.minimaxi.com"
                | "minimaxi.com"
                | "agent.minimaxi.com"
                | "agent.minimax.cn"
                | "platform.minimaxi.com"
        ),
        MiniMaxSite::En => matches!(
            normalized.as_str(),
            "account.minimax.io" | "platform.minimax.io" | "agent.minimax.io" | "www.minimax.io"
        ),
    }
}

fn validate_auth_url(site: MiniMaxSite, raw_url: &str) -> Result<String, String> {
    let parsed = tauri::Url::parse(raw_url.trim())
        .map_err(|_| "MiniMax returned an invalid verification URL".to_string())?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
    {
        return Err("MiniMax returned an untrusted verification URL".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "MiniMax verification URL has no host".to_string())?;
    if !is_allowed_auth_host(site, host) {
        return Err("MiniMax returned an unexpected verification host".to_string());
    }
    Ok(parsed.to_string())
}

pub(super) fn default_data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("DATA_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    dirs::home_dir().map(|home| home.join(".orlaya"))
}

fn resolve_store_path(data_dir_override: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = data_dir_override {
        return Some(dir.join(STORE_DIR_NAME).join(STORE_FILE_NAME));
    }
    if let Some(override_file) =
        std::env::var_os("ORLAYA_MINIMAX_OAUTH_STORE_PATH").filter(|v| !v.is_empty())
    {
        return Some(PathBuf::from(override_file));
    }
    default_data_dir().map(|dir| dir.join(STORE_DIR_NAME).join(STORE_FILE_NAME))
}

#[cfg(unix)]
fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};

    if !dir.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder
            .create(dir)
            .map_err(|e| format!("Failed to create MiniMax auth directory: {e}"))?;
    }
    let meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("Failed to inspect MiniMax auth directory: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("MiniMax auth directory is not a regular directory".to_string());
    }
    if meta.uid() != unsafe { libc::geteuid() } {
        return Err("MiniMax auth directory has an unexpected owner".to_string());
    }
    if meta.mode() & 0o077 != 0 {
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

#[cfg(not(unix))]
fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create MiniMax auth directory: {e}"))
}

#[cfg(unix)]
fn verify_readable_store_file(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;

    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Failed to inspect MiniMax auth store: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("MiniMax auth store is not a regular file".to_string());
    }
    if meta.uid() != unsafe { libc::geteuid() } {
        return Err("MiniMax auth store has an unexpected owner".to_string());
    }
    Ok(())
}

#[cfg(not(unix))]
fn verify_readable_store_file(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Failed to inspect MiniMax auth store: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("MiniMax auth store is not a regular file".to_string());
    }
    Ok(())
}

fn read_store_unlocked(path: &Path) -> StoreFile {
    if !path.exists() || verify_readable_store_file(path).is_err() {
        return StoreFile::default();
    }
    let Ok(file) = File::open(path) else {
        return StoreFile::default();
    };
    let mut bytes = Vec::new();
    if file
        .take(MAX_STORE_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
        || bytes.len() > MAX_STORE_BYTES as usize
    {
        return StoreFile::default();
    }
    serde_json::from_slice::<StoreFile>(&bytes).unwrap_or_default()
}

fn write_store_unlocked(path: &Path, store: &StoreFile) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "MiniMax auth store path has no parent".to_string())?;
    ensure_private_dir(parent)?;
    if path.exists() {
        verify_readable_store_file(path)?;
    }
    let payload = serde_json::to_vec_pretty(store)
        .map_err(|e| format!("Failed to serialize MiniMax auth store: {e}"))?;
    let suffix = random_bytes(4)
        .map(|b| hex::encode(b))
        .unwrap_or_else(|_| "tmp".to_string());
    let temp_path = parent.join(format!(
        ".{}.{}.{}.tmp",
        STORE_FILE_NAME,
        std::process::id(),
        suffix
    ));

    let write_res = (|| -> Result<(), String> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&temp_path)
            .map_err(|e| format!("Failed to create MiniMax auth temp file: {e}"))?;
        use std::io::Write;
        file.write_all(&payload)
            .map_err(|e| format!("Failed to write MiniMax auth store: {e}"))?;
        file.write_all(b"\n")
            .map_err(|e| format!("Failed to write MiniMax auth newline: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("Failed to flush MiniMax auth store: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Failed to save MiniMax auth store: {err}"));
    }
    Ok(())
}

fn resolve_mode(store: &StoreFile) -> AccessMode {
    if store.has_explicit_mode {
        return store.mode;
    }
    if let Some(account) = store.account.as_ref() {
        if !account.expired && clean_header_value(&account.access_token).is_some() {
            return AccessMode::Browser;
        }
    }
    AccessMode::Desktop
}

fn status_from_store(store: &StoreFile) -> AuthStatus {
    let mode = resolve_mode(store);
    let Some(account) = store.account.as_ref() else {
        return AuthStatus {
            mode,
            authorized: false,
            expired: false,
            site: None,
            account_label: None,
            expires_at_ms: None,
        };
    };
    let has_token = clean_header_value(&account.access_token).is_some()
        || clean_header_value(&account.refresh_token).is_some();
    let label = (!account.account_label.trim().is_empty())
        .then(|| account.account_label.trim().to_string());
    if account.expired || !has_token {
        return AuthStatus {
            mode,
            authorized: false,
            expired: account.expired,
            site: Some(account.site),
            account_label: label,
            expires_at_ms: None,
        };
    }
    AuthStatus {
        mode,
        authorized: true,
        expired: false,
        site: Some(account.site),
        account_label: label,
        expires_at_ms: (account.expires_at_ms > 0).then_some(account.expires_at_ms),
    }
}

pub(super) fn auth_status_in(data_dir: Option<&Path>) -> AuthStatus {
    let Some(path) = resolve_store_path(data_dir) else {
        return AuthStatus {
            mode: AccessMode::Desktop,
            authorized: false,
            expired: false,
            site: None,
            account_label: None,
            expires_at_ms: None,
        };
    };
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = read_store_unlocked(&path);
    status_from_store(&store)
}

pub(super) fn auth_status() -> AuthStatus {
    auth_status_in(None)
}

pub(super) fn access_mode() -> AccessMode {
    auth_status().mode
}

pub(super) fn set_access_mode(
    data_dir: Option<&Path>,
    raw_mode: &str,
) -> Result<AuthStatus, String> {
    let mode =
        AccessMode::parse(raw_mode).ok_or_else(|| "Unsupported MiniMax access mode".to_string())?;
    let path =
        resolve_store_path(data_dir).ok_or_else(|| "Orlaya data directory unavailable".to_string())?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_store_unlocked(&path);
    store.mode = mode;
    store.has_explicit_mode = true;
    write_store_unlocked(&path, &store)?;
    Ok(status_from_store(&store))
}

pub(super) fn has_oauth_record() -> bool {
    let status = auth_status();
    status.authorized || status.expired || status.mode == AccessMode::Browser
}

pub(super) fn disconnect_oauth(data_dir: Option<&Path>) -> Result<(), String> {
    let path =
        resolve_store_path(data_dir).ok_or_else(|| "Orlaya data directory unavailable".to_string())?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    if !path.exists() {
        return Ok(());
    }
    let mut store = read_store_unlocked(&path);
    store.account = None;
    store.mode = AccessMode::Desktop;
    store.has_explicit_mode = true;
    write_store_unlocked(&path, &store)
}

fn load_account(data_dir: Option<&Path>) -> Option<StoredAccount> {
    let path = resolve_store_path(data_dir)?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = read_store_unlocked(&path);
    store.account
}

fn save_account_with_mode(
    data_dir: Option<&Path>,
    account: StoredAccount,
    mode_override: Option<AccessMode>,
) -> Result<(), String> {
    let path =
        resolve_store_path(data_dir).ok_or_else(|| "Orlaya data directory unavailable".to_string())?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_store_unlocked(&path);
    store.account = Some(account);
    if let Some(mode) = mode_override {
        store.mode = mode;
        store.has_explicit_mode = true;
    }
    write_store_unlocked(&path, &store)
}

fn http_agent(timeout_secs: u64, url: &str) -> ureq::Agent {
    super::proxy::builder_for(url)
        .redirects(0)
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(timeout_secs))
        .build()
}

fn read_oauth_response(result: Result<ureq::Response, ureq::Error>) -> Result<OAuthHttpResponse, String> {
    match result {
        Ok(resp) => {
            let status = resp.status();
            let body = resp.into_json::<Value>().ok();
            Ok(OAuthHttpResponse { status, body })
        }
        Err(ureq::Error::Status(status, resp)) => {
            if (300..400).contains(&status) {
                return Err(format!("Unexpected cross-site redirect (HTTP {status})"));
            }
            let body = resp.into_json::<Value>().ok();
            Ok(OAuthHttpResponse { status, body })
        }
        Err(ureq::Error::Transport(err)) => {
            Err(format!("Failed to reach MiniMax sign-in server: {err}"))
        }
    }
}

fn post_oauth_form(url: &str, fields: &[(&str, &str)], timeout_secs: u64) -> Result<OAuthHttpResponse, String> {
    let encoded = encode_form(fields);
    let req = http_agent(timeout_secs, url)
        .post(url)
        .set("Accept", "application/json")
        .set("Content-Type", "application/x-www-form-urlencoded");
    read_oauth_response(req.send_string(&encoded))
}

fn jwt_claims(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let decoded = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice(&decoded).ok()
}

fn clean_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains(['\r', '\n', '\0']))
        .map(str::to_owned)
}

fn pos_i64(val: Option<&Value>) -> Option<i64> {
    let num = val?.as_i64().or_else(|| val?.as_u64().and_then(|u| i64::try_from(u).ok()))?;
    (num > 0).then_some(num)
}

fn insert_pending_flow(flow_id: String, flow: PendingFlow, now: i64) {
    if let Ok(mut map) = pending_flows().lock() {
        map.retain(|_, v| v.deadline_ms > now);
        if map.len() >= MAX_PENDING_FLOWS {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, v)| v.deadline_ms)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(flow_id, flow);
    }
}

fn get_pending_flow(flow_id: &str, now: i64) -> Option<PendingFlow> {
    let mut map = pending_flows().lock().ok()?;
    map.retain(|_, v| v.deadline_ms > now);
    map.get(flow_id).cloned()
}

fn remove_pending_flow(flow_id: &str) {
    if let Ok(mut map) = pending_flows().lock() {
        map.remove(flow_id);
    }
}

pub(super) fn start_oauth(raw_site: Option<&str>) -> Result<Value, String> {
    let site = MiniMaxSite::parse(raw_site)?;
    let verifier_bytes = random_bytes(32)?;
    let verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let flow_id = hex::encode(random_bytes(16)?);

    let url = format!("{}/oauth2/device/code", site.account_host());
    let resp = post_oauth_form(
        &url,
        &[
            ("client_id", CLIENT_ID),
            ("scope", SCOPE),
            ("audience", AUDIENCE),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ],
        15,
    )?;

    let Some(body) = resp.body.as_ref() else {
        return Err(format!(
            "Failed to initiate MiniMax sign-in (HTTP {})",
            resp.status
        ));
    };
    if let Some(err) = clean_str(body.get("error")) {
        let desc = clean_str(body.get("error_description")).unwrap_or(err);
        return Err(desc);
    }
    if !(200..300).contains(&resp.status) {
        return Err(format!(
            "Failed to initiate MiniMax sign-in (HTTP {})",
            resp.status
        ));
    }

    let user_code = clean_str(body.get("user_code"))
        .ok_or_else(|| "MiniMax returned no user code".to_string())?;
    let device_code = clean_str(body.get("device_code"));
    let expired_in = pos_i64(body.get("expired_in"));
    let by_user = device_code.is_none() && expired_in.is_some();
    let (poll_key, poll_value) = match device_code {
        Some(dc) => ("device_code", dc),
        None if by_user => ("user_code", user_code.clone()),
        None => return Err("MiniMax returned no device code".to_string()),
    };

    let raw_uri = clean_str(body.get("verification_uri_complete"))
        .or_else(|| clean_str(body.get("verification_uri")))
        .or_else(|| clean_str(body.get("verification_url")))
        .ok_or_else(|| "MiniMax returned no verification URL".to_string())?;
    let auth_url = validate_auth_url(site, &raw_uri)?;

    let now = now_ms();
    let expires_in_secs = pos_i64(body.get("expires_in")).or_else(|| {
        expired_in.and_then(|v| {
            let secs = if v < 1_000_000_000_000 {
                v
            } else {
                (v - now + 999) / 1000
            };
            (secs > 0).then_some(secs)
        })
    });
    let timeout_ms = expires_in_secs
        .map(|s| s.saturating_mul(1000))
        .unwrap_or(DEFAULT_POLL_TIMEOUT_MS)
        .clamp(30_000, 900_000);
    let raw_interval = pos_i64(body.get("interval"));
    let poll_interval_ms = match raw_interval {
        Some(val) if by_user && val >= 1000 => val,
        Some(val) => val.saturating_mul(1000),
        None => 5_000,
    }
    .clamp(1_500, 30_000);

    insert_pending_flow(
        flow_id.clone(),
        PendingFlow {
            site,
            code_verifier: verifier,
            poll_key,
            poll_value,
            deadline_ms: now + timeout_ms,
        },
        now,
    );

    Ok(json!({
        "state": flow_id,
        "authUrl": auth_url,
        "userCode": user_code,
        "site": site.as_str(),
        "pollIntervalMs": poll_interval_ms,
        "timeoutMs": timeout_ms,
    }))
}

pub(super) fn poll_oauth(data_dir: Option<&Path>, state: &str) -> Result<Value, String> {
    let state = state.trim();
    if !is_valid_state(state) {
        return Err("Invalid MiniMax sign-in state".to_string());
    }
    let now = now_ms();
    let Some(flow) = get_pending_flow(state, now) else {
        return Ok(json!({
            "status": "error",
            "message": "MiniMax device authorization timed out",
        }));
    };

    let token_url = format!("{}/oauth2/token", flow.site.account_host());
    let resp = post_oauth_form(
        &token_url,
        &[
            ("grant_type", DEVICE_GRANT),
            (flow.poll_key, &flow.poll_value),
            ("client_id", CLIENT_ID),
            ("code_verifier", &flow.code_verifier),
        ],
        15,
    )?;

    let body = resp.body.as_ref();
    let error = body.and_then(|b| clean_str(b.get("error")));
    let status_field = body.and_then(|b| clean_str(b.get("status")));
    let is_ok = (200..300).contains(&resp.status) && error.is_none();

    if (is_ok && status_field.as_deref() == Some("pending"))
        || error.as_deref() == Some("authorization_pending")
    {
        return Ok(json!({ "status": "pending" }));
    }
    if (is_ok && status_field.as_deref() == Some("slow_down"))
        || error.as_deref() == Some("slow_down")
    {
        return Ok(json!({ "status": "pending", "slowDownMs": 5000 }));
    }
    if (is_ok && matches!(status_field.as_deref(), Some("denied" | "access_denied")))
        || error.as_deref() == Some("access_denied")
    {
        remove_pending_flow(state);
        return Ok(json!({
            "status": "error",
            "message": "MiniMax device authorization was denied",
        }));
    }
    if (is_ok && matches!(status_field.as_deref(), Some("expired" | "expired_token")))
        || error.as_deref() == Some("expired_token")
    {
        remove_pending_flow(state);
        return Ok(json!({
            "status": "error",
            "message": "MiniMax device authorization timed out",
        }));
    }
    if !is_ok {
        let msg = error.unwrap_or_else(|| format!("MiniMax sign-in failed (HTTP {})", resp.status));
        if matches!(resp.status, 400 | 401 | 403 | 404) {
            remove_pending_flow(state);
        }
        return Ok(json!({ "status": "error", "message": msg }));
    }

    let Some(token_body) = body else {
        return Ok(json!({
            "status": "error",
            "message": "MiniMax returned an empty token response",
        }));
    };
    let access_token = clean_str(token_body.get("access_token"))
        .ok_or_else(|| "MiniMax returned no access token".to_string())?;
    let refresh_token = clean_str(token_body.get("refresh_token")).unwrap_or_default();
    let expires_in_secs = pos_i64(token_body.get("expires_in")).unwrap_or(3600);
    let expires_at_ms = now + expires_in_secs.saturating_mul(1000);

    remove_pending_flow(state);

    let claims = jwt_claims(&access_token);
    let (body_nick, body_email, body_phone, body_account) = extract_token_fields(Some(token_body));
    let (claim_nick, claim_email, claim_phone, claim_account_raw) =
        extract_token_fields(claims.as_ref());
    let claim_nickname = body_nick.or(claim_nick);
    let claim_email = body_email.or(claim_email);
    let claim_phone = body_phone.or(claim_phone);
    let claim_account = if !body_account.is_empty() {
        body_account
    } else {
        claim_account_raw
    };

    let identity = super::orlaya_minimax::fetch_identity_with_token(flow.site, &access_token);
    let real_user_id = identity
        .as_ref()
        .map(|id| id.real_user_id.clone())
        .unwrap_or_default();
    let account_label = super::orlaya_minimax::resolve_account_label(
        identity.as_ref(),
        claim_nickname.as_deref(),
        claim_email.as_deref(),
        claim_phone.as_deref(),
        &claim_account,
    );

    let stored = StoredAccount {
        site: flow.site,
        access_token,
        refresh_token,
        expires_at_ms,
        real_user_id,
        account_label: account_label.clone(),
        identity_checked_at_ms: now,
        expired: false,
        updated_at_ms: now,
    };
    save_account_with_mode(data_dir, stored, Some(AccessMode::Browser))?;

    Ok(json!({
        "status": "authorized",
        "mode": "browser",
        "site": flow.site.as_str(),
        "accountLabel": (!account_label.is_empty()).then_some(account_label),
        "expiresAtMs": (expires_at_ms > 0).then_some(expires_at_ms),
    }))
}

fn extract_token_fields(
    source: Option<&Value>,
) -> (Option<String>, Option<String>, Option<String>, String) {
    let Some(obj) = source.and_then(Value::as_object) else {
        return (None, None, None, String::new());
    };
    let pick = |keys: &[&str]| -> Option<String> {
        keys.iter().find_map(|key| clean_str(obj.get(*key)))
    };
    let account = pick(&["account_id", "sub", "real_user_id", "realUserID"]).unwrap_or_default();
    let nickname = pick(&[
        "nickName",
        "nickname",
        "nick_name",
        "preferred_username",
        "name",
        "userName",
        "user_name",
    ])
    .filter(|v| v != &account);
    let email = pick(&["email", "userEmail", "user_email"]).filter(|v| v.contains('@'));
    let phone = pick(&["phone", "phone_number", "mobile", "userPhone"]);
    (nickname, email, phone, account)
}

pub(super) fn token_identity_hints(
    access_token: &str,
) -> (Option<String>, Option<String>, Option<String>, String) {
    let claims = jwt_claims(access_token);
    extract_token_fields(claims.as_ref())
}

pub(super) fn should_refresh_identity_label(
    session: &OAuthSession,
    force: bool,
    now: i64,
) -> bool {
    let needs_nickname = match session.account_label.as_deref().map(str::trim) {
        None | Some("") => true,
        Some(label) => {
            session
                .real_user_id
                .as_deref()
                .is_some_and(|uid| label == uid)
                || label.contains('@')
                || label.contains("****")
                || label.chars().all(|c| c.is_ascii_digit())
        }
    };
    if !needs_nickname {
        return false;
    }
    force
        || session.identity_checked_at_ms <= 0
        || now.saturating_sub(session.identity_checked_at_ms) >= 3_600_000
}

pub(super) fn update_account_identity(
    data_dir: Option<&Path>,
    expected_access_token: &str,
    real_user_id: Option<&str>,
    account_label: Option<&str>,
    checked_at_ms: i64,
) -> Result<(), String> {
    let path =
        resolve_store_path(data_dir).ok_or_else(|| "Orlaya data directory unavailable".to_string())?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_store_unlocked(&path);
    let Some(account) = store.account.as_mut() else {
        return Ok(());
    };
    if account.expired || account.access_token != expected_access_token {
        return Ok(());
    }

    let mut changed = account.identity_checked_at_ms != checked_at_ms;
    account.identity_checked_at_ms = checked_at_ms;
    if let Some(uid) = real_user_id.map(str::trim).filter(|s| !s.is_empty()) {
        if account.real_user_id.trim().is_empty() {
            account.real_user_id = uid.to_string();
            changed = true;
        }
    }
    if let Some(next_label) = account_label.map(str::trim).filter(|s| !s.is_empty()) {
        let cur = account.account_label.trim();
        let uid = account.real_user_id.trim();
        let next_is_uid_like = next_label == uid || next_label.chars().all(|c| c.is_ascii_digit());
        // Promote empty, UID-only, or contact-fallback labels to a fresher label without regressing to UID
        if cur.is_empty() || cur == uid || !next_is_uid_like {
            if cur != next_label {
                account.account_label = next_label.to_string();
                changed = true;
            }
        }
    }
    if changed {
        write_store_unlocked(&path, &store)?;
    }
    Ok(())
}

fn is_invalid_grant_refusal(resp: &OAuthHttpResponse) -> bool {
    if resp.status != 400 {
        return false;
    }
    resp.body
        .as_ref()
        .and_then(|b| clean_str(b.get("error")))
        .is_some_and(|e| e.eq_ignore_ascii_case("invalid_grant"))
}

fn refresh_with_server(account: &StoredAccount, now: i64) -> Result<StoredAccount, (String, bool)> {
    let refresh_url = format!("{}/oauth2/token", account.site.account_host());
    let resp = post_oauth_form(
        &refresh_url,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &account.refresh_token),
            ("client_id", CLIENT_ID),
            ("scope", SCOPE),
            ("audience", AUDIENCE),
        ],
        15,
    )
    .map_err(|e| (e, false))?;

    let body = resp.body.as_ref();
    let error = body.and_then(|b| clean_str(b.get("error")));
    if !(200..300).contains(&resp.status) || error.is_some() {
        let refused = is_invalid_grant_refusal(&resp);
        let msg = error.unwrap_or_else(|| format!("MiniMax token refresh failed (HTTP {})", resp.status));
        return Err((msg, refused));
    }

    let Some(token_body) = body else {
        return Err(("MiniMax returned an empty refresh response".to_string(), false));
    };
    let next_access = clean_str(token_body.get("access_token"))
        .ok_or_else(|| ("MiniMax returned no refreshed access token".to_string(), false))?;
    let next_refresh = clean_str(token_body.get("refresh_token"))
        .unwrap_or_else(|| account.refresh_token.clone());
    let expires_in_secs = pos_i64(token_body.get("expires_in")).unwrap_or(3600);

    Ok(StoredAccount {
        site: account.site,
        access_token: next_access,
        refresh_token: next_refresh,
        expires_at_ms: now + expires_in_secs.saturating_mul(1000),
        real_user_id: account.real_user_id.clone(),
        account_label: account.account_label.clone(),
        identity_checked_at_ms: account.identity_checked_at_ms,
        expired: false,
        updated_at_ms: now,
    })
}

fn to_session(account: &StoredAccount) -> Option<OAuthSession> {
    let token = clean_header_value(&account.access_token)?;
    let real_user_id = clean_header_value(&account.real_user_id);
    let account_label = clean_str(Some(&Value::String(account.account_label.clone())));
    Some(OAuthSession {
        site: account.site,
        access_token: token,
        real_user_id,
        account_label,
        identity_checked_at_ms: account.identity_checked_at_ms,
    })
}

fn fresh_session_impl<F>(
    data_dir: Option<&Path>,
    force_refresh: bool,
    failed_token: Option<&str>,
    refresh_fn: F,
) -> Option<OAuthSession>
where
    F: Fn(&StoredAccount, i64) -> Result<StoredAccount, (String, bool)>,
{
    let account = load_account(data_dir)?;
    if account.expired {
        return None;
    }

    let now = now_ms();
    let access_ok = clean_header_value(&account.access_token).is_some()
        && (account.expires_at_ms <= 0 || now + EARLY_REFRESH_MS < account.expires_at_ms);

    if !force_refresh && access_ok {
        return to_session(&account);
    }

    let _guard = refresh_lock().lock().unwrap_or_else(|e| e.into_inner());
    let current = load_account(data_dir)?;
    if current.expired {
        return None;
    }

    let now = now_ms();
    if let Some(rejected) = failed_token {
        if current.access_token != rejected
            && clean_header_value(&current.access_token).is_some()
            && (current.expires_at_ms <= 0 || now + EARLY_REFRESH_MS < current.expires_at_ms)
        {
            return to_session(&current);
        }
    } else if !force_refresh
        && clean_header_value(&current.access_token).is_some()
        && (current.expires_at_ms <= 0 || now + EARLY_REFRESH_MS < current.expires_at_ms)
    {
        return to_session(&current);
    }

    let has_refresh = clean_header_value(&current.refresh_token).is_some();
    if !has_refresh {
        if !force_refresh && current.expires_at_ms > now {
            return to_session(&current);
        }
        let mut expired = current;
        expired.expired = true;
        expired.updated_at_ms = now;
        let _ = save_account_with_mode(data_dir, expired, None);
        return None;
    }

    match refresh_fn(&current, now) {
        Ok(updated) => {
            if save_account_with_mode(data_dir, updated.clone(), None).is_ok() {
                to_session(&updated)
            } else {
                to_session(&updated)
            }
        }
        Err((_err, true)) => {
            // Only mark signed-out when MiniMax explicitly rejects the single-use refresh token
            let mut expired = current;
            expired.expired = true;
            expired.access_token.clear();
            expired.refresh_token.clear();
            expired.updated_at_ms = now;
            let _ = save_account_with_mode(data_dir, expired, None);
            None
        }
        Err((_err, false)) => {
            if !force_refresh && current.expires_at_ms > now {
                to_session(&current)
            } else {
                None
            }
        }
    }
}

pub(super) fn fresh_session(force_refresh: bool, failed_token: Option<&str>) -> Option<OAuthSession> {
    fresh_session_impl(None, force_refresh, failed_token, refresh_with_server)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_allowed_verification_urls() {
        assert!(validate_auth_url(
            MiniMaxSite::Cn,
            "https://account.minimax.cn/device?user_code=ABCD-EFGH"
        )
        .is_ok());
        assert!(validate_auth_url(
            MiniMaxSite::En,
            "https://account.minimax.io/device?user_code=ABCD-EFGH"
        )
        .is_ok());
        assert!(validate_auth_url(MiniMaxSite::Cn, "http://account.minimax.cn/device").is_err());
        assert!(validate_auth_url(MiniMaxSite::Cn, "https://account.minimax.io/device").is_err());
        assert!(validate_auth_url(MiniMaxSite::En, "https://evil.example/device").is_err());
    }

    #[test]
    fn persists_redacted_status_and_rotates_refresh_token_atomically() {
        let temp = tempfile::tempdir().unwrap();
        let account = StoredAccount {
            site: MiniMaxSite::Cn,
            access_token: "acc-1".to_string(),
            refresh_token: "ref-1".to_string(),
            expires_at_ms: now_ms() + 10_000,
            real_user_id: "uid-1".to_string(),
            account_label: "alice@example.com".to_string(),
            identity_checked_at_ms: 0,
            expired: false,
            updated_at_ms: now_ms(),
        };
        save_account_with_mode(Some(temp.path()), account, Some(AccessMode::Browser)).unwrap();

        let status = auth_status_in(Some(temp.path()));
        let serialized = serde_json::to_value(&status).unwrap();
        assert_eq!(serialized["mode"], "browser");
        assert_eq!(serialized["authorized"], true);
        assert_eq!(serialized["site"], "cn");
        assert_eq!(serialized["accountLabel"], "alice@example.com");
        assert!(serialized.get("accessToken").is_none());
        assert!(serialized.get("refreshToken").is_none());

        let rotated = fresh_session_impl(
            Some(temp.path()),
            false,
            None,
            |prev, ts| {
                assert_eq!(prev.refresh_token, "ref-1");
                Ok(StoredAccount {
                    site: prev.site,
                    access_token: "acc-2".to_string(),
                    refresh_token: "ref-2".to_string(),
                    expires_at_ms: ts + 3_600_000,
                    real_user_id: prev.real_user_id.clone(),
                    account_label: prev.account_label.clone(),
                    identity_checked_at_ms: prev.identity_checked_at_ms,
                    expired: false,
                    updated_at_ms: ts,
                })
            },
        )
        .unwrap();
        assert_eq!(rotated.access_token, "acc-2");
        assert_eq!(
            load_account(Some(temp.path())).unwrap().refresh_token,
            "ref-2"
        );

        let updated = set_access_mode(Some(temp.path()), "desktop").unwrap();
        assert_eq!(updated.mode, AccessMode::Desktop);
        assert!(updated.authorized);
        disconnect_oauth(Some(temp.path())).unwrap();
        let after = auth_status_in(Some(temp.path()));
        assert!(!after.authorized);
        assert_eq!(after.mode, AccessMode::Desktop);
    }

    #[test]
    fn keeps_refresh_token_on_transient_error_and_clears_on_invalid_grant() {
        let temp = tempfile::tempdir().unwrap();
        let account = StoredAccount {
            site: MiniMaxSite::En,
            access_token: "acc-old".to_string(),
            refresh_token: "ref-single".to_string(),
            expires_at_ms: 1,
            real_user_id: "uid-2".to_string(),
            account_label: "bob@example.com".to_string(),
            identity_checked_at_ms: 0,
            expired: false,
            updated_at_ms: 1,
        };
        save_account_with_mode(Some(temp.path()), account, Some(AccessMode::Browser)).unwrap();

        let transient = fresh_session_impl(Some(temp.path()), true, Some("acc-old"), |_, _| {
            Err(("HTTP 502".to_string(), false))
        });
        assert!(transient.is_none());
        let after_transient = auth_status_in(Some(temp.path()));
        assert!(after_transient.authorized);
        assert!(!after_transient.expired);

        let refused = fresh_session_impl(Some(temp.path()), true, Some("acc-old"), |_, _| {
            Err(("invalid_grant".to_string(), true))
        });
        assert!(refused.is_none());
        let after_refused = auth_status_in(Some(temp.path()));
        assert!(!after_refused.authorized);
        assert!(after_refused.expired);
    }

    #[test]
    fn backfills_uid_account_label_to_nickname_without_overwriting_rotated_token() {
        let temp = tempfile::tempdir().unwrap();
        let uid = "485564352740995081";
        let account = StoredAccount {
            site: MiniMaxSite::Cn,
            access_token: "acc-curr".to_string(),
            refresh_token: "ref-curr".to_string(),
            expires_at_ms: now_ms() + 600_000,
            real_user_id: uid.to_string(),
            account_label: uid.to_string(),
            identity_checked_at_ms: 0,
            expired: false,
            updated_at_ms: 100,
        };
        save_account_with_mode(Some(temp.path()), account, Some(AccessMode::Browser)).unwrap();

        let session = fresh_session_impl(Some(temp.path()), false, None, |_, _| unreachable!()).unwrap();
        assert!(should_refresh_identity_label(&session, false, 1_000));

        // Stale access token calls must be ignored safely
        update_account_identity(
            Some(temp.path()),
            "acc-stale",
            Some(uid),
            Some("WrongUser"),
            2_000,
        )
        .unwrap();
        assert_eq!(auth_status_in(Some(temp.path())).account_label.as_deref(), Some(uid));

        // Matching access token promotes UID label to nickname
        update_account_identity(
            Some(temp.path()),
            "acc-curr",
            Some(uid),
            Some("Kevin"),
            2_000,
        )
        .unwrap();
        assert_eq!(
            auth_status_in(Some(temp.path())).account_label.as_deref(),
            Some("Kevin")
        );

        let updated = fresh_session_impl(Some(temp.path()), false, None, |_, _| unreachable!()).unwrap();
        assert!(!should_refresh_identity_label(&updated, true, 3_000));
    }
}
