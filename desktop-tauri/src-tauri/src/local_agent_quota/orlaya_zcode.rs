use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use serde_json::{json, Value};
use sha2::Digest;

const ZCODE_ORIGIN: &str = "https://zcode.z.ai";
const BILLING_BALANCE_PATH: &str = "/api/v1/zcode-plan/billing/balance";
const MAX_LOG_TAIL: u64 = 2 * 1024 * 1024;
const MAX_LOG_AGE_SECONDS: i64 = 7 * 24 * 3600;
const MAX_STORE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_KEY_FILE_BYTES: u64 = 4096;
const MINUTE_MS: i64 = 60_000;
const LEGACY_PROBE_BUDGET: Duration = Duration::from_secs(7);
const KEYCHAIN_SERVICE: &str = "ZCode Credential Encryption";

struct CredentialStore {
    home: PathBuf,
    path: PathBuf,
    value: Value,
}

#[derive(Clone)]
struct AuthCandidate {
    value: String,
    zai: bool,
}

pub(super) fn fetch(force: bool) -> Vec<Value> {
    let Some(store) = credential_store() else {
        return Vec::new();
    };
    let keys = credential_keys(&store, force);
    let client = super::proxy::builder_for(ZCODE_ORIGIN)
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(5))
        .build();
    let mut rows = Vec::new();
    let cached = cached_plan_balance(&store);

    if let Some(token) = opened(&store.value, "zcodejwttoken", &keys) {
        let live = start_plan_balance(&client, &store, &token);
        rows.extend(prefer_latest_balance(live, cached));
        if let Some(bigmodel) = auth_candidates(&store, &keys)
            .into_iter()
            .find(|candidate| !candidate.zai)
        {
            if let Some(row) = mcp_row(&client, &token, &bigmodel.value) {
                rows.push(row);
            }
        }
    } else if let Some((body, timestamp)) = cached {
        rows.extend(start_plan_rows(&body));
        rows.push(json!({"kind": "meta", "cached_at": timestamp}));
    } else if store
        .value
        .get("zcodejwttoken")
        .and_then(Value::as_str)
        .is_some_and(|raw| !raw.trim().is_empty())
    {
        rows.push(json!({"kind": "meta", "note_type": "credentials", "preserve_cache": true}));
    } else {
        rows.push(json!({"kind": "meta", "note_type": "credentials"}));
    }
    rows.extend(legacy_quota_rows(&client, &store, &keys));
    dedupe_rows(rows)
}

fn add_vendor_headers(
    mut request: ureq::Request,
    token: &str,
    version: &str,
    device_mid: Option<&str>,
) -> ureq::Request {
    request = request
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .set("User-Agent", &format!("ZCode/{version}"))
        .set("Http-Referer", ZCODE_ORIGIN)
        .set("X-Title", "Z Code@electron")
        .set("X-Zcode-App-Version", version)
        .set("X-Platform", platform_key())
        .set("X-Client-Language", "unknown")
        .set("X-Client-Timezone", "unknown")
        .set("X-Os-Category", os_category());
    if let Some(device_mid) = device_mid {
        request = request.set("X-Device-Mid", device_mid);
    }
    request
}

fn credential_store() -> Option<CredentialStore> {
    let mut files = Vec::new();
    if let Some(path) = env_path("ZCODE_CLI_CREDENTIALS_FILE") {
        files.push(path);
    }
    let homes = candidate_homes();
    for home in homes {
        let path = home.join("v2/credentials.json");
        if !files.contains(&path) {
            files.push(path);
        }
    }
    files.into_iter().find_map(load_store)
}

pub(super) fn has_local_store() -> bool {
    credential_store().is_some()
        || candidate_homes()
            .iter()
            .any(|home| home.join("cli/db/db.sqlite").is_file())
}

fn candidate_homes() -> Vec<PathBuf> {
    let mut homes = Vec::new();
    if let Some(home) = env_path("ZCODE_HOME") {
        push_unique(&mut homes, home);
    }
    if let Some(base) = env_path("ZCODE_DATA_BASE_DIR") {
        push_unique(&mut homes, base.join(".zcode"));
    }
    if let Some(home) = dirs::home_dir() {
        let default = home.join(".zcode");
        if let Some(configured) = configured_home(&default, &home) {
            push_unique(&mut homes, configured);
        }
        push_unique(&mut homes, default);
    }
    let mut scanned = Vec::new();
    for base in [
        dirs::home_dir(),
        dirs::config_dir(),
        dirs::data_dir(),
        dirs::data_local_dir(),
    ]
    .into_iter()
    .flatten()
    {
        let Ok(entries) = fs::read_dir(base) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
                continue;
            };
            let lower = name.to_ascii_lowercase();
            if path.is_dir() && (lower.contains("zcode") || lower.contains("zcodium")) {
                let nested = path.join(".zcode");
                if nested.join("v2/credentials.json").is_file()
                    || nested.join("cli/db/db.sqlite").is_file()
                {
                    push_unique(&mut scanned, nested);
                }
                push_unique(&mut scanned, path);
            }
        }
    }
    scanned.sort_by_key(|home| std::cmp::Reverse(store_mtime(home)));
    for home in scanned {
        push_unique(&mut homes, home);
    }
    homes
}

fn configured_home(default: &Path, user_home: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(default.join("v2/setting.json")).ok()?;
    let settings: Value = serde_json::from_str(&raw).ok()?;
    let base = settings.get("dataBaseDir")?.as_str()?.trim();
    if base.is_empty() {
        return None;
    }
    let path = Path::new(base);
    let path = match path.strip_prefix("~") {
        Ok(relative) => user_home.join(relative),
        Err(_) if path.is_absolute() => path.to_owned(),
        Err(_) => return None,
    };
    Some(path.join(".zcode"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locates_the_store_under_the_configured_data_base() {
        let home = tempfile::tempdir().unwrap();
        let default = home.path().join(".zcode");
        fs::create_dir_all(default.join("v2")).unwrap();
        fs::write(
            default.join("v2/setting.json"),
            r#"{"dataBaseDir":"~/Agent Data"}"#,
        )
        .unwrap();
        assert_eq!(
            configured_home(&default, home.path()),
            Some(home.path().join("Agent Data/.zcode"))
        );
    }
}

fn load_store(path: PathBuf) -> Option<CredentialStore> {
    let metadata = fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_STORE_BYTES {
        return None;
    }
    let value: Value = serde_json::from_slice(&fs::read(&path).ok()?).ok()?;
    if !value.as_object()?.values().any(Value::is_string) {
        return None;
    }
    let home = path.parent()?.parent()?.to_path_buf();
    Some(CredentialStore { home, path, value })
}

fn env_path(name: &str) -> Option<PathBuf> {
    let value = std::env::var_os(name).filter(|value| !value.is_empty())?;
    let path = PathBuf::from(value);
    if path.starts_with("~") {
        let relative = path.strip_prefix("~").ok()?;
        return dirs::home_dir().map(|home| home.join(relative));
    }
    Some(path)
}

fn push_unique(paths: &mut Vec<PathBuf>, path: PathBuf) {
    if !paths.contains(&path) {
        paths.push(path);
    }
}

fn store_mtime(home: &Path) -> u64 {
    fs::metadata(home.join("v2/credentials.json"))
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn credential_keys(store: &CredentialStore, force: bool) -> Vec<[u8; 32]> {
    let mut keys = Vec::new();
    for var_name in ["ZCODE_CREDENTIAL_SECRET"] {
        if let Ok(secret) = std::env::var(var_name) {
            if !secret.trim().is_empty() {
                add_key(&mut keys, sha256(secret.as_bytes()));
                let trimmed = secret.trim();
                if trimmed != secret {
                    add_key(&mut keys, sha256(trimmed.as_bytes()));
                }
            }
        }
    }
    if let Some(secret_path) = env_path("ZCODE_CREDENTIAL_SECRET_FILE") {
        if let Ok(secret) = fs::read_to_string(secret_path) {
            if !secret.is_empty() && secret.len() <= MAX_KEY_FILE_BYTES as usize {
                add_key(&mut keys, sha256(secret.as_bytes()));
                let trimmed = secret.trim();
                if !trimmed.is_empty() && trimmed != secret {
                    add_key(&mut keys, sha256(trimmed.as_bytes()));
                }
            }
        }
    }
    let managed_secret = store.path.parent().map(|dir| dir.join("credential-secret"));
    if let Some(secret_path) = managed_secret {
        if let Ok(secret) = fs::read_to_string(secret_path) {
            if !secret.is_empty() && secret.len() <= MAX_KEY_FILE_BYTES as usize {
                add_key(&mut keys, sha256(secret.as_bytes()));
                let trimmed = secret.trim();
                if !trimmed.is_empty() && trimmed != secret {
                    add_key(&mut keys, sha256(trimmed.as_bytes()));
                }
            }
        }
    }
    if store_uses_os_keyring(store) {
        if let Some(key) = read_os_keyring_key(&store.path, &store.value, force) {
            add_key(&mut keys, key);
        }
    }
    let mut directories = vec![store.home.clone()];
    if let Some(parent) = store.path.parent() {
        push_unique(&mut directories, parent.to_path_buf());
    }
    for directory in directories {
        let Ok(entries) = fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
                continue;
            };
            if !name.to_ascii_lowercase().contains("key") {
                continue;
            }
            let Ok(metadata) = fs::metadata(&path) else {
                continue;
            };
            if !metadata.is_file() || metadata.len() > MAX_KEY_FILE_BYTES {
                continue;
            }
            let Ok(raw) = fs::read_to_string(path) else {
                continue;
            };
            let raw = raw.trim();
            if raw.is_empty()
                || raw.len() > 128
                || !raw.chars().all(|character| {
                    character.is_ascii_alphanumeric() || "-_+/=".contains(character)
                })
            {
                continue;
            }
            add_key(&mut keys, sha256(raw.as_bytes()));
            if let Some(bytes) = decode_base64url(raw) {
                if let Ok(key) = <[u8; 32]>::try_from(bytes.as_slice()) {
                    add_key(&mut keys, key);
                }
            }
        }
    }
    let secret = format!(
        "zcode-credential-fallback:{}:{}:{}",
        platform_name(),
        home_dir().display(),
        username()
    );
    add_key(&mut keys, sha256(secret.as_bytes()));
    keys
}

fn store_uses_os_keyring(store: &CredentialStore) -> bool {
    let pinned_os = store
        .path
        .parent()
        .and_then(|dir| fs::read_to_string(dir.join("credential-source")).ok())
        .is_some_and(|raw| raw.trim() == "os");
    pinned_os
        || store
            .value
            .as_object()
            .is_some_and(|obj| {
                obj.values()
                    .filter_map(Value::as_str)
                    .any(|v| v.starts_with("enc:v2:os:"))
            })
}

fn keyring_account_for_path(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let digest = sha256(resolved.to_string_lossy().as_bytes());
    hex::encode(digest)
}

#[cfg(any(target_os = "macos", test))]
fn store_os_fingerprints(store_value: &Value) -> HashSet<String> {
    let Some(object) = store_value.as_object() else {
        return HashSet::new();
    };
    object
        .values()
        .filter_map(Value::as_str)
        .filter_map(|raw| raw.strip_prefix("enc:v2:os:"))
        .filter_map(|rest| rest.split(':').next())
        .filter(|fp| fp.len() == 24 && fp.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .map(str::to_owned)
        .collect()
}

#[cfg(any(target_os = "macos", test))]
fn cached_key_matches_store(cached: &[u8; 32], expected_fingerprints: &HashSet<String>) -> bool {
    expected_fingerprints.is_empty() || expected_fingerprints.contains(&key_fingerprint(cached))
}

#[cfg(target_os = "macos")]
fn read_os_keyring_key(credentials_path: &Path, store_value: &Value, force: bool) -> Option<[u8; 32]> {
    use std::sync::{Mutex, OnceLock};

    static KEY_CACHE: OnceLock<Mutex<std::collections::HashMap<PathBuf, [u8; 32]>>> =
        OnceLock::new();
    let canonical = fs::canonicalize(credentials_path).unwrap_or_else(|_| credentials_path.to_path_buf());
    let expected_fingerprints = store_os_fingerprints(store_value);
    if let Ok(mut cache) = KEY_CACHE.get_or_init(|| Mutex::new(Default::default())).lock() {
        if let Some(cached) = cache.get(&canonical).copied() {
            if cached_key_matches_store(&cached, &expected_fingerprints) {
                return Some(cached);
            }
            // Evict stale cached key when the store rotates to a new enc:v2:os fingerprint
            cache.remove(&canonical);
        }
    }

    let account = keyring_account_for_path(credentials_path);
    let bytes = super::keychain::find_generic_password(KEYCHAIN_SERVICE, Some(&account), force)?;
    let encoded = String::from_utf8(bytes).ok()?;
    let key = decode_keyring_key(&encoded)?;
    if let Ok(mut cache) = KEY_CACHE.get_or_init(|| Mutex::new(Default::default())).lock() {
        cache.insert(canonical, key);
    }
    Some(key)
}

#[cfg(not(target_os = "macos"))]
fn read_os_keyring_key(_credentials_path: &Path, _store_value: &Value, _force: bool) -> Option<[u8; 32]> {
    None
}

fn add_key(keys: &mut Vec<[u8; 32]>, key: [u8; 32]) {
    if !keys.contains(&key) {
        keys.push(key);
    }
}

fn sha256(value: &[u8]) -> [u8; 32] {
    sha2::Sha256::digest(value).into()
}

fn platform_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        std::env::consts::OS
    }
}

fn home_dir() -> PathBuf {
    #[cfg(windows)]
    if let Some(home) = std::env::var_os("USERPROFILE").filter(|value| !value.is_empty()) {
        return PathBuf::from(home);
    }
    dirs::home_dir().unwrap_or_default()
}

fn username() -> String {
    #[cfg(windows)]
    let names = ["USERNAME", "USER"];
    #[cfg(not(windows))]
    let names = ["USER", "USERNAME"];
    names
        .iter()
        .find_map(|name| {
            std::env::var(name)
                .ok()
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or_else(|| "unknown".to_owned())
}

fn key_fingerprint(key: &[u8; 32]) -> String {
    let encoded = hex::encode(sha256(key));
    encoded[..24].to_string()
}

fn decrypt_aes_gcm(sealed: &str, candidates: &[&[u8; 32]]) -> Option<String> {
    let mut parts = sealed.split('.');
    let (iv, tag, body) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    let (iv, tag, mut payload) = (
        decode_base64url(iv)?,
        decode_base64url(tag)?,
        decode_base64url(body)?,
    );
    if iv.len() != 12 || tag.len() != 16 {
        return None;
    }
    payload.extend_from_slice(&tag);
    for key in candidates {
        let cipher = Aes256Gcm::new_from_slice(*key).ok()?;
        if let Ok(plain) = cipher.decrypt(Nonce::from_slice(&iv), payload.as_slice()) {
            if let Ok(text) = String::from_utf8(plain) {
                return Some(text);
            }
        }
    }
    None
}

fn opened(store: &Value, name: &str, keys: &[[u8; 32]]) -> Option<String> {
    let value = store.get(name)?.as_str()?;
    if let Some(sealed) = value.strip_prefix("enc:v2:") {
        let mut parts = sealed.splitn(3, ':');
        let (source, fingerprint, payload) = (parts.next()?, parts.next()?, parts.next()?);
        if !matches!(source, "os" | "env")
            || fingerprint.len() != 24
            || !fingerprint.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return None;
        }
        let matched: Vec<&[u8; 32]> = keys
            .iter()
            .filter(|key| key_fingerprint(key) == fingerprint)
            .collect();
        if matched.is_empty() {
            return None;
        }
        return decrypt_aes_gcm(payload, &matched);
    }
    if let Some(sealed) = value.strip_prefix("enc:v1:") {
        let refs: Vec<&[u8; 32]> = keys.iter().collect();
        return decrypt_aes_gcm(sealed, &refs);
    }
    // Never forward unknown encrypted envelopes as raw bearer tokens
    if value.starts_with("enc:") {
        return None;
    }
    Some(value.to_owned())
}

fn decode_base64url(value: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(value)
        .or_else(|_| URL_SAFE.decode(value))
        .ok()
}

#[cfg(any(target_os = "macos", test))]
fn decode_keyring_key(value: &str) -> Option<[u8; 32]> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let to_key = |bytes: Vec<u8>| <[u8; 32]>::try_from(bytes.as_slice()).ok();
    decode_base64url(trimmed)
        .and_then(to_key)
        .or_else(|| STANDARD_NO_PAD.decode(trimmed).ok().and_then(to_key))
        .or_else(|| STANDARD.decode(trimmed).ok().and_then(to_key))
        .or_else(|| {
            let stripped = trimmed
                .strip_prefix("0x")
                .or_else(|| trimmed.strip_prefix("0X"))
                .unwrap_or(trimmed);
            (stripped.len() == 64)
                .then(|| hex::decode(stripped).ok().and_then(to_key))
                .flatten()
        })
}

fn start_plan_balance(client: &ureq::Agent, store: &CredentialStore, token: &str) -> Result<Value, &'static str> {
    billing_query(client, store, token, BILLING_BALANCE_PATH)
}

fn billing_query(
    client: &ureq::Agent,
    store: &CredentialStore,
    token: &str,
    path: &str,
) -> Result<Value, &'static str> {
    if token.is_empty() || token.bytes().any(|byte| byte.is_ascii_control()) {
        return Err("credentials");
    }
    let version = app_version();
    let device_mid = fs::read_to_string(store.home.join("v2/telemetry-state.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|value| {
            value
                .get("deviceMid")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .filter(|value| !value.is_empty() && !value.bytes().any(|byte| byte.is_ascii_control()));
    let url = format!("{ZCODE_ORIGIN}{path}?app_version={version}&platform={}", platform_key());
    let body: Value = add_vendor_headers(client.get(&url), token, &version, device_mid.as_deref())
        .call()
        .map_err(|error| match error {
            ureq::Error::Status(401 | 403, _) => "auth",
            _ => "unavailable",
        })?
        .into_json()
        .map_err(|_| "parse")?;
    if body.get("code").and_then(Value::as_i64).is_some_and(|code| code != 0) {
        return Err("unavailable");
    }
    Ok(body)
}

fn prefer_latest_balance(
    live: Result<Value, &'static str>,
    cached: Option<(Value, String)>,
) -> Vec<Value> {
    if let Some((body, timestamp)) = cached {
        let newer = live.as_ref().is_err()
            || live.as_ref().is_ok_and(|value| {
                value.pointer("/data/server_time").and_then(Value::as_i64)
                    .is_some_and(|time| balance_sample_time(&body).timestamp() > time)
            });
        if newer {
            let mut rows = start_plan_rows(&body);
            rows.push(json!({"kind": "meta", "cached_at": timestamp}));
            return rows;
        }
    }
    match live {
        Ok(body) => start_plan_rows(&body),
        Err(note) => vec![json!({"kind": "meta", "note_type": note})],
    }
}

// Only reuse successful, recent billing responses from the current local session
fn cached_plan_balance(store: &CredentialStore) -> Option<(Value, String)> {
    let credentials_modified = fs::metadata(&store.path).ok()?.modified().ok()?;
    let now = chrono::Utc::now();
    let local = now.with_timezone(&chrono::Local);
    for offset in 0..7 {
        let day = local - chrono::Duration::days(offset);
        let path = store.home.join("v2/logs").join(format!("{}.log", day.format("%Y-%m-%d")));
        let Ok(mut file) = fs::File::open(path) else { continue };
        let Ok(meta) = file.metadata() else { continue };
        if !meta.is_file() || meta.modified().ok()? < credentials_modified {
            continue;
        }
        let start = meta.len().saturating_sub(MAX_LOG_TAIL);
        if file.seek(SeekFrom::Start(start)).is_err() {
            continue;
        }
        let mut bytes = Vec::new();
        if file.take(MAX_LOG_TAIL).read_to_end(&mut bytes).is_err() {
            continue;
        }
        let tail = String::from_utf8_lossy(&bytes);
        if let Some((body, at)) = cached_balance_from_log(&tail, now.timestamp(), credentials_modified.into()) {
            return Some((body, at));
        }
    }
    None
}

fn cached_balance_from_log(
    tail: &str,
    now_seconds: i64,
    credentials_modified: chrono::DateTime<chrono::Utc>,
) -> Option<(Value, String)> {
    let expected_url = format!("{ZCODE_ORIGIN}{BILLING_BALANCE_PATH}");
    for line in tail.lines().rev().filter(|line| line.contains("billing/balance")) {
        let Some((_, object)) = line.split_once('{') else { continue };
        let Ok(entry) = serde_json::from_str::<Value>(&format!("{{{object}")) else { continue };
        let url = entry.get("url").and_then(Value::as_str).unwrap_or("");
        if url.split('?').next() != Some(expected_url.as_str()) || entry["success"] != true {
            continue;
        }
        let Some(body) = entry.get("payload") else { continue };
        let Some(server_seconds) = body.pointer("/data/server_time").and_then(Value::as_i64) else { continue };
        if body["code"] != 0 || server_seconds < credentials_modified.timestamp()
            || !(0..=MAX_LOG_AGE_SECONDS).contains(&now_seconds.saturating_sub(server_seconds))
            || !body.pointer("/data/plans").is_some_and(Value::is_array)
        {
            continue;
        }
        let at = chrono::DateTime::from_timestamp(server_seconds, 0)?;
        return Some((body.clone(), at.to_rfc3339()));
    }
    None
}

fn app_version() -> String {
    if let Some(env_ver) = ["ZCODE_APP_VERSION", "ZCODE_MCE_OUTBOUND_APP_VERSION"]
        .iter()
        .find_map(|key| {
            std::env::var(key)
                .ok()
                .map(|value| value.trim().to_owned())
                .filter(|value| {
                    !value.is_empty()
                        && value.len() <= 32
                        && value
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
                })
        })
    {
        return env_ver;
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(plist) = fs::read_to_string("/Applications/ZCode.app/Contents/Info.plist") {
            if let Some(marker) = plist.find("<key>CFBundleShortVersionString</key>") {
                let tail = &plist[marker..];
                if let (Some(start), Some(end)) = (tail.find("<string>"), tail.find("</string>")) {
                    let ver = tail[start + 8..end].trim();
                    if !ver.is_empty()
                        && ver.len() <= 32
                        && ver
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
                    {
                        return ver.to_owned();
                    }
                }
            }
        }
    }
    "4.1.2".to_owned()
}

fn platform_key() -> &'static str {
    match (platform_name(), std::env::consts::ARCH) {
        ("win32", "x86_64") => "win32-x64",
        ("win32", "aarch64") => "win32-arm64",
        ("darwin", "x86_64") => "darwin-x64",
        ("darwin", "aarch64") => "darwin-arm64",
        ("linux", "x86_64") => "linux-x64",
        ("linux", "aarch64") => "linux-arm64",
        _ => "unknown-unknown",
    }
}

fn os_category() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

fn plan_time(plan: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        let value = plan.get(*key)?;
        if let Some(date) = value.as_str().and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok()) {
            return Some(date.to_rfc3339());
        }
        let ms = epoch_ms(number(Some(value)));
        (ms > 0).then(|| chrono::DateTime::from_timestamp_millis(ms)).flatten().map(|date| date.to_rfc3339())
    })
}

fn effective_plan_start(plan: &Value) -> Option<String> {
    let entitlements = plan.get("entitlements").and_then(Value::as_array);
    if let Some(entries) = entitlements.filter(|entries| !entries.is_empty()) {
        let times: Option<Vec<_>> = entries.iter().map(|e| plan_time(e, &["effective_at"])
            .and_then(|time| chrono::DateTime::parse_from_rfc3339(&time).ok())).collect();
        if let Some(earliest) = times.and_then(|times| times.into_iter().min()) {
            return Some(earliest.to_rfc3339());
        }
    }
    plan_time(plan, &["starts_at", "start_at", "effective_at", "effective_from", "start_time"])
}

fn plan_starts_after(plan: &Value, now: chrono::DateTime<chrono::Utc>) -> bool {
    effective_plan_start(plan).and_then(|v| chrono::DateTime::parse_from_rfc3339(&v).ok())
        .is_some_and(|start| start > now)
}

fn balance_sample_time(body: &Value) -> chrono::DateTime<chrono::Utc> {
    body.pointer("/data/server_time").and_then(Value::as_i64)
        .and_then(|time| chrono::DateTime::from_timestamp(time, 0))
        .unwrap_or_else(chrono::Utc::now)
}

fn pending_plan_rows(body: &Value) -> Vec<Value> {
    let now = balance_sample_time(body);
    body.pointer("/data/plans").and_then(Value::as_array).into_iter().flatten()
        .filter_map(|plan| {
            let status = text(plan, "status").unwrap_or_default().to_ascii_lowercase();
            let claimed = ["claimStatus", "claim_status"].iter().filter_map(|key| text(plan, key))
                .any(|status| status.eq_ignore_ascii_case("claimed"));
            let starts_at = effective_plan_start(plan);
            let future_start = plan_starts_after(plan, now);
            let owned = claimed || status == "active" || text(plan, "user_plan_id").is_some()
                || matches!(status.as_str(), "pending_activation" | "scheduled");
            if !owned || !(future_start || matches!(status.as_str(), "pending" | "pending_activation" | "scheduled" | "not_started")) {
                return None;
            }
            let label = text(plan, "name").or_else(|| text(plan, "display_name")).unwrap_or_else(|| "Start Plan".into());
            Some(json!({"kind": "meta", "pending_plan": {
                "name": label,
                "startsAt": starts_at,
                "expiresAt": plan_time(plan, &["expires_at", "end_at", "ends_at", "end_time"]),
            }}))
        })
        .collect()
}

fn start_plan_rows(body: &Value) -> Vec<Value> {
    let mut rows = pending_plan_rows(body);
    let plans = body.pointer("/data/plans").and_then(Value::as_array).into_iter().flatten();
    let balances = body.pointer("/data/balances").and_then(Value::as_array);
    let now = balance_sample_time(body);
    for plan in plans.filter(|plan| text(plan, "status").is_some_and(|status| status.eq_ignore_ascii_case("active"))
        && !plan_starts_after(plan, now)) {
        let plan_id = text(plan, "plan_id");
        let user_plan_id = text(plan, "user_plan_id");
        let owned: Vec<_> = balances.into_iter().flatten().filter(|balance| {
            match (user_plan_id.as_deref(), text(balance, "user_plan_id").as_deref()) {
                (Some(id), Some(owner)) => id == owner,
                _ => plan_id.as_deref().is_some_and(|id| text(balance, "plan_id").as_deref() == Some(id)),
            }
        }).collect();
        let name = text(plan, "name").unwrap_or_else(|| "Start Plan".into());
        let plan_expiry = plan_time(plan, &["ends_at", "expires_at"])
            .and_then(|date| chrono::DateTime::parse_from_rfc3339(&date).ok())
            .map_or(0, |date| date.timestamp_millis());
        rows.extend(owned.into_iter().filter_map(|balance| start_plan_row(balance, &name, plan_expiry)));
    }
    rows
}

fn start_plan_row(balance: &Value, plan_name: &str, plan_expiry: i64) -> Option<Value> {
    let used_raw = number(balance.get("used_units"));
    let remaining = number(balance.get("remaining_units"));
    let total = number(balance.get("total_units")).or_else(|| Some(used_raw? + remaining?))?;
    if total <= 0.0 {
        return None;
    }
    let used = used_raw
        .or_else(|| Some(total - remaining?))?
        .clamp(0.0, total);
    let start = epoch_ms(number(balance.get("period_start")));
    let end = epoch_ms(number(balance.get("period_end")));
    let expires = epoch_ms(number(balance.get("expires_at")));
    let expiry = if expires > 0 { expires } else { plan_expiry };
    let minutes = if end > start {
        (end - start) / MINUTE_MS
    } else {
        0
    };
    let bucket = text(balance, "bucket_id")
        .or_else(|| text(balance, "entitlement_id"))
        .unwrap_or_else(|| "balance".to_owned());
    let model = text(balance, "show_name")
        .or_else(|| text(balance, "entitlement_id"))
        .unwrap_or_else(|| "模型额度".to_owned());
    let label = format!("{plan_name} · {model}");
    Some(json!({
        "used_percent": (used / total * 100.0).clamp(0.0, 100.0),
        "window_minutes": minutes,
        "resets_at_ms": expiry,
        "label": label,
        "actual_total": total,
        "actual_remaining": total - used,
        "id": format!("start-plan:{bucket}"),
    }))
}

fn legacy_quota_rows(
    client: &ureq::Agent,
    store: &CredentialStore,
    keys: &[[u8; 32]],
) -> Vec<Value> {
    let deadline = std::time::Instant::now() + LEGACY_PROBE_BUDGET;
    for auth in auth_candidates(store, keys).into_iter().take(3) {
        let bases: &[&str] = if auth.zai {
            &["https://api.z.ai"]
        } else {
            &["https://bigmodel.cn", "https://open.bigmodel.cn"]
        };
        for base in bases {
            for style in ["bearer", "x-api-key"] {
                if std::time::Instant::now() >= deadline {
                    return Vec::new();
                }
                let mut request = client
                    .get(&format!("{base}/api/monitor/usage/quota/limit"))
                    .set("Accept", "application/json");
                request = if style == "bearer" {
                    request.set("Authorization", &format!("Bearer {}", auth.value))
                } else {
                    request.set("X-Api-Key", &auth.value)
                };
                let Some(body) = request
                    .call()
                    .ok()
                    .and_then(|response| response.into_json::<Value>().ok())
                else {
                    continue;
                };
                let Some(data) = body.get("data") else {
                    continue;
                };
                let plan = data.get("level").and_then(Value::as_str);
                let rows = data
                    .get("limits")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|limit| limit_row(limit, plan))
                    .collect::<Vec<_>>();
                if !rows.is_empty() {
                    return rows;
                }
            }
        }
    }
    Vec::new()
}

fn auth_candidates(store: &CredentialStore, keys: &[[u8; 32]]) -> Vec<AuthCandidate> {
    let active = opened(&store.value, "oauth:active_provider", keys)
        .map(|value| value.trim_matches(['"', '\'']).to_ascii_lowercase())
        .unwrap_or_default();
    let families = if active.contains("zai") {
        vec![("zai_cn", true), ("zai", true), ("bigmodel", false)]
    } else {
        vec![("bigmodel", false), ("zai_cn", true), ("zai", true)]
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (family, zai) in families {
        if let Some(value) = opened(&store.value, &format!("oauth:{family}:access_token"), keys)
            .filter(|value| !value.is_empty() && !value.bytes().any(|byte| byte.is_ascii_control()))
        {
            if seen.insert(value.clone()) {
                out.push(AuthCandidate { value, zai });
            }
        }
    }
    if let Some(object) = store.value.as_object() {
        for name in object.keys() {
            if !name.starts_with("account-provider:coding-plan:account:")
                || !name.ends_with(":api-key")
            {
                continue;
            }
            let Some(value) = opened(&store.value, name, keys).filter(|value| {
                !value.is_empty() && !value.bytes().any(|byte| byte.is_ascii_control())
            }) else {
                continue;
            };
            if seen.insert(value.clone()) {
                out.push(AuthCandidate {
                    value,
                    zai: name.contains(":zai:"),
                });
            }
        }
    }
    out
}

fn mcp_row(client: &ureq::Agent, token: &str, bigmodel: &str) -> Option<Value> {
    let authorization = format!("Bearer {token}");
    let body = client
        .get("https://zcode.z.ai/api/v1/mcp/usage")
        .set("Accept", "application/json")
        .set("Authorization", &authorization)
        .set("X-Bigmodel-Authorization", bigmodel)
        .set("Bigmodel-Target-Type", "PERSONAL")
        .call()
        .ok()?
        .into_json::<Value>()
        .ok()?;
    let data = body.get("data")?;
    let usage = data.get("total_usage")?;
    let used = number(usage.get("used"))?;
    let limit = number(usage.get("limit"))?;
    if limit <= 0.0 {
        return None;
    }
    let now = data.get("server_time").and_then(Value::as_i64).unwrap_or(0);
    let reset = data
        .get("next_refresh_at")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let minutes = if reset > now && now > 0 {
        ((reset - now) * 1000 / MINUTE_MS).max(1)
    } else {
        0
    };
    Some(json!({
        "used_percent": (used / limit * 100.0).clamp(0.0, 100.0),
        "window_minutes": minutes,
        "resets_at_ms": reset.saturating_mul(1000),
        "label": "ZCode MCP",
        "id": "mcp",
    }))
}

fn limit_row(limit: &Value, plan: Option<&str>) -> Option<Value> {
    let kind = limit.get("type").and_then(Value::as_str).unwrap_or("");
    let unit = limit.get("unit").and_then(Value::as_i64);
    let amount = limit.get("number").and_then(Value::as_i64);
    let (minutes, label, id) = match (kind, unit, amount) {
        ("TOKENS_LIMIT" | "CREDIT_LIMIT", Some(3), Some(hours)) => {
            (hours.max(1) * 60, format!("{hours} 小时"), "5h".to_owned())
        }
        ("TOKENS_LIMIT" | "CREDIT_LIMIT", Some(6), _) => {
            (10_080, "每周".to_owned(), "weekly".to_owned())
        }
        ("TIME_LIMIT", Some(5), Some(months)) if months > 0 => (
            months * 43_200,
            "工具调用".to_owned(),
            "tool-call".to_owned(),
        ),
        _ => return None,
    };
    let used = if let Some(percent) = number(limit.get("percentage")) {
        percent
    } else {
        let remaining = number(limit.get("remaining"))?;
        let current = number(limit.get("currentValue"))?;
        let total = current + remaining;
        if total <= 0.0 {
            return None;
        }
        current / total * 100.0
    }
    .clamp(0.0, 100.0);
    let reset = limit
        .get("nextResetTime")
        .and_then(Value::as_i64)
        .map(|value| {
            if value < 100_000_000_000 {
                value.saturating_mul(1000)
            } else {
                value
            }
        })
        .unwrap_or(0);
    Some(json!({
        "used_percent": used,
        "window_minutes": minutes,
        "resets_at_ms": reset,
        "label": plan.map(|plan| format!("{label} · {plan}")).unwrap_or(label),
        "id": id,
    }))
}

fn text(value: &Value, name: &str) -> Option<String> {
    value
        .get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?
        .as_f64()
        .or_else(|| value?.as_str()?.trim().parse().ok())?;
    value.is_finite().then_some(value)
}

fn epoch_ms(value: Option<f64>) -> i64 {
    let value = value
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(0.0);
    if value == 0.0 {
        0
    } else if value < 100_000_000_000.0 {
        (value * 1000.0) as i64
    } else {
        value as i64
    }
}

fn dedupe_rows(rows: Vec<Value>) -> Vec<Value> {
    let mut seen = HashSet::new();
    rows.into_iter()
        .filter(|row| {
            if row.get("kind").and_then(Value::as_str) == Some("meta") {
                return true;
            }
            let key = row
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            !key.is_empty() && seen.insert(key)
        })
        .collect()
}

#[cfg(test)]
#[test]
fn reads_owned_pending_plan_and_active_balances() {
    let body = json!({"data": {
        "plans": [
            {"plan_id": "weekend-build", "name": "ZCODE WEEKEND BUILD", "user_plan_id": "owned", "status": "active",
             "starts_at": "2026-12-04T22:15:00+08:00", "entitlements": [{"effective_at": "2099-12-04T23:00:00+08:00"}], "expires_at": "2099-12-07T09:00:00+08:00"},
            {"name": "Offer", "status": "pending", "claim_status": "claimable"},
            {"plan_id": "weekend-build-active", "user_plan_id": "active", "status": "active"}
        ],
        "balances": [{"user_plan_id": "active", "total_units": 200, "remaining_units": 150}]
    }});
    let rows = dedupe_rows(start_plan_rows(&body));
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["pending_plan"]["name"], "ZCODE WEEKEND BUILD");
    assert_eq!(rows[0]["pending_plan"]["startsAt"], "2099-12-04T23:00:00+08:00");
    assert_eq!(rows[1]["used_percent"], 25.0);
}

#[test]
fn accepts_only_recent_billing_cache_from_current_login() {
    let payload = json!({"code": 0, "data": {"server_time": 2_000, "plans": [], "balances": []}});
    let entry = json!({
        "url": format!("{ZCODE_ORIGIN}{BILLING_BALANCE_PATH}?app_version=4.1.2"),
        "success": true,
        "payload": payload,
    });
    let log = format!("[info] billing/balance {entry}");
    let session = chrono::DateTime::from_timestamp(1_999, 0).unwrap();
    assert!(cached_balance_from_log(&log, 2_001, session).is_some());
    assert!(cached_balance_from_log(&log, 2_000 + MAX_LOG_AGE_SECONDS, session).is_some());
    assert!(cached_balance_from_log(&log, 2_000 + MAX_LOG_AGE_SECONDS + 1, session).is_none());
    assert!(cached_balance_from_log(&log, 2_001, chrono::DateTime::from_timestamp(2_001, 0).unwrap()).is_none());
}

#[test]
fn decrypts_enc_v2_entries_and_rejects_undecryptable_envelopes() {
    use aes_gcm::aead::Aead;
    let key = [7u8; 32];
    let fp = key_fingerprint(&key);
    let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
    let iv = [3u8; 12];
    let sealed_bytes = cipher.encrypt(Nonce::from_slice(&iv), b"jwt-secret-token".as_ref()).unwrap();
    let split_at = sealed_bytes.len() - 16;
    let body = URL_SAFE_NO_PAD.encode(&sealed_bytes[..split_at]);
    let tag = URL_SAFE_NO_PAD.encode(&sealed_bytes[split_at..]);
    let iv_b64 = URL_SAFE_NO_PAD.encode(iv);
    let envelope = format!("enc:v2:os:{fp}:{iv_b64}.{tag}.{body}");

    let store = json!({
        "zcodejwttoken": envelope,
        "other": "enc:v2:os:000000000000000000000000:a.b.c"
    });
    assert_eq!(opened(&store, "zcodejwttoken", &[key]).as_deref(), Some("jwt-secret-token"));
    assert_eq!(opened(&store, "zcodejwttoken", &[[1u8; 32]]), None);
    assert_eq!(opened(&store, "other", &[key]), None);
}

#[test]
#[ignore = "Requires a recent successful request from the local ZCode client"]
fn live_zcode_billing_cache() {
    let rows = fetch(true);
    assert!(rows.iter().any(|row| row.get("pending_plan").is_some() || row.get("used_percent").is_some()));
}

#[test]
fn decodes_keyring_keys_across_base64url_standard_base64_and_hex() {
    let key = [0xFFu8; 32];
    let b64url = URL_SAFE_NO_PAD.encode(key);
    let b64std = STANDARD.encode(key);
    let hex_str = hex::encode(key);
    assert_eq!(decode_keyring_key(&format!("  {b64url}\n")), Some(key));
    assert_eq!(decode_keyring_key(&b64std), Some(key));
    assert_eq!(decode_keyring_key(&hex_str), Some(key));
    assert_eq!(decode_keyring_key(&format!("0x{hex_str}")), Some(key));
    assert_eq!(decode_keyring_key("not-a-valid-key"), None);
}

#[test]
fn evicts_cached_keyring_key_when_store_fingerprint_rotates() {
    let old_key = [1u8; 32];
    let new_key = [2u8; 32];
    let store = json!({
        "zcodejwttoken": format!("enc:v2:os:{}:a.b.c", key_fingerprint(&new_key)),
    });
    let expected = store_os_fingerprints(&store);
    assert!(!cached_key_matches_store(&old_key, &expected));
    assert!(cached_key_matches_store(&new_key, &expected));
    assert!(cached_key_matches_store(&old_key, &HashSet::new()));
}

#[test]
fn replaces_pending_plan_with_newer_balance_snapshot() {
    let plan = json!({"plan_id": "weekend", "user_plan_id": "owned", "status": "active",
        "name": "ZCODE WEEKEND BUILD", "entitlements": [{"effective_at": 1796396400}]});
    let before = json!({"data": {"server_time": 1796396399, "plans": [plan.clone()], "balances": []}});
    let after = json!({"data": {"server_time": 1796396401, "plans": [plan], "balances": [
        {"user_plan_id": "owned", "show_name": "GLM-5.4", "total_units": 100_000_000, "remaining_units": 75_000_000}
    ]}});
    let pending = start_plan_rows(&before);
    assert!(pending[0].get("pending_plan").is_some());
    let rows = prefer_latest_balance(Ok(before), Some((after, "2026-12-04T15:00:01Z".into())));
    assert!(!rows.iter().any(|row| row.get("pending_plan").is_some()));
    assert_eq!(rows[0]["actual_remaining"], 75_000_000.0);
    assert_eq!(rows[0]["used_percent"], 25.0);
    assert!(rows[1].get("cached_at").is_some());
}
