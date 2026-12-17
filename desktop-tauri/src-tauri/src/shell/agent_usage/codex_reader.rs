//! Discover and incrementally parse Codex session JSONL files

use std::fs::{self, File, Metadata};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Local, NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub(super) fn read_complete_line<R: BufRead>(
    reader: &mut R,
    line: &mut Vec<u8>,
) -> io::Result<usize> {
    reader.read_until(b'\n', line)
}

/// Attribution state for one JSONL stream, including across incremental reads
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SessionContext {
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    meta_model: Option<String>,
    #[serde(default)]
    turn_model: Option<String>,
    #[serde(default)]
    previous_usage: Option<Value>,
}

impl SessionContext {
    fn effective_model(&self) -> Option<String> {
        self.turn_model
            .clone()
            .or_else(|| self.meta_model.clone())
            .or_else(|| self.model.clone())
    }

    fn refresh_model(&mut self) {
        self.model = self.effective_model();
    }
}

/// A single reported call, with cache and reasoning represented as subcategories
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct CodexUsage {
    pub timestamp_ms: i64,
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub model: Option<String>,
    pub input_tokens: f64,
    pub output_tokens: f64,
    pub cache_read_tokens: f64,
    pub cache_creation_tokens: f64,
    pub reasoning_tokens: f64,
}

/// Persist only after the returned events have been accepted by the gateway
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FileState {
    pub offset: u64,
    pub context: SessionContext,
    #[serde(default)]
    generation: u64,
    identity: Option<FileIdentity>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    anchor: Vec<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    anchor_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct FileIdentity {
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(not(unix))]
    created_nanos: Option<u128>,
}

impl FileIdentity {
    fn same_file(&self, other: &Self) -> bool {
        #[cfg(unix)]
        {
            // Ignore st_dev because macOS APFS reboots or remounts can renumber device IDs
            self.inode == other.inode
        }
        #[cfg(not(unix))]
        {
            self == other
        }
    }
}

fn identity(metadata: &Metadata) -> FileIdentity {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        FileIdentity {
            device: metadata.dev(),
            inode: metadata.ino(),
        }
    }
    #[cfg(not(unix))]
    {
        let created_nanos = metadata
            .created()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos());
        FileIdentity { created_nanos }
    }
}

/// List JSONL files below the configured root without traversing child symlinks
pub(crate) fn discover(root: &Path) -> io::Result<Vec<PathBuf>> {
    fn visit(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) -> io::Result<()> {
        if depth > 6 {
            return Ok(());
        }
        for entry in fs::read_dir(dir)? {
            let Ok(entry) = entry else { continue };
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                if let Err(error) = visit(&path, depth + 1, out) {
                    log::warn!("Cannot inspect a Codex session directory: {error}");
                }
            } else if kind.is_file() && path.extension().is_some_and(|ext| ext == "jsonl") {
                out.push(path);
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    visit(root, 0, &mut files)?;
    files.sort();
    Ok(files)
}

pub(crate) fn sessions_root() -> Option<PathBuf> {
    let home = std::env::var_os("CODEX_HOME")
        .filter(|value| !value.to_string_lossy().trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|path| path.join(".codex")))?;
    Some(home.join("sessions"))
}

/// A byte position identifies the line within this particular file generation
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct LocatedUsage {
    pub line_offset: u64,
    pub usage: CodexUsage,
}

fn metadata_matches(metadata: &Metadata, size: u64, mtime_ms: i64) -> bool {
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|duration| i64::try_from(duration.as_millis()).ok());
    metadata.len() == size && modified == Some(mtime_ms)
}

/// Recover context at an acknowledged cursor without replaying recorded events
pub(crate) fn migrate_cursor(
    path: &Path,
    offset: u64,
    size: u64,
    mtime_ms: i64,
) -> io::Result<FileState> {
    let file = File::open(path)?;
    let initial = file.metadata()?;
    // An active session can append after the legacy scanner last saved its cursor
    if offset > size || (initial.len() <= size && !metadata_matches(&initial, size, mtime_ms)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "source changed since cursor was saved",
        ));
    }
    let source_identity = identity(&initial);
    let mut reader = BufReader::new(file.take(offset));
    let mut context = SessionContext {
        session_id: Some(fallback_session(path)),
        ..SessionContext::default()
    };
    let mut consumed = 0u64;
    while consumed < offset {
        let mut line = Vec::new();
        let read = read_complete_line(&mut reader, &mut line)?;
        if read == 0 || line.last() != Some(&b'\n') {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "cursor is not at a line boundary",
            ));
        }
        consumed += read as u64;
        if let Ok(line) = std::str::from_utf8(&line) {
            let _ = parse_line(line, &mut context);
        }
    }
    let mut file = reader.into_inner().into_inner();
    let anchor_len = offset.min(64) as usize;
    file.seek(SeekFrom::Start(offset - anchor_len as u64))?;
    let mut anchor = vec![0; anchor_len];
    file.read_exact(&mut anchor)?;
    let after = file.metadata()?;
    let current_path = fs::metadata(path)?;
    let unchanged_or_appended = |metadata: &Metadata| {
        metadata.len() > initial.len()
            || (metadata.len() == initial.len()
                && metadata.modified().ok() == initial.modified().ok())
    };
    if identity(&after) != source_identity
        || identity(&current_path) != source_identity
        || !unchanged_or_appended(&after)
        || !unchanged_or_appended(&current_path)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "source changed during cursor migration",
        ));
    }
    Ok(FileState {
        offset,
        context,
        generation: 0,
        identity: Some(source_identity),
        anchor: Vec::new(),
        anchor_hash: Some(hex::encode(Sha256::digest(&anchor))),
    })
}

/// Stable ingestion identity for one line in the current file generation
pub(crate) fn to_gateway_event(
    path: &Path,
    state: &FileState,
    event: &LocatedUsage,
) -> Option<Value> {
    let identity = state.identity.as_ref()?;
    let mut digest = Sha256::new();
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        digest.update(path.as_os_str().as_bytes());
    }
    #[cfg(not(unix))]
    digest.update(path.to_string_lossy().as_bytes());
    digest.update(serde_json::to_vec(identity).ok()?);
    digest.update(state.generation.to_be_bytes());
    let id = hex::encode(digest.finalize());
    let usage = &event.usage;
    let timestamp = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(usage.timestamp_ms)?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    Some(serde_json::json!({
        "dedupeKey": format!("codex-v2#{id}:{}", event.line_offset),
        "tool": "codex",
        "timestamp": timestamp,
        "model": usage.model,
        "inputTokens": usage.input_tokens,
        "outputTokens": usage.output_tokens,
        "cacheCreationTokens": usage.cache_creation_tokens,
        "cacheReadTokens": usage.cache_read_tokens,
        "thinkingTokens": usage.reasoning_tokens,
        "sessionId": usage.session_id,
        "projectPath": usage.cwd,
    }))
}

pub(crate) fn same_generation(previous: &FileState, next: &FileState) -> bool {
    previous.identity.is_none()
        || (previous.generation == next.generation
            && previous
                .identity
                .as_ref()
                .zip(next.identity.as_ref())
                .is_some_and(|(a, b)| a.same_file(b)))
}

pub(crate) fn prepare_file(
    path: &Path,
    previous: &FileState,
) -> io::Result<(Vec<Value>, FileState)> {
    let (events, next) = read_file(path, previous)?;
    let events: Vec<Value> = events
        .iter()
        .map(|event| {
            to_gateway_event(path, &next, event).ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidData, "cannot identify usage event")
            })
        })
        .collect::<io::Result<_>>()?;
    Ok((events, next))
}

/// Return the new cursor only after every batch has been acknowledged
#[cfg(test)]
pub(crate) fn ingest_file<F>(
    path: &Path,
    previous: &FileState,
    batch_size: usize,
    mut send: F,
) -> io::Result<FileState>
where
    F: FnMut(&[Value]) -> io::Result<()>,
{
    if batch_size == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "batch size must be positive",
        ));
    }
    let (events, next) = prepare_file(path, previous)?;
    for batch in events.chunks(batch_size) {
        send(batch)?;
    }
    Ok(next)
}

/// Read only newline-terminated lines, leaving a partial tail for the next pass
pub(crate) fn read_file(
    path: &Path,
    previous: &FileState,
) -> io::Result<(Vec<LocatedUsage>, FileState)> {
    let mut file = File::open(path)?;
    let metadata = file.metadata()?;
    let current_identity = identity(&metadata);
    let mut state = previous.clone();
    let anchor_len = if state.anchor_hash.is_some() {
        state.offset.min(64)
    } else {
        state.anchor.len() as u64
    };
    let identity_matches = state.identity.as_ref().is_some_and(|saved| {
        saved == &current_identity
            || ((state.offset == 0 || anchor_len > 0) && saved.same_file(&current_identity))
    });
    let mut matches = identity_matches
        && state.offset <= metadata.len()
        && anchor_len <= state.offset;
    if matches && anchor_len > 0 {
        file.seek(SeekFrom::Start(state.offset - anchor_len))?;
        let mut actual = vec![0; anchor_len as usize];
        file.read_exact(&mut actual)?;
        matches = if let Some(expected) = &state.anchor_hash {
            &hex::encode(Sha256::digest(&actual)) == expected
        } else {
            actual == state.anchor
        };
    }
    if !matches {
        let generation = if state.identity.is_some() {
            state.generation.saturating_add(1)
        } else {
            state.generation
        };
        state = FileState::default();
        state.generation = generation;
    }
    if state.context.session_id.is_none() {
        state.context.session_id = Some(fallback_session(path));
    }
    state.identity = Some(current_identity);
    file.seek(SeekFrom::Start(state.offset))?;
    let limit = metadata.len() - state.offset;
    let mut reader = BufReader::new(file.take(limit));
    let mut events = Vec::new();
    loop {
        let mut bytes = Vec::new();
        let n = read_complete_line(&mut reader, &mut bytes)?;
        if n == 0 || bytes.last() != Some(&b'\n') {
            break;
        }
        let line_offset = state.offset;
        state.offset += n as u64;
        if let Ok(line) = std::str::from_utf8(&bytes) {
            if let Some(usage) = parse_line(line, &mut state.context) {
                events.push(LocatedUsage { line_offset, usage });
            }
        }
    }
    let mut file = reader.into_inner().into_inner();
    let anchor_len = state.offset.min(64) as usize;
    file.seek(SeekFrom::Start(state.offset - anchor_len as u64))?;
    let mut anchor = vec![0; anchor_len];
    file.read_exact(&mut anchor)?;
    state.anchor.clear();
    state.anchor_hash = Some(hex::encode(Sha256::digest(&anchor)));
    let after = file.metadata()?;
    let current_path = fs::metadata(path)?;
    if identity(&after) != state.identity.clone().unwrap()
        || identity(&current_path) != state.identity.clone().unwrap()
        || after.len() < state.offset
        || current_path.len() < state.offset
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file changed while reading",
        ));
    }
    Ok((events, state))
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn count(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap_or_default()
}

fn timestamp_ms(value: Option<&Value>) -> Option<i64> {
    let stamp = value?.as_str()?.trim();
    if stamp.is_empty() {
        return None;
    }
    if let Ok(timestamp) = DateTime::parse_from_rfc3339(stamp) {
        return Some(timestamp.timestamp_millis());
    }
    if let Ok(timestamp) = NaiveDateTime::parse_from_str(stamp, "%Y-%m-%dT%H:%M:%S%.f") {
        return Local
            .from_local_datetime(&timestamp)
            .single()
            .map(|timestamp| timestamp.timestamp_millis());
    }
    let epoch = stamp.parse::<i64>().ok()?;
    if epoch < 10_000_000_000 {
        epoch.checked_mul(1000)
    } else {
        Some(epoch)
    }
}

fn fallback_session(path: &Path) -> String {
    let uuid = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .and_then(|stem| {
            let tail = match stem.rsplit_once('_') {
                Some((_, tail)) if tail.len() == 36 => tail,
                _ if stem.len() >= 36 => &stem[stem.len() - 36..],
                _ => return None,
            };
            let valid = tail.len() == 36
                && tail
                    .chars()
                    .enumerate()
                    .all(|(index, character)| match index {
                        8 | 13 | 18 | 23 => character == '-',
                        _ => character.is_ascii_hexdigit(),
                    });
            valid.then(|| tail.to_ascii_lowercase())
        });
    uuid.unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// Consume one line and update attribution, returning its token usage record
pub(crate) fn parse_line(line: &str, context: &mut SessionContext) -> Option<CodexUsage> {
    let row: Value = serde_json::from_str(line).ok()?;
    let payload = row.get("payload")?;
    payload.as_object()?;
    match row.get("type")?.as_str()? {
        "session_meta" => {
            if let Some(session_id) = text(payload, "session_id").or_else(|| text(payload, "id")) {
                context.session_id = Some(session_id);
            }
            if let Some(cwd) = text(payload, "cwd") {
                context.cwd = Some(cwd);
            }
            if let Some(model) = text(payload, "model") {
                context.meta_model = Some(model);
            }
            context.turn_model = None;
            context.refresh_model();
            context.previous_usage = None;
            None
        }
        "turn_context" => {
            if let Some(model) = text(payload, "model") {
                context.turn_model = Some(model);
            }
            if context.cwd.is_none() {
                context.cwd = text(payload, "cwd");
            }
            context.refresh_model();
            None
        }
        "event_msg" if payload.get("type")?.as_str()? == "token_count" => {
            let timestamp_ms = timestamp_ms(row.get("timestamp"))?;
            let usage = payload.pointer("/info/last_token_usage")?;
            if !usage.is_object() {
                return None;
            }
            let input = count(usage, "input_tokens");
            let output = count(usage, "output_tokens").max(0.0);
            let cache_read = count(usage, "cached_input_tokens").max(0.0);
            let cache_creation = count(usage, "cache_write_input_tokens").max(0.0);
            let reasoning = count(usage, "reasoning_output_tokens").max(0.0);
            let uncached = (input - cache_read).max(0.0);
            if uncached + output + cache_read + cache_creation == 0.0 {
                return None;
            }
            let accumulated = payload
                .pointer("/info/total_token_usage/total_tokens")
                .and_then(Value::as_f64)
                .unwrap_or_default();
            let reported_total = count(usage, "total_tokens");
            let signature = serde_json::json!([
                accumulated,
                uncached,
                output,
                cache_read,
                cache_creation,
                reasoning,
                reported_total
            ]);
            let old_accumulated = payload
                .pointer("/info/total_token_usage/total_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let old_reported_total = usage
                .get("total_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let current_signature = serde_json::json!([
                old_accumulated,
                input,
                output,
                cache_read,
                cache_creation,
                reasoning,
                old_reported_total
            ]);
            let legacy_signature = serde_json::json!([old_accumulated, usage]);
            let repeated = context.previous_usage.as_ref().is_some_and(|previous| {
                previous == &signature
                    || previous == &current_signature
                    || previous == &legacy_signature
            });
            if accumulated > 0.0 && repeated {
                return None;
            }
            context.previous_usage = Some(signature);
            Some(CodexUsage {
                timestamp_ms,
                session_id: context.session_id.clone(),
                cwd: context.cwd.clone(),
                model: context.model.clone(),
                input_tokens: uncached,
                output_tokens: output,
                cache_read_tokens: cache_read,
                cache_creation_tokens: cache_creation,
                reasoning_tokens: reasoning,
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);
    const META: &str = "{\"type\":\"session_meta\",\"payload\":{\"id\":\"s\",\"model\":\"m\"}}\n";
    const USAGE: &str = "{\"timestamp\":\"2024-01-01T00:00:00Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"last_token_usage\":{\"input_tokens\":42}}}}\n";

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "orlaya-reader-{}-{}",
                std::process::id(),
                NEXT_DIR.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn discovery_and_partial_tail_preserve_context_and_offset() {
        let dir = TempDir::new();
        let subdir = dir.0.join("sessions");
        fs::create_dir(&subdir).unwrap();
        let path = subdir.join("one.jsonl");
        fs::write(subdir.join("ignored.txt"), "x").unwrap();
        let split = USAGE.len() / 2;
        fs::write(&path, format!("{META}{}", &USAGE[..split])).unwrap();
        assert_eq!(discover(&dir.0).unwrap(), vec![path.clone()]);
        let (first, state) = read_file(&path, &FileState::default()).unwrap();
        assert!(first.is_empty());
        assert_eq!(state.offset, META.len() as u64);
        let state: FileState =
            serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(USAGE[split..].as_bytes()).unwrap();
        let (events, next) = read_file(&path, &state).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].line_offset, META.len() as u64);
        assert_eq!(events[0].usage.model.as_deref(), Some("m"));
        assert_eq!(events[0].usage.session_id.as_deref(), Some("s"));
        assert_eq!(next.offset, (META.len() + USAGE.len()) as u64);
        assert!(read_file(&path, &next).unwrap().0.is_empty());
        let serialized = serde_json::to_string(&next).unwrap();
        assert!(!serialized.contains("anchor\":["));
        assert!(serialized.contains("anchor_hash"));
        let mut legacy = next.clone();
        legacy.anchor_hash = None;
        let contents = fs::read(&path).unwrap();
        legacy.anchor = contents[contents.len().saturating_sub(64)..].to_vec();
        let (events, upgraded) = read_file(&path, &legacy).unwrap();
        assert!(events.is_empty());
        assert!(upgraded.anchor.is_empty());
        assert!(upgraded.anchor_hash.is_some());
    }

    #[cfg(unix)]
    #[test]
    fn discovery_accepts_configured_symlink_root_without_following_child_links() {
        let dir = TempDir::new();
        let root = dir.0.join("actual");
        let link = dir.0.join("configured");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("one.jsonl"), "{}\n").unwrap();
        std::os::unix::fs::symlink(&root, &link).unwrap();
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();
        assert_eq!(discover(&link).unwrap(), vec![link.join("one.jsonl")]);
    }

    #[test]
    fn migrates_an_acknowledged_cursor_without_replaying_events() {
        let dir = TempDir::new();
        let path = dir.0.join("one.jsonl");
        fs::write(&path, format!("{META}{USAGE}")).unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let mtime = metadata
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let state = migrate_cursor(&path, metadata.len(), metadata.len(), mtime).unwrap();
        assert_eq!(state.context.session_id.as_deref(), Some("s"));
        assert!(read_file(&path, &state).unwrap().0.is_empty());
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(USAGE.as_bytes())
            .unwrap();
        let (events, _) = read_file(&path, &state).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].usage.model.as_deref(), Some("m"));
        let after_append = migrate_cursor(&path, metadata.len(), metadata.len(), mtime).unwrap();
        assert_eq!(read_file(&path, &after_append).unwrap().0, events);
    }

    #[test]
    fn refuses_to_migrate_a_cursor_in_the_middle_of_a_line() {
        let dir = TempDir::new();
        let path = dir.0.join("one.jsonl");
        fs::write(&path, META).unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let mtime = metadata
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        assert!(migrate_cursor(&path, 3, metadata.len(), mtime).is_err());
    }

    #[test]
    fn reads_lines_larger_than_the_old_arbitrary_limit() {
        let size = 16 * 1024 * 1024 + 1;
        let mut bytes = vec![b'x'; size];
        bytes.push(b'\n');
        bytes.extend_from_slice(b"next\n");
        let mut reader = std::io::Cursor::new(bytes);
        let mut line = Vec::new();

        assert_eq!(
            read_complete_line(&mut reader, &mut line).unwrap(),
            size + 1
        );
        assert_eq!(line.len(), size + 1);
        line.clear();
        assert_eq!(read_complete_line(&mut reader, &mut line).unwrap(), 5);
        assert_eq!(line, b"next\n");
    }

    #[test]
    fn truncation_and_rotation_reset_context() {
        let dir = TempDir::new();
        let path = dir.0.join("one.jsonl");
        fs::write(&path, format!("{META}{USAGE}")).unwrap();
        let (_, state) = read_file(&path, &FileState::default()).unwrap();
        fs::write(&path, USAGE).unwrap();
        let (events, truncated) = read_file(&path, &state).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].usage.session_id.as_deref(),
            Some(path.to_str().unwrap())
        );
        fs::rename(&path, dir.0.join("old")).unwrap();
        fs::write(&path, format!("{META}{USAGE}")).unwrap();
        let (events, rotated) = read_file(&path, &truncated).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].usage.session_id.as_deref(), Some("s"));
        assert_eq!(rotated.generation, truncated.generation + 1);
        #[cfg(unix)]
        assert_ne!(rotated.identity, truncated.identity);

        // Windows may reuse the creation timestamp, so also exercise rotation with equal identities
        let mut same_identity = truncated;
        same_identity.identity = rotated.identity.clone();
        let (replayed, recovered) = read_file(&path, &same_identity).unwrap();
        assert_eq!(replayed.len(), 1);
        assert_eq!(replayed[0].usage.session_id.as_deref(), Some("s"));
        assert_eq!(recovered, rotated);
    }

    #[test]
    fn detects_same_size_rewrite_near_cursor() {
        let dir = TempDir::new();
        let path = dir.0.join("one.jsonl");
        fs::write(&path, format!("{META}{USAGE}")).unwrap();
        let (_, state) = read_file(&path, &FileState::default()).unwrap();
        let replacement = USAGE.replace("42", "43");
        fs::write(&path, format!("{META}{replacement}")).unwrap();
        let (events, _) = read_file(&path, &state).unwrap();
        assert_eq!(events[0].usage.input_tokens, 43.0);
    }

    #[test]
    fn produces_stable_keys_for_retries_and_new_keys_after_rewrite() {
        let dir = TempDir::new();
        let path = dir.0.join("one.jsonl");
        fs::write(&path, format!("{META}{USAGE}")).unwrap();
        let (first, state) = read_file(&path, &FileState::default()).unwrap();
        let first_event = to_gateway_event(&path, &state, &first[0]).unwrap();
        assert_eq!(first_event["tool"], "codex");
        assert_eq!(first_event["inputTokens"], 42.0);
        assert_eq!(first_event["sessionId"], "s");
        let retry = to_gateway_event(&path, &state, &first[0]).unwrap();
        assert_eq!(first_event["dedupeKey"], retry["dedupeKey"]);
        fs::write(&path, format!("{META}{}", USAGE.replace("42", "43"))).unwrap();
        let (replacement, next) = read_file(&path, &state).unwrap();
        let replaced = to_gateway_event(&path, &next, &replacement[0]).unwrap();
        assert_ne!(first_event["dedupeKey"], replaced["dedupeKey"]);
    }

    #[test]
    fn does_not_advance_state_after_a_partial_batch_failure() {
        let dir = TempDir::new();
        let path = dir.0.join("one.jsonl");
        fs::write(&path, format!("{META}{USAGE}{USAGE}")).unwrap();
        let previous = FileState::default();
        let mut accepted = std::collections::HashSet::new();
        let mut attempts = 0;
        let result = ingest_file(&path, &previous, 1, |batch| {
            attempts += 1;
            if attempts == 2 {
                return Err(io::Error::other("synthetic failure"));
            }
            accepted.insert(batch[0]["dedupeKey"].as_str().unwrap().to_string());
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(accepted.len(), 1);
        let next = ingest_file(&path, &previous, 1, |batch| {
            accepted.insert(batch[0]["dedupeKey"].as_str().unwrap().to_string());
            Ok(())
        })
        .unwrap();
        assert_eq!(accepted.len(), 2);
        assert_eq!(next.offset, (META.len() + 2 * USAGE.len()) as u64);
        assert!(read_file(&path, &next).unwrap().0.is_empty());
    }

    #[test]
    fn attributes_a_call_and_splits_inclusive_counts() {
        let mut context = SessionContext::default();
        assert!(parse_line(r#"{"type":"session_meta","payload":{"id":"session-a","cwd":"/project","model":"base"}}"#, &mut context).is_none());
        assert!(parse_line(
            r#"{"type":"turn_context","payload":{"model":"turn-model","cwd":"/other"}}"#,
            &mut context
        )
        .is_none());
        let event = parse_line(r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":999999},"last_token_usage":{"input_tokens":100,"cached_input_tokens":20,"cache_write_input_tokens":10,"output_tokens":30,"reasoning_output_tokens":7}}}}"#, &mut context).unwrap();
        assert_eq!(
            event,
            CodexUsage {
                timestamp_ms: 1_704_067_200_000,
                session_id: Some("session-a".into()),
                cwd: Some("/project".into()),
                model: Some("turn-model".into()),
                input_tokens: 80.0,
                output_tokens: 30.0,
                cache_read_tokens: 20.0,
                cache_creation_tokens: 10.0,
                reasoning_tokens: 7.0
            }
        );
    }

    #[test]
    fn retains_legacy_cache_only_and_reasoning_subtotals() {
        let cache_only = parse_line(
            r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1,"cached_input_tokens":2,"cache_write_input_tokens":1}}}}"#,
            &mut SessionContext::default(),
        )
        .unwrap();
        assert_eq!(
            (
                cache_only.input_tokens,
                cache_only.cache_read_tokens,
                cache_only.cache_creation_tokens
            ),
            (0.0, 2.0, 1.0)
        );

        let reasoning_subtotal = parse_line(
            r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"output_tokens":1,"reasoning_output_tokens":2}}}}"#,
            &mut SessionContext::default(),
        )
        .unwrap();
        assert_eq!(reasoning_subtotal.output_tokens, 1.0);
        assert_eq!(reasoning_subtotal.reasoning_tokens, 2.0);
    }

    #[test]
    fn session_reset_and_partial_context_updates() {
        let mut context = SessionContext::default();
        parse_line(
            r#"{"type":"session_meta","payload":{"session_id":"first","cwd":"/a","model":"m"}}"#,
            &mut context,
        );
        parse_line(
            r#"{"type":"turn_context","payload":{"cwd":"/b"}}"#,
            &mut context,
        );
        assert_eq!(context.model.as_deref(), Some("m"));
        assert_eq!(context.cwd.as_deref(), Some("/a"));
        parse_line(
            r#"{"type":"session_meta","payload":{"id":"second"}}"#,
            &mut context,
        );
        assert_eq!(
            context,
            SessionContext {
                session_id: Some("second".into()),
                cwd: Some("/a".into()),
                model: Some("m".into()),
                meta_model: Some("m".into()),
                turn_model: None,
                previous_usage: None,
            }
        );
    }

    #[test]
    fn accepts_the_legacy_codex_timestamp_dialects() {
        let seconds = serde_json::json!("1790170235");
        let milliseconds = serde_json::json!("1790170235000");
        let rfc3339 = serde_json::json!("2026-09-23T11:32:31.944Z");
        let naive = serde_json::json!("2026-09-23T11:32:31.944");
        assert_eq!(timestamp_ms(Some(&seconds)), Some(1_790_170_235_000));
        assert_eq!(timestamp_ms(Some(&milliseconds)), Some(1_790_170_235_000));
        assert_eq!(timestamp_ms(Some(&rfc3339)), Some(1_790_163_151_944));
        let naive_local =
            NaiveDateTime::parse_from_str(naive.as_str().unwrap(), "%Y-%m-%dT%H:%M:%S%.f").unwrap();
        let expected = Local
            .from_local_datetime(&naive_local)
            .single()
            .map(|timestamp| timestamp.timestamp_millis());
        assert_eq!(timestamp_ms(Some(&naive)), expected);
        assert_eq!(timestamp_ms(Some(&serde_json::json!(1790170235))), None);
    }

    #[test]
    fn uses_codex_filename_session_fallback_when_metadata_is_missing() {
        let uuid = "01A0CE03-33CE-7172-848C-7199F1589E2E";
        let path = Path::new(
            "/tmp/rollout-2026-09-23T11-32-11-01A0CE03-33CE-7172-848C-7199F1589E2E.jsonl",
        );
        assert_eq!(fallback_session(path), uuid.to_ascii_lowercase());
        let path = Path::new("/tmp/rollout-without-session-id.jsonl");
        assert_eq!(fallback_session(path), path.to_string_lossy());

        let dir = TempDir::new();
        let path = dir.0.join("rollout-without-session-id.jsonl");
        fs::write(&path, USAGE).unwrap();
        let (events, _) = read_file(&path, &FileState::default()).unwrap();
        assert_eq!(
            events[0].usage.session_id.as_deref(),
            Some(path.to_str().unwrap())
        );
    }

    #[test]
    fn fractional_accumulators_are_kept_for_repeat_detection() {
        let mut context = SessionContext::default();
        let row = |accumulated: f64| {
            serde_json::json!({
                "timestamp": "2026-09-23T11:32:31.944Z",
                "type": "event_msg",
                "payload": {
                    "type": "token_count",
                    "info": {
                        "total_token_usage": {"total_tokens": accumulated},
                        "last_token_usage": {
                            "input_tokens": 1.25,
                            "cached_input_tokens": 0.25,
                            "output_tokens": 1.5,
                            "total_tokens": 2.75
                        }
                    }
                }
            })
            .to_string()
        };
        let first = row(100.5);
        assert!(parse_line(&first, &mut context).is_some());
        assert!(parse_line(&first, &mut context).is_none());
        assert!(parse_line(&row(100.75), &mut context).is_some());
    }

    #[test]
    fn drops_zero_token_echoes_without_changing_repeat_state() {
        let mut context = SessionContext::default();
        let zero = r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":100},"last_token_usage":{"input_tokens":0,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":0,"reasoning_output_tokens":7,"total_tokens":0}}}}"#;
        assert!(parse_line(zero, &mut context).is_none());
        assert!(context.previous_usage.is_none());
        let billed = r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":100},"last_token_usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":0,"total_tokens":10}}}}"#;
        assert!(parse_line(billed, &mut context).is_some());
        assert!(parse_line(billed, &mut context).is_none());
    }

    #[test]
    fn deserializes_a_pre_split_context_cursor() {
        let mut context: SessionContext = serde_json::from_value(serde_json::json!({
            "session_id": "s",
            "cwd": "/project",
            "model": "legacy-model",
            "previous_usage": null
        }))
        .unwrap();
        parse_line(
            r#"{"type":"session_meta","payload":{"id":"next-session"}}"#,
            &mut context,
        );
        assert_eq!(context.model.as_deref(), Some("legacy-model"));
        assert_eq!(context.cwd.as_deref(), Some("/project"));
    }

    #[test]
    fn repeated_snapshots_are_suppressed_across_serialized_contexts() {
        let mut context = SessionContext::default();
        let first = r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":100},"last_token_usage":{"input_tokens":10}}}}"#;
        let different = first.replace("\"input_tokens\":10", "\"input_tokens\":11");
        assert!(parse_line(first, &mut context).is_some());
        let mut context: SessionContext =
            serde_json::from_str(&serde_json::to_string(&context).unwrap()).unwrap();
        assert!(parse_line(first, &mut context).is_none());
        assert!(parse_line(&different, &mut context).is_some());
        parse_line(
            r#"{"type":"session_meta","payload":{"id":"new"}}"#,
            &mut context,
        );
        assert!(parse_line(first, &mut context).is_some());
    }

    #[test]
    fn rejects_malformed_token_count_records() {
        let mut context = SessionContext::default();
        for line in [
            "{",
            r#"{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1}}}}"#,
            r#"{"timestamp":"bad","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1}}}}"#,
            r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":10}}}}"#,
        ] {
            assert!(parse_line(line, &mut context).is_none(), "{line}");
        }
    }

    #[test]
    fn clamps_negative_counts_and_drops_zero_records() {
        assert!(parse_line(
            r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":-1,"output_tokens":0}}}}"#,
            &mut SessionContext::default(),
        )
        .is_none());

        assert!(parse_line(
            r#"{"timestamp":"2024-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{}}}}"#,
            &mut SessionContext::default(),
        )
        .is_none());
    }

    #[cfg(unix)]
    #[test]
    fn resumes_appended_log_across_unix_device_id_changes() {
        let dir = TempDir::new();
        let path = dir.0.join("one.jsonl");
        fs::write(&path, format!("{META}{USAGE}")).unwrap();
        let (first, mut stale) = read_file(&path, &FileState::default()).unwrap();
        assert_eq!(first.len(), 1);

        // Simulate macOS APFS st_dev renumbering after a reboot while keeping inode and anchor intact
        let saved_identity = stale.identity.as_mut().unwrap();
        saved_identity.device = saved_identity.device.wrapping_add(3);

        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(USAGE.as_bytes())
            .unwrap();

        let (appended, next) = read_file(&path, &stale).unwrap();
        assert!(same_generation(&stale, &next));
        assert_eq!(appended.len(), 1);
        assert_eq!(appended[0].line_offset, (META.len() + USAGE.len()) as u64);
        assert_eq!(appended[0].usage.model.as_deref(), Some("m"));
        assert_eq!(appended[0].usage.session_id.as_deref(), Some("s"));
        assert_eq!(next.generation, stale.generation);
    }

    #[test]
    fn handles_missing_optional_counts_and_context() {
        let event = parse_line(r#"{"timestamp":"2024-01-01T08:00:00+08:00","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"output_tokens":5}}}}"#, &mut SessionContext::default()).unwrap();
        assert_eq!(event.timestamp_ms, 1_704_067_200_000);
        assert_eq!(
            (
                event.input_tokens,
                event.output_tokens,
                event.reasoning_tokens
            ),
            (0.0, 5.0, 0.0)
        );
        assert_eq!(event.session_id, None);
    }
}
