use std::path::{Path, PathBuf};
use std::time::Duration;

use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const BALANCE_ENDPOINT: &str = "https://credit.catpaw.meituan.com/api/credit/balance";
const MAX_CREDENTIAL_SIZE: u64 = 1024 * 1024;

pub(super) fn fetch() -> Vec<Value> {
    let Some(token) = read_token() else {
        return Vec::new();
    };
    if token
        .bytes()
        .any(|byte| byte.is_ascii_control() || matches!(byte, b';' | b','))
    {
        return Vec::new();
    }
    let client = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let response = client
        .get(BALANCE_ENDPOINT)
        .set("Accept", "application/json")
        .set("Cookie", &format!("mt_c_token={token}"))
        .call();
    let Some(body) = response
        .ok()
        .and_then(|response| response.into_json::<Value>().ok())
    else {
        return Vec::new();
    };
    map_balance(&body)
}

fn map_balance(body: &Value) -> Vec<Value> {
    if body.get("code").and_then(Value::as_i64) != Some(0) {
        return Vec::new();
    }
    let Some(data) = body.get("data") else {
        return Vec::new();
    };
    let Some(total) = decimal(data.get("totalCredits")) else {
        return Vec::new();
    };
    let Some(available) = decimal(data.get("availableCredits")) else {
        return Vec::new();
    };
    if total <= 0.0 {
        return Vec::new();
    }
    let spent = (total - available).clamp(0.0, total);
    let used = (spent / total * 100.0).clamp(0.0, 100.0);
    vec![json!({
        "used_percent": used,
        "window_minutes": 43_200,
        "resets_at_ms": 0,
        "label": format!("Credits {}/{}", compact(spent), compact(total)),
        "id": "credits",
    })]
}

fn decimal(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    let number = value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse::<f64>().ok())?;
    number.is_finite().then_some(number)
}

fn compact(value: f64) -> String {
    let value = format!("{value:.2}");
    value
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}

fn read_token() -> Option<String> {
    token_from_new_store().or_else(token_from_legacy_database)
}

fn token_from_new_store() -> Option<String> {
    let path = std::env::var_os("CATPAW_CREDENTIAL_FILE")
        .map(PathBuf::from)
        .or_else(|| dirs::data_dir().map(|dir| dir.join("catpaw-moon/catx-credential.json")))?;
    let value: Value = serde_json::from_slice(&read_limited(&path)?).ok()?;
    let encoded = value.get("ssoTokenEnc")?.as_str()?;
    let envelope = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .ok()?;
    if envelope.len() <= 28 {
        return None;
    }
    let (nonce, tail) = envelope.split_at(12);
    let (tag, ciphertext) = tail.split_at(16);
    let mut sealed = ciphertext.to_vec();
    sealed.extend_from_slice(tag);
    let id = machine_id()?;
    let key = Sha256::digest(format!("{id}:catpaw-desk-token-v2"));
    let plaintext = Aes256Gcm::new_from_slice(&key)
        .ok()?
        .decrypt(Nonce::from_slice(nonce), sealed.as_ref())
        .ok()?;
    let session: Value = serde_json::from_slice(&plaintext).ok()?;
    let token = session
        .get("access_token")
        .or_else(|| session.get("ssoToken"))?
        .as_str()?;
    (!token.is_empty()).then(|| token.to_string())
}

fn machine_id() -> Option<String> {
    std::env::var("CATPAW_MACHINE_ID")
        .ok()
        .filter(|id| !id.trim().is_empty())
        .or_else(machine_id_from_os)
}

#[cfg(windows)]
fn machine_id_from_os() -> Option<String> {
    let output = std::process::Command::new("reg")
        .args([
            "query",
            r"HKLM\SOFTWARE\Microsoft\Cryptography",
            "/v",
            "MachineGuid",
        ])
        .output()
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    text.lines()
        .find(|line| line.contains("MachineGuid"))
        .and_then(|line| line.split_whitespace().last())
        .map(str::to_owned)
        .filter(|id| !id.is_empty())
}

#[cfg(target_os = "macos")]
fn machine_id_from_os() -> Option<String> {
    let output = std::process::Command::new("ioreg")
        .args(["-rd1", "-c", "IOPlatformExpertDevice"])
        .output()
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    let value = text
        .lines()
        .find(|line| line.contains("IOPlatformUUID"))?
        .split('"')
        .nth(3)?
        .trim();
    (!value.is_empty()).then(|| value.to_owned())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn machine_id_from_os() -> Option<String> {
    ["/var/lib/dbus/machine-id", "/etc/machine-id"]
        .iter()
        .find_map(|path| std::fs::read_to_string(path).ok())
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
}

#[cfg(not(any(windows, unix)))]
fn machine_id_from_os() -> Option<String> {
    None
}

fn token_from_legacy_database() -> Option<String> {
    let path = std::env::var_os("CATPAW_STATE_DB")
        .map(PathBuf::from)
        .or_else(|| {
            dirs::data_dir().map(|dir| dir.join("CatPawAI/User/globalStorage/state.vscdb"))
        })?;
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    token_from_state_table(&connection)
}

fn token_from_state_table(connection: &Connection) -> Option<String> {
    let value: Option<String> = connection
        .query_row(
            "SELECT value FROM ItemTable WHERE key = ?1",
            ["catpaw.mt-authentication"],
            |row| row.get(0),
        )
        .optional()
        .ok()?;
    let outer: Value = serde_json::from_str(value.as_deref()?).ok()?;
    let inner: Value = serde_json::from_str(outer.get("mt.auth")?.as_str()?).ok()?;
    let token = inner.pointer("/sessions/0/accessToken")?.as_str()?.trim();
    (!token.is_empty()).then(|| token.to_owned())
}

fn read_limited(path: &Path) -> Option<Vec<u8>> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_CREDENTIAL_SIZE {
        return None;
    }
    std::fs::read(path).ok()
}
