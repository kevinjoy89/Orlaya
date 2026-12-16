use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::OnceLock;

use aes::Aes256;
use cbc::cipher::{block_padding::NoPadding, BlockDecryptMut, KeyIvInit};
use chrono::{SecondsFormat, Utc};
use pbkdf2::pbkdf2_hmac;
use rusqlite::serialize::OwnedData;
use rusqlite::{Connection, MAIN_DB};
use serde_json::{json, Value};
use sha2::Sha256;

use super::source_registry::{self, FileKind, SourceFile};

const PASSWORD: &[u8] = b"1CqAknayQsrfH9Byp2QzynTckHGzRom9";
const KDF_SALT: [u8; 16] = [
    0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88,
];
const KDF_ROUNDS: u32 = 100_000;
const PAGE_SIZE: usize = 4096;
const PAGE_RESERVE: usize = 80;
const CIPHER_CONTENT: usize = PAGE_SIZE - PAGE_RESERVE;
const IV_SIZE: usize = 16;
const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

type Aes256CbcDec = cbc::Decryptor<Aes256>;

pub(super) struct ScanOutput {
    pub events: Vec<Value>,
}

pub(super) fn discover(tool: &str) -> Vec<SourceFile> {
    let env_name = match tool {
        "trae" => "TRAE_AGENT_DB",
        "trae_cn" => "TRAE_CN_AGENT_DB",
        _ => return Vec::new(),
    };
    let override_path = std::env::var_os(env_name);
    database_paths(tool, override_path, dirs::data_dir())
        .into_iter()
        .filter_map(|path| source_registry::stat_source_file(path, FileKind::Sqlite))
        .map(SourceFile::with_wal_activity)
        .collect()
}

fn database_paths(
    tool: &str,
    override_path: Option<OsString>,
    data_dir: Option<PathBuf>,
) -> Vec<PathBuf> {
    if let Some(override_path) = override_path {
        if override_path.is_empty() {
            return Vec::new();
        }
        let path = PathBuf::from(override_path);
        let database = if path.is_dir() {
            path.join("database.db")
        } else {
            path
        };
        return database.is_file().then_some(database).into_iter().collect();
    }
    let Some(data_dir) = data_dir else {
        return Vec::new();
    };
    let editions: &[&str] = match tool {
        "trae" => &["Trae"],
        "trae_cn" => &["Trae CN", "TRAE SOLO CN"],
        _ => return Vec::new(),
    };
    editions
        .iter()
        .map(|edition| {
            data_dir
                .join(edition)
                .join("ModularData/ai-agent/database.db")
        })
        .filter(|path| path.is_file())
        .collect()
}

pub(super) fn read(tool: &str, file: &SourceFile) -> Result<Option<ScanOutput>, String> {
    if file.kind != FileKind::Sqlite {
        return Ok(None);
    }
    let image = match decrypt_store(&file.path) {
        Ok(image) => image,
        Err(error) => return Err(error),
    };
    let mut connection = Connection::open_in_memory().map_err(|error| error.to_string())?;
    let raw = unsafe { rusqlite::ffi::sqlite3_malloc64(image.len() as u64).cast::<u8>() };
    let owned =
        NonNull::new(raw).ok_or_else(|| "cannot allocate decrypted database image".to_owned())?;
    unsafe { std::ptr::copy_nonoverlapping(image.as_ptr(), owned.as_ptr(), image.len()) };
    // SQLite owns and frees the buffer after deserialization.
    let database_image = unsafe { OwnedData::from_raw_nonnull(owned, image.len()) };
    connection
        .deserialize(MAIN_DB, database_image, true)
        .map_err(|error| format!("cannot read decrypted database image: {error}"))?;
    if !has_table(&connection, "chat_turn")? {
        return Ok(None);
    }
    read_turns(tool, file, &connection).map(|events| Some(ScanOutput { events }))
}

fn decrypt_store(path: &Path) -> Result<Vec<u8>, String> {
    let encrypted = std::fs::read(path).map_err(|error| error.to_string())?;
    if encrypted.is_empty() || encrypted.len() % PAGE_SIZE != 0 {
        return Err("encrypted database is not page aligned".to_owned());
    }
    let key = encryption_key();
    let mut pages = Vec::with_capacity(encrypted.len() / PAGE_SIZE);
    for (index, page) in encrypted.chunks_exact(PAGE_SIZE).enumerate() {
        pages.push(Some(decrypt_page(&key, page, index == 0).ok_or_else(
            || format!("database page {index} could not be decrypted"),
        )?));
    }

    let wal_path = wal_path(path);
    if let Ok(wal) = std::fs::read(wal_path) {
        apply_wal(&key, &wal, &mut pages)?;
    }

    let image_size = pages
        .len()
        .checked_mul(PAGE_SIZE)
        .ok_or_else(|| "decrypted database image is too large".to_owned())?;
    let mut image = Vec::new();
    image
        .try_reserve_exact(image_size)
        .map_err(|error| format!("cannot allocate decrypted database image: {error}"))?;
    for (index, page) in pages.iter().enumerate() {
        let content = page
            .as_ref()
            .ok_or_else(|| format!("database page {} is missing", index + 1))?;
        if index == 0 {
            image.extend_from_slice(SQLITE_HEADER);
        }
        image.extend_from_slice(content);
        image.resize(image.len() + PAGE_RESERVE, 0);
    }
    let header = image.get(16..24);
    let header_matches_store = header.is_some_and(|header| {
        header[0..2] == (PAGE_SIZE as u16).to_be_bytes()
            && matches!(header[2], 1 | 2)
            && matches!(header[3], 1 | 2)
            && header[4] == PAGE_RESERVE as u8
            && header[5] == 64
            && header[6] == 32
            && header[7] == 32
    });
    if image.get(..SQLITE_HEADER.len()) != Some(SQLITE_HEADER.as_slice()) || !header_matches_store {
        return Err("decrypted image failed the SQLite header check".to_owned());
    }
    Ok(image)
}

fn encryption_key() -> [u8; 32] {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    *KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        pbkdf2_hmac::<Sha256>(PASSWORD, &KDF_SALT, KDF_ROUNDS, &mut key);
        key
    })
}

fn decrypt_page(key: &[u8; 32], page: &[u8], first_page: bool) -> Option<Vec<u8>> {
    if page.len() != PAGE_SIZE {
        return None;
    }
    let body = if first_page {
        page.get(IV_SIZE..CIPHER_CONTENT)?
    } else {
        page.get(..CIPHER_CONTENT)?
    };
    let iv = page.get(CIPHER_CONTENT..CIPHER_CONTENT + IV_SIZE)?;
    let mut plaintext = body.to_vec();
    let decrypted = Aes256CbcDec::new_from_slices(key, iv)
        .ok()?
        .decrypt_padded_mut::<NoPadding>(&mut plaintext)
        .ok()?;
    Some(decrypted.to_vec())
}

fn apply_wal(key: &[u8; 32], wal: &[u8], pages: &mut Vec<Option<Vec<u8>>>) -> Result<(), String> {
    if wal.len() < 32
        || (wal[..4] != [0x37, 0x7f, 0x06, 0x82] && wal[..4] != [0x37, 0x7f, 0x06, 0x83])
    {
        return Ok(());
    }
    let header_salt = &wal[16..24];
    let frame_size = 24 + PAGE_SIZE;
    let mut offset = 32usize;
    let mut last_commit = None;
    while offset
        .checked_add(frame_size)
        .is_some_and(|end| end <= wal.len())
    {
        let header = &wal[offset..offset + 24];
        if &header[8..16] != header_salt {
            break;
        }
        let database_pages = usize::try_from(u32::from_be_bytes(header[4..8].try_into().unwrap()))
            .map_err(|error| format!("invalid WAL database size: {error}"))?;
        offset += frame_size;
        if database_pages > 0 {
            last_commit = Some((offset, database_pages));
        }
    }
    let Some((commit_end, database_pages)) = last_commit else {
        return Ok(());
    };

    let mut frame_offset = 32usize;
    while frame_offset + frame_size <= commit_end {
        let header = &wal[frame_offset..frame_offset + 24];
        let page_number = u32::from_be_bytes(header[0..4].try_into().unwrap()) as usize;
        let body = &wal[frame_offset + 24..frame_offset + frame_size];
        let content = decrypt_page(key, body, page_number == 1)
            .ok_or_else(|| format!("WAL page {page_number} could not be decrypted"))?;
        if page_number > 0 && page_number > pages.len() {
            pages
                .try_reserve(page_number - pages.len())
                .map_err(|error| format!("cannot allocate WAL database pages: {error}"))?;
            pages.resize_with(page_number, || None);
        }
        if page_number > 0 {
            pages[page_number - 1] = Some(content);
        }
        frame_offset += frame_size;
    }
    pages.truncate(database_pages);
    Ok(())
}

fn wal_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push("-wal");
    PathBuf::from(name)
}

fn read_turns(
    tool: &str,
    file: &SourceFile,
    connection: &Connection,
) -> Result<Vec<Value>, String> {
    let mut statement = connection
        .prepare(
            "SELECT t.turn_id, t.created_at, t.context, t.session_id, p.absolute_path, p.name, \
             prompt.token_usage, reply.token_usage \
             FROM chat_turn AS t \
             JOIN chat_session AS s ON s.session_id = t.session_id AND s.deleted_at = 0 \
             LEFT JOIN project AS p ON p.project_id = s.project_id \
             LEFT JOIN (SELECT session_id, message_id, MAX(token_usage) AS token_usage \
               FROM history_v2 WHERE deleted_at = 0 GROUP BY session_id, message_id) AS prompt \
               ON prompt.session_id = t.session_id AND prompt.message_id = t.reply_to_message_id \
             LEFT JOIN (SELECT session_id, message_id, MAX(token_usage) AS token_usage \
               FROM history_v2 WHERE deleted_at = 0 GROUP BY session_id, message_id) AS reply \
               ON reply.session_id = t.session_id AND reply.message_id = t.response_message_id \
             WHERE t.turn_status = 'completed' AND t.deleted_at = 0 \
             ORDER BY t.created_at, t.turn_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0).unwrap_or_default(),
                row.get::<_, i64>(1).unwrap_or_default(),
                row.get::<_, String>(2).unwrap_or_default(),
                row.get::<_, String>(3).unwrap_or_default(),
                row.get::<_, Option<String>>(4).ok().flatten(),
                row.get::<_, Option<String>>(5).ok().flatten(),
                row.get::<_, Option<i64>>(6).ok().flatten(),
                row.get::<_, Option<i64>>(7).ok().flatten(),
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut events = Vec::new();
    for row in rows {
        let (
            turn_id,
            created_at,
            raw_context,
            session,
            absolute_path,
            project_name,
            prompt_history,
            reply_history,
        ) = row.map_err(|error| error.to_string())?;
        if turn_id.is_empty() {
            continue;
        }
        let context: Value = serde_json::from_str(&raw_context).unwrap_or(Value::Null);
        let counts = counts_from(&context, prompt_history, reply_history);
        if counts.is_zero() {
            continue;
        }
        let timestamp_ms = timestamp_ms(created_at);
        let timestamp = chrono::DateTime::<Utc>::from_timestamp_millis(timestamp_ms)
            .unwrap_or_else(|| {
                chrono::DateTime::<Utc>::from_timestamp(0, 0).expect("epoch is valid")
            })
            .to_rfc3339_opts(SecondsFormat::Millis, true);
        let session_id = if session.is_empty() {
            &turn_id
        } else {
            &session
        };
        let project = absolute_path
            .as_deref()
            .and_then(basename)
            .or(project_name)
            .filter(|value| !value.is_empty());
        events.push(json!({
            "dedupeKey": turn_dedupe_key(tool, &turn_id),
            "tool": tool,
            "timestamp": timestamp,
            "model": model_from(&context),
            "inputTokens": counts.input,
            "outputTokens": counts.output,
            "cacheCreationTokens": counts.cache_creation,
            "cacheReadTokens": counts.cache_read,
            "thinkingTokens": counts.reasoning,
            "sessionId": session_id,
            "projectPath": project,
            "source": file.path.to_string_lossy(),
        }));
    }
    Ok(events)
}

fn turn_dedupe_key(tool: &str, turn_id: &str) -> String {
    format!("{tool}#{turn_id}")
}

#[derive(Default)]
struct Counts {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_creation: f64,
    reasoning: f64,
}

impl Counts {
    fn is_zero(&self) -> bool {
        self.input + self.cache_creation + self.cache_read + self.output == 0.0
    }
}

fn counts_from(context: &Value, prompt_history: Option<i64>, reply_history: Option<i64>) -> Counts {
    let usage = context.get("token_usage").and_then(Value::as_object);
    if let Some(usage) = usage {
        return Counts {
            input: usage_number(usage.get("prompt_tokens")),
            output: usage_number(usage.get("completion_tokens")),
            cache_read: usage_number(usage.get("cache_read_input_tokens")),
            cache_creation: usage_number(usage.get("cache_creation_input_tokens")),
            reasoning: usage_number(usage.get("reasoning_tokens")),
        };
    }
    Counts {
        input: prompt_history
            .map(|value| value.max(0) as f64)
            .unwrap_or(0.0),
        output: reply_history
            .map(|value| value.max(0) as f64)
            .unwrap_or(0.0),
        ..Counts::default()
    }
}

fn usage_number(value: Option<&Value>) -> f64 {
    value
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite())
        .unwrap_or(0.0)
}

fn model_from(context: &Value) -> Option<String> {
    let info = context
        .get("persist_user_message_context")?
        .get("model_info")?;
    let clean = |key: &str| {
        info.get(key)
            .and_then(Value::as_str)
            .map(|value| value.split("__").next().unwrap_or(value).trim().to_owned())
            .filter(|value| !value.is_empty())
    };
    clean("config_name").or_else(|| clean("model_name"))
}

fn basename(path: &str) -> Option<String> {
    path.rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .map(str::to_owned)
}

fn timestamp_ms(value: i64) -> i64 {
    value.saturating_mul(1000)
}

fn has_table(connection: &Connection, name: &str) -> Result<bool, String> {
    match connection.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        [name],
        |_| Ok(()),
    ) {
        Ok(()) => Ok(true),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encrypted_image(plain: &[u8]) -> Vec<u8> {
        use cbc::cipher::BlockEncryptMut;

        assert_eq!(plain.len() % PAGE_SIZE, 0);
        let key = encryption_key();
        let mut encrypted_image = Vec::with_capacity(plain.len());
        for (index, page_bytes) in plain.chunks_exact(PAGE_SIZE).enumerate() {
            let first_page = index == 0;
            let start = if first_page { IV_SIZE } else { 0 };
            let mut ciphertext = page_bytes[start..CIPHER_CONTENT].to_vec();
            let iv = [index as u8; IV_SIZE];
            let length = ciphertext.len();
            let ciphertext = cbc::Encryptor::<Aes256>::new_from_slices(&key, &iv)
                .unwrap()
                .encrypt_padded_mut::<NoPadding>(&mut ciphertext, length)
                .unwrap();
            let mut encrypted_page = vec![0; PAGE_SIZE];
            if first_page {
                encrypted_page[..IV_SIZE].copy_from_slice(&KDF_SALT);
            }
            encrypted_page[start..CIPHER_CONTENT].copy_from_slice(ciphertext);
            encrypted_page[CIPHER_CONTENT..CIPHER_CONTENT + IV_SIZE].copy_from_slice(&iv);
            encrypted_image.extend_from_slice(&encrypted_page);
        }
        encrypted_image
    }

    fn create_turn_database(path: &Path) {
        create_reserved_database(
            path,
            "CREATE TABLE project(project_id TEXT, absolute_path TEXT, name TEXT);\
             CREATE TABLE chat_session(session_id TEXT, project_id TEXT, deleted_at INTEGER);\
             CREATE TABLE chat_turn(turn_id TEXT, created_at INTEGER, context TEXT, session_id TEXT,\
               reply_to_message_id TEXT, response_message_id TEXT, turn_status TEXT, deleted_at INTEGER);\
             CREATE TABLE history_v2(session_id TEXT, message_id TEXT, token_usage INTEGER, deleted_at INTEGER);\
             INSERT INTO project VALUES ('project-1', '/workspace/project', 'project-name');\
             INSERT INTO project VALUES ('project-2', NULL, 'fallback-project');\
             INSERT INTO chat_session VALUES ('session-1', 'project-1', 0);\
             INSERT INTO chat_session VALUES ('session-2', 'project-2', 0);\
             INSERT INTO chat_session VALUES ('session-3', 'project-2', 0);\
             INSERT INTO chat_session VALUES ('deleted-session', 'project-2', 1);\
             INSERT INTO chat_turn VALUES ('turn-1', 1700000000,\
               '{\"token_usage\":{\"prompt_tokens\":100,\"completion_tokens\":20,\"cache_read_input_tokens\":30},\
                 \"persist_user_message_context\":{\"model_info\":{\"config_name\":\"model-1\"}}}',\
               'session-1', 'user-1', 'assistant-1', 'completed', 0);\
             INSERT INTO chat_turn VALUES ('turn-2', 1700000001,\
               '{\"token_usage\":{\"prompt_tokens\":12.5,\"completion_tokens\":2.25},\
                 \"persist_user_message_context\":{\"model_info\":{\"config_name\":\"Dola-Seed__suffix\"}}}',\
               'session-2', 'user-2', 'assistant-2', 'completed', 0);\
             INSERT INTO chat_turn VALUES ('turn-3', 1700000002, '{}',\
               'session-3', 'user-3', 'assistant-3', 'completed', 0);\
             INSERT INTO history_v2 VALUES ('session-3', 'user-3', 300, NULL);\
             INSERT INTO history_v2 VALUES ('session-3', 'assistant-3', 40, NULL);\
             INSERT INTO chat_turn VALUES ('turn-deleted', 1700000003,\
               '{\"token_usage\":{\"prompt_tokens\":999}}',\
               'deleted-session', 'user-d', 'assistant-d', 'completed', 0);",
        );
    }

    fn create_reserved_database(path: &Path, statements: &str) {
        let connection = Connection::open(path).unwrap();
        connection
            .pragma_update(None, "page_size", PAGE_SIZE as i64)
            .unwrap();
        let mut reserve = PAGE_RESERVE as i32;
        let main = std::ffi::CString::new("main").unwrap();
        let result = unsafe {
            rusqlite::ffi::sqlite3_file_control(
                connection.handle(),
                main.as_ptr(),
                rusqlite::ffi::SQLITE_FCNTL_RESERVE_BYTES,
                (&mut reserve as *mut i32).cast(),
            )
        };
        assert_eq!(result, rusqlite::ffi::SQLITE_OK);
        connection.execute_batch(statements).unwrap();
    }

    fn committed_wal(encrypted_pages: &[u8]) -> Vec<u8> {
        assert_eq!(encrypted_pages.len() % PAGE_SIZE, 0);
        let page_count = u32::try_from(encrypted_pages.len() / PAGE_SIZE).unwrap();
        let salt = [0xa5; 8];
        let mut wal = vec![0; 32];
        wal[..4].copy_from_slice(&[0x37, 0x7f, 0x06, 0x82]);
        wal[16..24].copy_from_slice(&salt);
        for (index, page) in encrypted_pages.chunks_exact(PAGE_SIZE).enumerate() {
            let mut frame = vec![0; 24];
            frame[..4].copy_from_slice(&(index as u32 + 1).to_be_bytes());
            if index + 1 == page_count as usize {
                frame[4..8].copy_from_slice(&page_count.to_be_bytes());
            }
            frame[8..16].copy_from_slice(&salt);
            wal.extend_from_slice(&frame);
            wal.extend_from_slice(page);
        }
        wal
    }

    #[test]
    fn an_environment_override_is_exclusive_and_accepts_a_directory() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("trae-discovery");
        let override_dir = directory.join("override");
        let fallback = directory.join("data");
        std::fs::create_dir_all(&override_dir).unwrap();
        let fallback_db = fallback.join("Trae/ModularData/ai-agent/database.db");
        std::fs::create_dir_all(fallback_db.parent().unwrap()).unwrap();
        std::fs::write(override_dir.join("database.db"), b"override").unwrap();
        std::fs::write(&fallback_db, b"fallback").unwrap();

        assert_eq!(
            database_paths(
                "trae",
                Some(override_dir.clone().into_os_string()),
                Some(fallback)
            ),
            vec![override_dir.join("database.db")]
        );
        assert!(database_paths(
            "trae",
            Some(OsString::new()),
            Some(directory.path().to_path_buf())
        )
        .is_empty());
    }

    #[test]
    fn default_international_and_china_editions_use_their_documented_roots() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("trae-default-roots");
        let international = directory.join("Trae/ModularData/ai-agent/database.db");
        let china = directory.join("Trae CN/ModularData/ai-agent/database.db");
        let china_solo = directory.join("TRAE SOLO CN/ModularData/ai-agent/database.db");
        for path in [&international, &china, &china_solo] {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"db").unwrap();
        }

        assert_eq!(
            database_paths("trae", None, Some(directory.path().to_path_buf())),
            vec![international]
        );
        assert_eq!(
            database_paths("trae_cn", None, Some(directory.path().to_path_buf())),
            vec![china, china_solo]
        );
    }

    #[test]
    fn decrypts_a_database_and_reads_a_completed_usage_turn() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("trae-encrypted-db");
        let plain_path = directory.path().join("plain.db");
        create_turn_database(&plain_path);
        let plain = std::fs::read(&plain_path).unwrap();
        assert_eq!(plain[20], PAGE_RESERVE as u8);

        let base_path = directory.path().join("base.db");
        create_reserved_database(
            &base_path,
            "CREATE TABLE marker(value INTEGER); INSERT INTO marker VALUES (1);",
        );
        let base = std::fs::read(&base_path).unwrap();

        let encrypted_path = directory.path().join("database.db");
        let encrypted_base = encrypted_image(&base);
        std::fs::write(&encrypted_path, &encrypted_base).unwrap();
        let wal = committed_wal(&encrypted_image(&plain));
        std::fs::write(wal_path(&encrypted_path), &wal).unwrap();
        let file = SourceFile {
            path: encrypted_path,
            kind: FileKind::Sqlite,
            size: (encrypted_base.len() + wal.len()) as u64,
            mtime_ms: 1_700_000_000_000,
        };

        let scan = read("trae", &file).unwrap().expect("chat_turn table");
        assert_eq!(scan.events.len(), 2);
        assert_eq!(scan.events[0]["dedupeKey"], "trae#turn-1");
        assert_eq!(scan.events[0]["timestamp"], "2023-11-14T22:13:20.000Z");
        assert_eq!(scan.events[0]["inputTokens"], json!(100.0));
        assert_eq!(scan.events[0]["cacheReadTokens"], json!(30.0));
        assert_eq!(scan.events[0]["outputTokens"], json!(20.0));
        assert_eq!(scan.events[0]["model"], "model-1");
        assert_eq!(scan.events[0]["projectPath"], "project");
        assert_eq!(scan.events[1]["dedupeKey"], "trae#turn-2");
        assert_eq!(scan.events[1]["inputTokens"], 12.5);
        assert_eq!(scan.events[1]["outputTokens"], 2.25);
        assert_eq!(scan.events[1]["model"], "Dola-Seed");
        assert_eq!(scan.events[1]["projectPath"], "fallback-project");
        assert_eq!(scan.events[1]["sessionId"], "session-2");
    }

    #[test]
    fn rejects_decrypted_images_with_unsupported_sqlite_headers() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("trae-invalid-header");
        let plain_path = directory.join("plain.db");
        create_reserved_database(&plain_path, "CREATE TABLE marker(value INTEGER);");
        let mut plain = std::fs::read(&plain_path).unwrap();
        plain[16..18].copy_from_slice(&1024u16.to_be_bytes());
        let encrypted_path = directory.join("database.db");
        std::fs::write(&encrypted_path, encrypted_image(&plain)).unwrap();

        assert!(decrypt_store(&encrypted_path).is_err());
    }

    #[test]
    fn ignores_a_valid_database_without_the_agent_turn_table() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("trae-unrecognized-db");
        let plain_path = directory.join("plain.db");
        create_reserved_database(&plain_path, "CREATE TABLE marker(value INTEGER);");
        let encrypted_path = directory.join("database.db");
        std::fs::write(
            &encrypted_path,
            encrypted_image(&std::fs::read(&plain_path).unwrap()),
        )
        .unwrap();
        let file = SourceFile {
            path: encrypted_path,
            kind: FileKind::Sqlite,
            size: std::fs::metadata(directory.join("database.db"))
                .unwrap()
                .len(),
            mtime_ms: 1_700_000_000_000,
        };

        assert!(read("trae", &file).unwrap().is_none());
    }

    #[test]
    fn token_usage_is_authoritative_and_history_is_only_the_fallback() {
        let counts = counts_from(
            &serde_json::json!({
                "token_usage": {
                    "prompt_tokens": 12.5,
                    "completion_tokens": "99",
                    "reasoning_tokens": 0.25
                }
            }),
            Some(400),
            Some(500),
        );
        assert_eq!(counts.input, 12.5);
        assert_eq!(counts.output, 0.0);
        assert_eq!(counts.reasoning, 0.25);

        let history = counts_from(&serde_json::json!({}), Some(40), Some(5));
        assert_eq!(history.input, 40.0);
        assert_eq!(history.output, 5.0);

        let model = serde_json::json!({
            "persist_user_message_context": {
                "model_info": {
                    "config_name": "  ",
                    "model_name": "backup-model__wire-suffix"
                }
            }
        });
        assert_eq!(model_from(&model).as_deref(), Some("backup-model"));
    }
}
