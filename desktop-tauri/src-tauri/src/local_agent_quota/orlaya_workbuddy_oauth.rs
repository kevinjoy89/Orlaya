use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const WORKBUDDY_APP_VERSION: &str = "5.12.3";
const STORE_DIR_NAME: &str = "local-agent-auth";
const STORE_FILE_NAME: &str = "workbuddy-oauth.json";
const MAX_STORE_BYTES: u64 = 256 * 1024;
const EARLY_REFRESH_MS: i64 = 60_000;
const AHEAD_REFRESH_MS: i64 = 10 * 86_400_000;
const LONG_LIVED_MS: i64 = 20 * 86_400_000;
const AGED_TOKEN_MS: i64 = 86_400_000;
const AHEAD_RETRY_BASE_MS: i64 = 60_000;
const AHEAD_RETRY_MAX_MS: i64 = 30 * 60_000;

#[derive(Clone, Copy)]
pub(super) struct SiteConfig {
    pub(super) tool: &'static str,
    pub(super) auth_base: &'static str,
    pub(super) billing_base: &'static str,
    pub(super) platform: &'static str,
    pub(super) default_domain: &'static str,
    pub(super) prefix: &'static str,
}

pub(super) fn site_config(tool: &str) -> Option<SiteConfig> {
    match tool {
        "workbuddy_cn" => Some(SiteConfig {
            tool: "workbuddy_cn",
            auth_base: "https://copilot.tencent.com",
            billing_base: "https://copilot.tencent.com",
            platform: "workbuddy",
            default_domain: "copilot.tencent.com",
            prefix: "/billing",
        }),
        "workbuddy" => Some(SiteConfig {
            tool: "workbuddy",
            auth_base: "https://www.workbuddy.ai",
            billing_base: "https://www.workbuddy.ai",
            platform: "workbuddy-ai",
            default_domain: "www.workbuddy.ai",
            prefix: "/billing",
        }),
        _ => None,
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
    pub(super) access_token: String,
    #[serde(default)]
    pub(super) refresh_token: String,
    #[serde(default)]
    pub(super) expires_at_ms: i64,
    #[serde(default)]
    pub(super) refresh_expires_at_ms: i64,
    #[serde(default)]
    pub(super) domain: String,
    #[serde(default)]
    pub(super) uid: String,
    #[serde(default)]
    pub(super) enterprise_id: String,
    #[serde(default)]
    pub(super) enterprise_name: String,
    #[serde(default)]
    pub(super) account_label: String,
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
    modes: HashMap<String, AccessMode>,
    #[serde(default)]
    accounts: HashMap<String, StoredAccount>,
}

fn default_store_version() -> u32 {
    1
}

impl Default for StoreFile {
    fn default() -> Self {
        Self {
            version: 1,
            modes: HashMap::new(),
            accounts: HashMap::new(),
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
    pub(super) account_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) expires_at_ms: Option<i64>,
}

#[derive(Clone, Debug)]
pub(super) struct OAuthSession {
    pub(super) access_token: String,
    pub(super) uid: Option<String>,
    pub(super) enterprise_id: Option<String>,
    pub(super) base_url: String,
    pub(super) domain: String,
    pub(super) prefix: &'static str,
}

#[derive(Debug)]
pub(super) struct HttpResponse {
    pub(super) status: u16,
    pub(super) www_authenticate: Option<String>,
    pub(super) body: Option<Value>,
}

#[derive(Default)]
struct AheadBackoff {
    failures: u32,
    retry_after_ms: i64,
}

static STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static REFRESH_LOCK_CN: OnceLock<Mutex<()>> = OnceLock::new();
static REFRESH_LOCK_INTL: OnceLock<Mutex<()>> = OnceLock::new();
static AHEAD_BACKOFF: OnceLock<Mutex<HashMap<String, AheadBackoff>>> = OnceLock::new();

fn store_lock() -> &'static Mutex<()> {
    STORE_LOCK.get_or_init(|| Mutex::new(()))
}

fn refresh_lock(tool: &str) -> &'static Mutex<()> {
    match tool {
        "workbuddy" => REFRESH_LOCK_INTL.get_or_init(|| Mutex::new(())),
        _ => REFRESH_LOCK_CN.get_or_init(|| Mutex::new(())),
    }
}

fn ahead_backoff_map() -> &'static Mutex<HashMap<String, AheadBackoff>> {
    AHEAD_BACKOFF.get_or_init(|| Mutex::new(HashMap::new()))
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
    (1..=256).contains(&len)
        && state
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_host_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_cloud_hosted_domain(tool: &str, host: &str) -> bool {
    if tool != "workbuddy_cn" {
        return false;
    }
    let normalized = host.trim().to_ascii_lowercase();
    if matches!(
        normalized.as_str(),
        "tencent.sso.copilot.tencent.com" | "tencent.sso.codebuddy.cn"
    ) {
        return false;
    }
    for suffix in [
        ".sso.copilot.tencent.com",
        ".copilot.qq.com",
        ".sso.codebuddy.cn",
    ] {
        if let Some(prefix) = normalized.strip_suffix(suffix) {
            if is_valid_host_label(prefix) {
                return true;
            }
        }
    }
    false
}

pub(super) fn endpoint_for_domain(site: SiteConfig, domain: &str) -> String {
    let normalized = domain.trim().to_ascii_lowercase();
    if is_cloud_hosted_domain(site.tool, &normalized) {
        return format!("https://{normalized}");
    }
    site.billing_base.to_owned()
}

fn is_allowed_auth_host(tool: &str, host: &str) -> bool {
    let normalized = host.trim().to_ascii_lowercase();
    match tool {
        "workbuddy_cn" => {
            matches!(
                normalized.as_str(),
                "www.workbuddy.cn"
                    | "workbuddy.cn"
                    | "copilot.tencent.com"
                    | "www.codebuddy.cn"
                    | "codebuddy.cn"
                    | "tencent.sso.copilot.tencent.com"
                    | "tencent.sso.codebuddy.cn"
            ) || is_cloud_hosted_domain(tool, &normalized)
        }
        "workbuddy" => matches!(normalized.as_str(), "www.workbuddy.ai" | "workbuddy.ai"),
        _ => false,
    }
}

fn random_login_session_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "Failed to generate login session ID".to_string())?;
    Ok(hex::encode(bytes))
}

fn validate_and_decorate_auth_url(tool: &str, raw_url: &str) -> Result<String, String> {
    let mut parsed =
        tauri::Url::parse(raw_url).map_err(|_| "WorkBuddy returned an invalid sign-in URL".to_string())?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
    {
        return Err("WorkBuddy returned an untrusted sign-in URL".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "WorkBuddy sign-in URL has no host".to_string())?;
    if !is_allowed_auth_host(tool, host) {
        return Err("WorkBuddy returned an unexpected sign-in host".to_string());
    }
    let has_version = parsed.query_pairs().any(|(k, _)| k == "version");
    let has_session_id = parsed.query_pairs().any(|(k, _)| k == "loginSessionId");
    if !has_version || !has_session_id {
        let session_id = (!has_session_id)
            .then(random_login_session_id)
            .transpose()?;
        let mut pairs = parsed.query_pairs_mut();
        if !has_version {
            pairs.append_pair("version", WORKBUDDY_APP_VERSION);
        }
        if let Some(id) = session_id {
            pairs.append_pair("loginSessionId", &id);
        }
    }
    Ok(parsed.to_string())
}

pub(super) fn default_data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("DATA_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    dirs::home_dir().map(|home| home.join(".orlaya"))
}

fn store_path_in(data_dir: &Path) -> PathBuf {
    data_dir.join(STORE_DIR_NAME).join(STORE_FILE_NAME)
}

fn resolve_store_path(data_dir_override: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = data_dir_override {
        return Some(store_path_in(dir));
    }
    if let Some(override_file) =
        std::env::var_os("ORLAYA_WORKBUDDY_OAUTH_STORE_PATH").filter(|v| !v.is_empty())
    {
        return Some(PathBuf::from(override_file));
    }
    default_data_dir().map(|dir| store_path_in(&dir))
}

#[cfg(unix)]
fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};

    if !dir.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder
            .create(dir)
            .map_err(|e| format!("Failed to create WorkBuddy auth directory: {e}"))?;
    }
    let meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("Failed to inspect WorkBuddy auth directory: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("WorkBuddy auth directory is not a regular directory".to_string());
    }
    if meta.uid() != unsafe { libc::geteuid() } {
        return Err("WorkBuddy auth directory has an unexpected owner".to_string());
    }
    if meta.mode() & 0o077 != 0 {
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

#[cfg(not(unix))]
fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|e| format!("Failed to create WorkBuddy auth directory: {e}"))
}

#[cfg(unix)]
fn verify_readable_store_file(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;

    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Failed to inspect WorkBuddy auth store: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("WorkBuddy auth store is not a regular file".to_string());
    }
    if meta.uid() != unsafe { libc::geteuid() } {
        return Err("WorkBuddy auth store has an unexpected owner".to_string());
    }
    Ok(())
}

#[cfg(not(unix))]
fn verify_readable_store_file(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Failed to inspect WorkBuddy auth store: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("WorkBuddy auth store is not a regular file".to_string());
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
        .ok_or_else(|| "WorkBuddy auth store path has no parent".to_string())?;
    ensure_private_dir(parent)?;
    if path.exists() {
        verify_readable_store_file(path)?;
    }
    let payload = serde_json::to_vec_pretty(store)
        .map_err(|e| format!("Failed to serialize WorkBuddy auth store: {e}"))?;
    let suffix = random_login_session_id().unwrap_or_else(|_| "tmp".to_string());
    let temp_path = parent.join(format!(
        ".{}.{}.{}.tmp",
        STORE_FILE_NAME,
        std::process::id(),
        &suffix[..8.min(suffix.len())]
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
            .map_err(|e| format!("Failed to create WorkBuddy auth temp file: {e}"))?;
        use std::io::Write;
        file.write_all(&payload)
            .map_err(|e| format!("Failed to write WorkBuddy auth store: {e}"))?;
        file.write_all(b"\n")
            .map_err(|e| format!("Failed to write WorkBuddy auth newline: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("Failed to flush WorkBuddy auth store: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Failed to save WorkBuddy auth store: {err}"));
    }
    Ok(())
}

fn resolve_mode(store: &StoreFile, tool: &str) -> AccessMode {
    if let Some(mode) = store.modes.get(tool) {
        return *mode;
    }
    if let Some(acc) = store.accounts.get(tool) {
        if !acc.expired && clean_header_value(&acc.access_token).is_some() {
            return AccessMode::Browser;
        }
    }
    AccessMode::Desktop
}

fn load_account(data_dir: Option<&Path>, tool: &str) -> Option<StoredAccount> {
    let path = resolve_store_path(data_dir)?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = read_store_unlocked(&path);
    store.accounts.get(tool).cloned()
}

fn save_account_with_mode(
    data_dir: Option<&Path>,
    tool: &str,
    account: StoredAccount,
    mode_override: Option<AccessMode>,
) -> Result<(), String> {
    let path =
        resolve_store_path(data_dir).ok_or_else(|| "Orlaya data directory unavailable".to_string())?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_store_unlocked(&path);
    store.accounts.insert(tool.to_string(), account);
    if let Some(mode) = mode_override {
        store.modes.insert(tool.to_string(), mode);
    }
    write_store_unlocked(&path, &store)
}

fn save_account(
    data_dir: Option<&Path>,
    tool: &str,
    account: StoredAccount,
) -> Result<(), String> {
    save_account_with_mode(data_dir, tool, account, None)
}

fn remove_account(data_dir: Option<&Path>, tool: &str) -> Result<(), String> {
    let path =
        resolve_store_path(data_dir).ok_or_else(|| "Orlaya data directory unavailable".to_string())?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    if !path.exists() {
        return Ok(());
    }
    let mut store = read_store_unlocked(&path);
    store.accounts.remove(tool);
    store.modes.insert(tool.to_string(), AccessMode::Desktop);
    write_store_unlocked(&path, &store)
}

fn status_from_store(store: &StoreFile, tool: &str) -> AuthStatus {
    let mode = resolve_mode(store, tool);
    let Some(account) = store.accounts.get(tool) else {
        return AuthStatus {
            mode,
            authorized: false,
            expired: false,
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
            account_label: label,
            expires_at_ms: None,
        };
    }
    AuthStatus {
        mode,
        authorized: true,
        expired: false,
        account_label: label,
        expires_at_ms: (account.expires_at_ms > 0).then_some(account.expires_at_ms),
    }
}

pub(super) fn auth_status_in(data_dir: Option<&Path>, tool: &str) -> AuthStatus {
    if site_config(tool).is_none() {
        return AuthStatus {
            mode: AccessMode::Desktop,
            authorized: false,
            expired: false,
            account_label: None,
            expires_at_ms: None,
        };
    }
    let Some(path) = resolve_store_path(data_dir) else {
        return AuthStatus {
            mode: AccessMode::Desktop,
            authorized: false,
            expired: false,
            account_label: None,
            expires_at_ms: None,
        };
    };
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = read_store_unlocked(&path);
    status_from_store(&store, tool)
}

pub(super) fn auth_status(tool: &str) -> AuthStatus {
    auth_status_in(None, tool)
}

pub(super) fn access_mode_in(data_dir: Option<&Path>, tool: &str) -> AccessMode {
    auth_status_in(data_dir, tool).mode
}

pub(super) fn access_mode(tool: &str) -> AccessMode {
    access_mode_in(None, tool)
}

pub(super) fn set_access_mode(
    data_dir: Option<&Path>,
    tool: &str,
    raw_mode: &str,
) -> Result<AuthStatus, String> {
    if site_config(tool).is_none() {
        return Err("Unsupported WorkBuddy tool".to_string());
    }
    let mode = AccessMode::parse(raw_mode)
        .ok_or_else(|| "Unsupported WorkBuddy access mode".to_string())?;
    let path =
        resolve_store_path(data_dir).ok_or_else(|| "Orlaya data directory unavailable".to_string())?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_store_unlocked(&path);
    store.modes.insert(tool.to_string(), mode);
    write_store_unlocked(&path, &store)?;
    Ok(status_from_store(&store, tool))
}

pub(super) fn has_valid_oauth(tool: &str) -> bool {
    auth_status(tool).authorized
}

pub(super) fn disconnect_oauth(data_dir: Option<&Path>, tool: &str) -> Result<(), String> {
    if site_config(tool).is_none() {
        return Err("Unsupported WorkBuddy tool".to_string());
    }
    if let Ok(mut map) = ahead_backoff_map().lock() {
        map.remove(tool);
    }
    remove_account(data_dir, tool)
}

fn http_agent(timeout_read_secs: u64, url: &str) -> ureq::Agent {
    super::proxy::builder_for(url)
        .redirects(0)
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(timeout_read_secs))
        .build()
}

fn apply_common_headers(mut req: ureq::Request, domain: &str) -> ureq::Request {
    req = req
        .set("Accept", "application/json")
        .set("Content-Type", "application/json")
        .set("User-Agent", &format!("WorkBuddy/{WORKBUDDY_APP_VERSION}"))
        .set("X-Requested-With", "XMLHttpRequest")
        .set("X-Product", "SaaS")
        .set("X-IDE-Type", "WorkBuddy")
        .set("X-IDE-Name", "WorkBuddy")
        .set("X-IDE-Version", WORKBUDDY_APP_VERSION);
    if let Some(clean_domain) = clean_header_value(domain) {
        req = req.set("X-Domain", &clean_domain);
    }
    req
}

fn read_ureq_outcome(result: Result<ureq::Response, ureq::Error>) -> Result<HttpResponse, String> {
    match result {
        Ok(resp) => {
            let status = resp.status();
            let www_authenticate = resp.header("www-authenticate").map(str::to_owned);
            let body = resp.into_json::<Value>().ok();
            Ok(HttpResponse {
                status,
                www_authenticate,
                body,
            })
        }
        Err(ureq::Error::Status(status, resp)) => {
            let www_authenticate = resp.header("www-authenticate").map(str::to_owned);
            let body = resp.into_json::<Value>().ok();
            Ok(HttpResponse {
                status,
                www_authenticate,
                body,
            })
        }
        Err(_) => Err("Network request failed".to_string()),
    }
}

pub(super) fn is_invalid_token_response(resp: &HttpResponse) -> bool {
    resp.status == 401
        && resp
            .www_authenticate
            .as_deref()
            .is_some_and(|h| h.to_ascii_lowercase().contains("invalid_token"))
}

pub(super) fn response_code(resp: &HttpResponse) -> Option<i64> {
    resp.body.as_ref()?.get("code").and_then(Value::as_i64)
}

pub(super) fn response_message(resp: &HttpResponse) -> Option<String> {
    let body = resp.body.as_ref()?;
    body.get("msg")
        .or_else(|| body.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn jwt_claims(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let decoded = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice::<Value>(&decoded).ok()
}

fn jwt_exp_ms(token: &str) -> i64 {
    jwt_claims(token)
        .and_then(|v| v.get("exp")?.as_f64())
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| (n * 1000.0) as i64)
        .unwrap_or(0)
}

fn jwt_iat_ms(token: &str) -> i64 {
    jwt_claims(token)
        .and_then(|v| v.get("iat")?.as_f64())
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| (n * 1000.0) as i64)
        .unwrap_or(0)
}

fn parse_expiry_ms(at_val: Option<&Value>, in_val: Option<&Value>, token: &str, now: i64) -> i64 {
    if let Some(at) = at_val.and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0) {
        return if at < 100_000_000_000.0 {
            (at * 1000.0) as i64
        } else {
            at as i64
        };
    }
    if let Some(sec) = in_val.and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0) {
        return now + (sec * 1000.0) as i64;
    }
    jwt_exp_ms(token)
}

fn mask_phone(phone: &str) -> String {
    let trimmed = phone.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() >= 7 {
        let head: String = chars[..3].iter().collect();
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("{head}****{tail}")
    } else {
        trimmed.to_string()
    }
}

fn format_account_label(
    nickname: &str,
    phone: &str,
    uid: &str,
    enterprise_id: &str,
    enterprise_name: &str,
) -> String {
    let person = if !nickname.trim().is_empty() {
        nickname.trim().to_string()
    } else if !phone.trim().is_empty() {
        mask_phone(phone)
    } else {
        uid.trim().to_string()
    };
    let ent_id = enterprise_id.trim();
    if ent_id.is_empty() {
        return person;
    }
    let team = if !enterprise_name.trim().is_empty() {
        enterprise_name.trim().to_string()
    } else {
        let suffix: String = ent_id
            .chars()
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        format!("Enterprise {suffix}")
    };
    if person.is_empty() {
        team
    } else {
        format!("{person} · {team}")
    }
}

pub(super) fn start_oauth(tool: &str) -> Result<Value, String> {
    let site = site_config(tool).ok_or_else(|| "Unsupported WorkBuddy tool".to_string())?;
    let url = format!(
        "{}/v2/plugin/auth/state?platform={}",
        site.auth_base, site.platform
    );
    let req = apply_common_headers(http_agent(10, &url).post(&url), site.default_domain)
        .set("X-No-Authorization", "true")
        .set("X-No-User-Id", "true")
        .set("X-No-Enterprise-Id", "true")
        .set("X-No-Department-Info", "true");
    let resp = read_ureq_outcome(req.send_json(json!({})))?;
    if !(200..300).contains(&resp.status) || response_code(&resp) != Some(0) {
        let msg = response_message(&resp)
            .unwrap_or_else(|| format!("Failed to initiate sign-in (HTTP {})", resp.status));
        return Err(msg);
    }
    let Some(data) = resp.body.as_ref().and_then(|b| b.get("data")) else {
        return Err("WorkBuddy returned an empty sign-in payload".to_string());
    };
    let state = data
        .get("state")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| is_valid_state(s))
        .ok_or_else(|| "WorkBuddy returned an invalid sign-in state".to_string())?;
    let raw_auth_url = data
        .get("authUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "WorkBuddy returned no sign-in URL".to_string())?;
    let auth_url = validate_and_decorate_auth_url(tool, raw_auth_url)?;
    Ok(json!({
        "state": state,
        "authUrl": auth_url,
        "pollIntervalMs": 1500,
        "timeoutMs": 300_000,
    }))
}

fn fetch_login_account(site: SiteConfig, access_token: &str, domain: &str, state: &str) -> Option<Value> {
    let url = format!("{}/v2/plugin/login/account?state={state}", site.auth_base);
    for attempt in 0..3 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(400));
        }
        let req = apply_common_headers(http_agent(8, &url).get(&url), domain)
            .set("Authorization", &format!("Bearer {access_token}"))
            .set("X-No-User-Id", "true")
            .set("X-No-Enterprise-Id", "true");
        let Ok(mut resp) = read_ureq_outcome(req.call()) else {
            continue;
        };
        let code = response_code(&resp);
        if (200..300).contains(&resp.status) && code == Some(0) {
            if let Some(data) = resp.body.as_mut().and_then(|b| b.get_mut("data").map(Value::take)) {
                if !data.is_null() {
                    return Some(data);
                }
            }
        }
        if code != Some(12151) {
            break;
        }
    }
    None
}

fn fetch_enterprise_fallback(
    site: SiteConfig,
    access_token: &str,
    domain: &str,
    uid: &str,
    current_ent_id: &str,
    account_type: &str,
) -> (String, String) {
    let endpoint = endpoint_for_domain(site, domain);
    let url = format!("{endpoint}/v2/plugin/accounts");
    let req = apply_common_headers(http_agent(6, &url).get(&url), domain)
        .set("Authorization", &format!("Bearer {access_token}"));
    let Ok(resp) = read_ureq_outcome(req.call()) else {
        return (current_ent_id.to_string(), String::new());
    };
    if !(200..300).contains(&resp.status) || response_code(&resp) != Some(0) {
        return (current_ent_id.to_string(), String::new());
    }
    let Some(accounts) = resp
        .body
        .as_ref()
        .and_then(|b| b.pointer("/data/accounts"))
        .and_then(Value::as_array)
    else {
        return (current_ent_id.to_string(), String::new());
    };
    let mine: Vec<&Value> = accounts
        .iter()
        .filter(|x| {
            x.get("uid").and_then(Value::as_str).map(str::trim) == Some(uid)
                && x.get("enterpriseId")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
        })
        .collect();
    let name_of = |v: &Value| -> String {
        v.get("enterpriseName")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string()
    };
    if !current_ent_id.is_empty() {
        let name = mine
            .iter()
            .find(|x| {
                x.get("enterpriseId").and_then(Value::as_str).map(str::trim)
                    == Some(current_ent_id)
            })
            .map(|v| name_of(v))
            .unwrap_or_default();
        return (current_ent_id.to_string(), name);
    }
    let same_type: Vec<&Value> = mine
        .iter()
        .copied()
        .filter(|x| {
            x.get("type")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .as_deref()
                == Some(account_type)
        })
        .collect();
    let last_login: Vec<&Value> = mine
        .iter()
        .copied()
        .filter(|x| x.get("lastLogin").and_then(Value::as_bool) == Some(true))
        .collect();
    let picked = if same_type.len() == 1 {
        Some(same_type[0])
    } else if last_login.len() == 1 {
        Some(last_login[0])
    } else if mine.len() == 1 {
        Some(mine[0])
    } else {
        None
    };
    if let Some(entry) = picked {
        let id = entry
            .get("enterpriseId")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        return (id, name_of(entry));
    }
    (String::new(), String::new())
}

pub(super) fn poll_oauth(data_dir: Option<&Path>, tool: &str, state: &str) -> Result<Value, String> {
    let site = site_config(tool).ok_or_else(|| "Unsupported WorkBuddy tool".to_string())?;
    let state = state.trim();
    if !is_valid_state(state) {
        return Err("Invalid WorkBuddy sign-in state".to_string());
    }
    let url = format!("{}/v2/plugin/auth/token?state={state}", site.auth_base);
    let req = apply_common_headers(http_agent(10, &url).get(&url), site.default_domain)
        .set("X-No-Authorization", "true")
        .set("X-No-User-Id", "true")
        .set("X-No-Enterprise-Id", "true")
        .set("X-No-Department-Info", "true");
    let resp = read_ureq_outcome(req.call())?;
    let code = response_code(&resp);
    if matches!(resp.status, 408 | 429) || code == Some(11217) {
        return Ok(json!({ "status": "pending" }));
    }
    if !(200..300).contains(&resp.status) || code != Some(0) {
        let msg = response_message(&resp)
            .unwrap_or_else(|| format!("Sign-in failed (HTTP {})", resp.status));
        return Ok(json!({ "status": "error", "message": msg }));
    }
    let Some(token_data) = resp.body.as_ref().and_then(|b| b.get("data")) else {
        return Ok(json!({ "status": "error", "message": "Empty token response" }));
    };
    let access_token = token_data
        .get("accessToken")
        .and_then(Value::as_str)
        .and_then(clean_header_value)
        .ok_or_else(|| "WorkBuddy returned no access token".to_string())?;
    let refresh_token = token_data
        .get("refreshToken")
        .and_then(Value::as_str)
        .and_then(clean_header_value)
        .unwrap_or_default();
    let domain = token_data
        .get("domain")
        .and_then(Value::as_str)
        .and_then(clean_header_value)
        .unwrap_or_else(|| site.default_domain.to_string());
    let now = now_ms();
    let expires_at_ms = parse_expiry_ms(
        token_data.get("expiresAt"),
        token_data.get("expiresIn"),
        &access_token,
        now,
    );
    let refresh_expires_at_ms = parse_expiry_ms(
        token_data.get("refreshExpiresAt"),
        token_data.get("refreshExpiresIn"),
        &refresh_token,
        now,
    );

    let who = fetch_login_account(site, &access_token, &domain, state);
    let uid = who
        .as_ref()
        .and_then(|w| w.get("uid"))
        .and_then(Value::as_str)
        .and_then(clean_header_value)
        .unwrap_or_default();
    let nickname = who
        .as_ref()
        .and_then(|w| w.get("nickname"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let phone = who
        .as_ref()
        .and_then(|w| w.get("phoneNumber"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let acct_type = who
        .as_ref()
        .and_then(|w| w.get("type"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let raw_ent_id = who
        .as_ref()
        .and_then(|w| w.get("enterpriseId"))
        .and_then(Value::as_str)
        .and_then(clean_header_value)
        .unwrap_or_default();
    let raw_ent_name = who
        .as_ref()
        .and_then(|w| w.get("enterpriseName"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let (enterprise_id, enterprise_name) = if !uid.is_empty()
        && ((!raw_ent_id.is_empty() && raw_ent_name.is_empty())
            || (raw_ent_id.is_empty() && !acct_type.is_empty() && acct_type != "personal"))
    {
        fetch_enterprise_fallback(
            site,
            &access_token,
            &domain,
            &uid,
            &raw_ent_id,
            &acct_type,
        )
    } else {
        (raw_ent_id, raw_ent_name)
    };

    let account_label =
        format_account_label(&nickname, &phone, &uid, &enterprise_id, &enterprise_name);

    let stored = StoredAccount {
        access_token,
        refresh_token,
        expires_at_ms,
        refresh_expires_at_ms,
        domain,
        uid,
        enterprise_id,
        enterprise_name,
        account_label: account_label.clone(),
        expired: false,
        updated_at_ms: now,
    };
    save_account_with_mode(data_dir, tool, stored, Some(AccessMode::Browser))?;
    if let Ok(mut map) = ahead_backoff_map().lock() {
        map.remove(tool);
    }

    Ok(json!({
        "status": "authorized",
        "mode": "browser",
        "accountLabel": (!account_label.is_empty()).then_some(account_label),
        "expiresAtMs": (expires_at_ms > 0).then_some(expires_at_ms),
    }))
}

fn should_ahead_refresh(account: &StoredAccount, now: i64) -> bool {
    if account.refresh_token.is_empty()
        || (account.refresh_expires_at_ms > 0 && now >= account.refresh_expires_at_ms)
    {
        return false;
    }
    let left = account.expires_at_ms - now;
    if left <= 0 {
        return false;
    }
    let iat = jwt_iat_ms(&account.access_token);
    let exp = jwt_exp_ms(&account.access_token);
    let life = if iat > 0 && exp > iat { exp - iat } else { 0 };
    let age = if iat > 0 { (now - iat).max(0) } else { 0 };
    life >= LONG_LIVED_MS && (left <= AHEAD_REFRESH_MS || age >= AGED_TOKEN_MS)
}

fn in_ahead_backoff(tool: &str, now: i64) -> bool {
    ahead_backoff_map()
        .lock()
        .ok()
        .and_then(|map| map.get(tool).map(|b| b.retry_after_ms > now))
        .unwrap_or(false)
}

fn record_ahead_failure(tool: &str, now: i64) {
    if let Ok(mut map) = ahead_backoff_map().lock() {
        let entry = map.entry(tool.to_string()).or_default();
        entry.failures = entry.failures.saturating_add(1);
        let shift = (entry.failures - 1).min(5);
        let delay = (AHEAD_RETRY_BASE_MS << shift).min(AHEAD_RETRY_MAX_MS);
        entry.retry_after_ms = now + delay;
    }
}

fn clear_ahead_failure(tool: &str) {
    if let Ok(mut map) = ahead_backoff_map().lock() {
        map.remove(tool);
    }
}

fn to_session(site: SiteConfig, account: &StoredAccount) -> Option<OAuthSession> {
    let token = clean_header_value(&account.access_token)?;
    let domain = clean_header_value(&account.domain)
        .unwrap_or_else(|| site.default_domain.to_string());
    let base_url = endpoint_for_domain(site, &domain);
    Some(OAuthSession {
        access_token: token,
        uid: clean_header_value(&account.uid),
        enterprise_id: clean_header_value(&account.enterprise_id),
        base_url,
        domain,
        prefix: site.prefix,
    })
}

fn is_refresh_refused(resp: &HttpResponse) -> bool {
    if resp.status == 401 || response_code(resp) == Some(12153) {
        return true;
    }
    response_message(resp)
        .is_some_and(|m| m.to_ascii_lowercase().contains("invalid_grant"))
}

fn refresh_with_server(
    site: SiteConfig,
    account: &StoredAccount,
    now: i64,
) -> Result<StoredAccount, (String, bool)> {
    let endpoint = endpoint_for_domain(site, &account.domain);
    let url = format!("{endpoint}/v2/plugin/auth/token/refresh");
    let domain = clean_header_value(&account.domain)
        .unwrap_or_else(|| site.default_domain.to_string());
    let mut req = apply_common_headers(http_agent(10, &url).post(&url), &domain)
        .set("X-Refresh-Token", &account.refresh_token)
        .set("X-Auth-Refresh-Source", "plugin");
    if let Some(ent) = clean_header_value(&account.enterprise_id) {
        req = req.set("X-Enterprise-Id", &ent).set("X-Tenant-Id", &ent);
    }
    let resp = read_ureq_outcome(req.send_json(json!({})))
        .map_err(|e| (e, false))?;
    if !(200..300).contains(&resp.status) || response_code(&resp) != Some(0) {
        let refused = is_refresh_refused(&resp);
        let msg = response_message(&resp)
            .unwrap_or_else(|| format!("WorkBuddy token refresh failed (HTTP {})", resp.status));
        return Err((msg, refused));
    }
    let Some(data) = resp.body.as_ref().and_then(|b| b.get("data")) else {
        return Err(("WorkBuddy returned an empty refresh payload".to_string(), false));
    };
    let next_access = data
        .get("accessToken")
        .and_then(Value::as_str)
        .and_then(clean_header_value)
        .ok_or_else(|| ("WorkBuddy gave no refreshed access token".to_string(), false))?;
    let next_refresh = data
        .get("refreshToken")
        .and_then(Value::as_str)
        .and_then(clean_header_value);
    let next_domain = data
        .get("domain")
        .and_then(Value::as_str)
        .and_then(clean_header_value)
        .unwrap_or_else(|| account.domain.clone());
    let expires_at_ms = parse_expiry_ms(
        data.get("expiresAt"),
        data.get("expiresIn"),
        &next_access,
        now,
    );
    let (final_refresh, refresh_expires_at_ms) = if let Some(rt) = next_refresh {
        let exp = parse_expiry_ms(
            data.get("refreshExpiresAt"),
            data.get("refreshExpiresIn"),
            &rt,
            now,
        );
        (rt, exp)
    } else {
        (account.refresh_token.clone(), account.refresh_expires_at_ms)
    };
    Ok(StoredAccount {
        access_token: next_access,
        refresh_token: final_refresh,
        expires_at_ms: if expires_at_ms > 0 {
            expires_at_ms
        } else {
            account.expires_at_ms
        },
        refresh_expires_at_ms,
        domain: next_domain,
        uid: account.uid.clone(),
        enterprise_id: account.enterprise_id.clone(),
        enterprise_name: account.enterprise_name.clone(),
        account_label: account.account_label.clone(),
        expired: false,
        updated_at_ms: now,
    })
}

pub(super) fn fresh_session_with(
    data_dir: Option<&Path>,
    tool: &str,
    force_refresh: bool,
    failed_token: Option<&str>,
) -> Option<OAuthSession> {
    fresh_session_impl(data_dir, tool, force_refresh, failed_token, refresh_with_server)
}

fn fresh_session_impl<F>(
    data_dir: Option<&Path>,
    tool: &str,
    force_refresh: bool,
    failed_token: Option<&str>,
    mut refresher: F,
) -> Option<OAuthSession>
where
    F: FnMut(SiteConfig, &StoredAccount, i64) -> Result<StoredAccount, (String, bool)>,
{
    let site = site_config(tool)?;
    let _refresh_guard = refresh_lock(tool).lock().unwrap_or_else(|e| e.into_inner());
    let account = load_account(data_dir, tool)?;
    if account.expired {
        return None;
    }

    // Another thread may have already rotated the token while we waited on the refresh lock
    if let Some(prev_token) = failed_token {
        if !account.access_token.is_empty() && account.access_token != prev_token {
            return to_session(site, &account);
        }
    }

    let now = now_ms();
    let is_stale = account.access_token.is_empty()
        || (account.expires_at_ms > 0 && now >= account.expires_at_ms - EARLY_REFRESH_MS);
    let is_ahead =
        !force_refresh && !is_stale && !in_ahead_backoff(tool, now) && should_ahead_refresh(&account, now);

    if !force_refresh && !is_stale && !is_ahead {
        return to_session(site, &account);
    }

    let can_refresh = !account.refresh_token.is_empty()
        && (account.refresh_expires_at_ms == 0 || now < account.refresh_expires_at_ms);
    if !can_refresh {
        if !force_refresh && !is_stale {
            return to_session(site, &account);
        }
        let mut expired = account.clone();
        expired.access_token.clear();
        expired.refresh_token.clear();
        expired.expired = true;
        expired.updated_at_ms = now;
        let _ = save_account(data_dir, tool, expired);
        return None;
    }

    match refresher(site, &account, now) {
        Ok(next) => {
            if next.access_token == account.access_token && is_ahead {
                record_ahead_failure(tool, now);
            } else {
                clear_ahead_failure(tool);
            }
            let _ = save_account(data_dir, tool, next.clone());
            to_session(site, &next)
        }
        Err((_, true)) => {
            let mut expired = account.clone();
            expired.access_token.clear();
            expired.refresh_token.clear();
            expired.expired = true;
            expired.updated_at_ms = now;
            let _ = save_account(data_dir, tool, expired);
            None
        }
        Err((_, false)) => {
            if is_ahead {
                record_ahead_failure(tool, now);
            }
            if !force_refresh && !is_stale {
                to_session(site, &account)
            } else {
                None
            }
        }
    }
}

pub(super) fn post_json(session: &OAuthSession, path: &str, body: &Value) -> Result<HttpResponse, String> {
    let url = format!("{}{}", session.base_url, path);
    let mut req = apply_common_headers(http_agent(8, &url).post(&url), &session.domain)
        .set("Authorization", &format!("Bearer {}", session.access_token));
    if let Some(uid) = &session.uid {
        req = req.set("X-User-Id", uid);
    }
    if let Some(ent) = &session.enterprise_id {
        req = req.set("X-Enterprise-Id", ent).set("X-Tenant-Id", ent);
    }
    read_ureq_outcome(req.send_json(body))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn rejects_untrusted_auth_urls_and_decorates_valid_ones() {
        let ok = validate_and_decorate_auth_url(
            "workbuddy_cn",
            "https://www.workbuddy.cn/login?platform=workbuddy&state=abc-123",
        )
        .unwrap();
        assert!(ok.contains("version=5.12.3"));
        assert!(ok.contains("loginSessionId="));

        assert!(validate_and_decorate_auth_url(
            "workbuddy_cn",
            "http://www.workbuddy.cn/login?state=abc",
        )
        .is_err());
        assert!(validate_and_decorate_auth_url(
            "workbuddy_cn",
            "https://evil.example/login?state=abc",
        )
        .is_err());
        assert!(validate_and_decorate_auth_url(
            "workbuddy",
            "https://www.workbuddy.cn/login?state=abc",
        )
        .is_err());
    }

    #[test]
    fn constrains_cloud_hosted_domains_and_falls_back_safely() {
        let cn = site_config("workbuddy_cn").unwrap();
        assert_eq!(
            endpoint_for_domain(cn, "acme.sso.copilot.tencent.com"),
            "https://acme.sso.copilot.tencent.com"
        );
        assert_eq!(
            endpoint_for_domain(cn, "tencent.sso.copilot.tencent.com"),
            "https://copilot.tencent.com"
        );
        assert_eq!(
            endpoint_for_domain(cn, "evil.example.com"),
            "https://copilot.tencent.com"
        );
        assert_eq!(
            endpoint_for_domain(cn, "a.b.sso.copilot.tencent.com"),
            "https://copilot.tencent.com"
        );
    }

    #[test]
    fn persists_redacted_status_and_rotates_token_atomically() {
        let dir = tempdir().unwrap();
        let now = now_ms();
        save_account(
            Some(dir.path()),
            "workbuddy_cn",
            StoredAccount {
                access_token: "stale-token".to_string(),
                refresh_token: "refresh-1".to_string(),
                expires_at_ms: now - 10_000,
                refresh_expires_at_ms: now + 86_400_000,
                domain: "copilot.tencent.com".to_string(),
                uid: "u123".to_string(),
                enterprise_id: String::new(),
                enterprise_name: String::new(),
                account_label: "Alice".to_string(),
                expired: false,
                updated_at_ms: now,
            },
        )
        .unwrap();

        let status = auth_status_in(Some(dir.path()), "workbuddy_cn");
        assert!(status.authorized);
        assert!(!status.expired);
        assert_eq!(status.mode, AccessMode::Browser);
        assert_eq!(status.account_label.as_deref(), Some("Alice"));

        let switched = set_access_mode(Some(dir.path()), "workbuddy_cn", "desktop").unwrap();
        assert_eq!(switched.mode, AccessMode::Desktop);
        assert!(switched.authorized);

        let back = set_access_mode(Some(dir.path()), "workbuddy_cn", "browser").unwrap();
        assert_eq!(back.mode, AccessMode::Browser);

        let session = fresh_session_impl(Some(dir.path()), "workbuddy_cn", false, None, |_, prev, ts| {
            assert_eq!(prev.refresh_token, "refresh-1");
            Ok(StoredAccount {
                access_token: "fresh-token".to_string(),
                refresh_token: "refresh-2".to_string(),
                expires_at_ms: ts + 3_600_000,
                ..prev.clone()
            })
        })
        .unwrap();
        assert_eq!(session.access_token, "fresh-token");

        // Concurrent caller that failed with stale-token gets the already-rotated token without spending refresh-2
        let reused = fresh_session_impl(
            Some(dir.path()),
            "workbuddy_cn",
            true,
            Some("stale-token"),
            |_, _, _| panic!("should not call refresher again"),
        )
        .unwrap();
        assert_eq!(reused.access_token, "fresh-token");

        disconnect_oauth(Some(dir.path()), "workbuddy_cn").unwrap();
        let after_disconnect = auth_status_in(Some(dir.path()), "workbuddy_cn");
        assert!(!after_disconnect.authorized);
        assert_eq!(after_disconnect.mode, AccessMode::Desktop);
    }

    #[test]
    fn marks_account_expired_only_when_refresh_is_explicitly_refused() {
        let dir = tempdir().unwrap();
        let now = now_ms();
        save_account(
            Some(dir.path()),
            "workbuddy_cn",
            StoredAccount {
                access_token: "old-token".to_string(),
                refresh_token: "revoked-refresh".to_string(),
                expires_at_ms: now - 10_000,
                refresh_expires_at_ms: now + 86_400_000,
                domain: "copilot.tencent.com".to_string(),
                uid: "u1".to_string(),
                enterprise_id: String::new(),
                enterprise_name: String::new(),
                account_label: "Bob".to_string(),
                expired: false,
                updated_at_ms: now,
            },
        )
        .unwrap();

        let res = fresh_session_impl(Some(dir.path()), "workbuddy_cn", true, None, |_, _, _| {
            Err(("Invalid refresh token".to_string(), true))
        });
        assert!(res.is_none());
        let status = auth_status_in(Some(dir.path()), "workbuddy_cn");
        assert!(!status.authorized);
        assert!(status.expired);
        assert_eq!(status.account_label.as_deref(), Some("Bob"));
    }
}
