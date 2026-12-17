//! 本机 Agent 用量采集引擎（跨平台）。
//!
//! ## 行为
//!
//! 设置 `agentUsageEnabled`（默认开）后，循环扫描本机已安装 AI 编码工具的
//! 本地日志（Claude Code / Codex / OpenCode 等 30 种），把逐请求 token 事件
//! 上报给网关 `POST /api/agent-usage/ingest`（CLI token 鉴权）。采集是
//! **只读**的：只读日志文件，绝不写工具目录（ADR-0012 只读红线）。
//!
//! Source discovery and readers are maintained in this module and its local reader modules.
//!
//! ## 增量与幂等
//!
//! 每文件游标（字节偏移 + size + mtime）持久化在
//! `<dataDir>/agent-usage-cursors.json`；文件 `unchanged_since` 则跳过读取。
//! 上报失败不推进该文件游标，下轮重读——网关按 `dedupeKey` 幂等去重
//! （`agentUsageRepo.ingestAgentUsageEvents`），重复上报无害。
//!
//! ## 鉴权
//!
//! 与托盘一致复刻 `machineId.js::getConsistentMachineId`，token 派生函数
//! 复用 `tray_usage::cli_token`。

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use self::source_registry::{FileKind, SourceFile, TOOL_IDS};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::tray_usage;

mod agnes_log_reader;
mod antigravity_reader;
mod atomcode_reader;
mod catpaw_reader;
mod claude_reader;
mod cline_reader;
mod codebuddy_reader;
mod codely_reader;
mod codex_reader;
mod dsh_reader;
mod funide_reader;
mod generic_reader;
mod joycode_reader;
mod kimi_reader;
mod minimax_reader;
mod opencode_discovery;
mod opencode_reader;
mod pi_reader;
mod product_sqlite_reader;
mod qoder_reader;
mod source_registry;
mod trae_reader;
mod zcode_reader;

#[cfg(test)]
pub(crate) mod test_support {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_TEMP_DIR: AtomicU64 = AtomicU64::new(0);

    pub struct TempDir(PathBuf);

    impl TempDir {
        pub fn path(&self) -> &Path {
            &self.0
        }
    }

    impl AsRef<Path> for TempDir {
        fn as_ref(&self) -> &Path {
            self.path()
        }
    }

    impl std::ops::Deref for TempDir {
        type Target = Path;

        fn deref(&self) -> &Self::Target {
            self.path()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    pub fn temp_dir(label: &str) -> TempDir {
        let path = std::env::temp_dir().join(format!(
            "orlaya-{label}-{}-{}",
            std::process::id(),
            NEXT_TEMP_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create isolated test directory");
        TempDir(path)
    }
}

/// 常态轮询间隔：Agent 日志是追加写，30s 足够新事件可见。
const SCAN_POLL: Duration = Duration::from_secs(30);
/// 单次 HTTP 上报超时（本地回环）。
const REPORT_TIMEOUT: Duration = Duration::from_secs(10);
/// 单批上报事件数上限：约束单请求体积与网关单事务时长。
const REPORT_BATCH: usize = 5000;
/// 游标持久化文件名（相对数据目录）。
const CURSORS_FILE: &str = "agent-usage-cursors.json";
static SCAN_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// 单文件采集游标：字节偏移之外还要 size/mtime，才能用
/// `SourceFile::unchanged_since` 做零读取增量判断。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct FileCursor {
    offset: u64,
    size: u64,
    mtime_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    codex_state: Option<codex_reader::FileState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    opencode_state: Option<opencode_reader::SqliteCursor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    catpaw_state: Option<catpaw_reader::Cursor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    product_sqlite_state: Option<product_sqlite_reader::Cursor>,
}

/// 全部已见文件的游标表，键为 `SourceFile::key()`（manifest 标识）。
type CursorMap = BTreeMap<String, FileCursor>;

/// 拉取循环入口，由 `shell::init` 调用。跨平台采集（不限于 macOS——
/// macOS-only 的只是托盘 title 显示，不是数据采集）。
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let sleep = tick(&app).await;
            tokio::time::sleep(sleep).await;
        }
    });
}

/// 设置变化后的即时钩子：立刻扫一轮，不等下一轮（连续改键触发多次，
/// 扫描幂等，不做防抖）。由 `shell_set_settings` 在写 `agentUsageEnabled` 后调用。
pub fn reload(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tick(&app).await;
    });
}

/// 一轮：读设置 → 阻塞扫描+上报（spawn_blocking）→ 返回下次睡眠时长。
async fn tick(app: &AppHandle) -> Duration {
    let Ok(data_dir) = crate::gateway::resolve_data_dir(app) else {
        return SCAN_POLL;
    };
    let settings = crate::settings::read(&data_dir);
    if !settings.agent_usage_enabled {
        return SCAN_POLL;
    }
    // 网关未起（壳刚启动、sidecar 还没就绪）时拿不到端口，安静等下一轮。
    let Some(gw) = app.try_state::<crate::gateway::Gateway>() else {
        return SCAN_POLL;
    };
    let port = gw.port;
    let Some(token) = tray_usage::cli_token(&data_dir) else {
        // CLI token 派生失败（网关从未启动过）：下轮再试。
        return SCAN_POLL;
    };

    // Keep cursor reads, ingestion, and cursor writes in one serialized pass
    let Ok(_scan_guard) = SCAN_LOCK.try_lock() else {
        return SCAN_POLL;
    };

    let cursors = load_cursors(&data_dir);
    let scan_dir = data_dir.clone();
    let report = tokio::task::spawn_blocking(move || scan_pass(port, &token, cursors)).await;
    match report {
        Ok(report) => {
            if report.accepted > 0 {
                log::info!(
                    "本机 Agent 用量：上报 {} 条事件（去重由网关负责）",
                    report.accepted
                );
            }
            save_cursors(&scan_dir, &report.cursors);
        }
        Err(e) => log::warn!("本机 Agent 用量：扫描任务失败：{e}"),
    }
    SCAN_POLL
}

/// 一轮扫描的结果：本次成功上报的事件数 + 回写用的游标表。
struct ScanReport {
    accepted: u64,
    cursors: CursorMap,
}

/// Scan registered local data roots and persist cursors only after gateway confirmation.
fn scan_pass(port: u16, token: &str, mut cursors: CursorMap) -> ScanReport {
    let mut accepted: u64 = 0;
    'tools: for &tool in TOOL_IDS {
        let open_code_family = matches!(tool, "opencode" | "crow5" | "mimocode" | "opendesign");
        for file in discover_usage_files(tool) {
            let key = file.key();
            let is_open_code_database = open_code_family && file.kind == FileKind::Sqlite;
            let usage_key = if is_open_code_database {
                format!("local-agent::{tool}::{key}")
            } else if tool == "catpaw" {
                catpaw_reader::cursor_path_key(&file.path)
            } else if matches!(tool, "agnes" | "hermes" | "zcode") && file.kind == FileKind::Sqlite
            {
                format!("local-agent::{tool}::{key}")
            } else {
                key.clone()
            };
            if tool == "agnes" && file.kind == FileKind::Jsonl {
                if cursors
                    .get(&key)
                    .is_some_and(|cursor| file.skippable_as_unchanged(cursor.size, cursor.mtime_ms))
                {
                    continue;
                }
                let start = cursors.get(&key).map_or(0, |cursor| cursor.offset);
                let (events, offset) = match agnes_log_reader::read(&file.path, start) {
                    Ok(events) => events,
                    Err(error) => {
                        log::warn!(
                            "本机 Agent 用量：读取 {} 失败：{error}",
                            file.path.display()
                        );
                        continue;
                    }
                };
                if !report_batches(port, token, &events) {
                    log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                    continue 'tools;
                }
                cursors.insert(
                    key,
                    FileCursor {
                        offset,
                        size: file.size,
                        mtime_ms: file.mtime_ms,
                        codex_state: None,
                        opencode_state: None,
                        catpaw_state: None,
                        product_sqlite_state: None,
                    },
                );
                accepted += billable_event_count(&events) as u64;
                continue;
            }
            if matches!(tool, "qoder" | "qoder_cn") && file.kind == FileKind::Sqlite {
                let previous = cursors.get(&key);
                if previous
                    .is_some_and(|cursor| file.skippable_as_unchanged(cursor.size, cursor.mtime_ms))
                {
                    let pending = previous
                        .and_then(|cursor| {
                            qoder_reader::has_rows_after(&file.path, cursor.offset).ok()
                        })
                        .unwrap_or(true);
                    if !pending {
                        continue;
                    }
                }
                let mut rowid = previous.map_or(0, |cursor| cursor.offset);
                let mut pages_read = 0usize;
                let mut fallback_sequence = 0usize;
                loop {
                    match qoder_reader::read_page(tool, &file.path, rowid, file.mtime_ms) {
                        Ok(Some(page)) => {
                            if !report_batches_from_offset(
                                port,
                                token,
                                &page.events,
                                fallback_sequence,
                            ) {
                                log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                                continue 'tools;
                            }
                            let page_count = billable_event_count(&page.events);
                            accepted += page_count as u64;
                            fallback_sequence = fallback_sequence.saturating_add(page_count);
                            rowid = page.rowid;
                            pages_read += 1;
                            if !page.has_more || pages_read >= qoder_reader::MAX_BATCHES_PER_PASS {
                                cursors.insert(
                                    key.clone(),
                                    FileCursor {
                                        offset: rowid,
                                        size: file.size,
                                        mtime_ms: file.mtime_ms,
                                        codex_state: None,
                                        opencode_state: None,
                                        catpaw_state: None,
                                        product_sqlite_state: None,
                                    },
                                );
                                break;
                            }
                        }
                        Ok(None) => break,
                        Err(error) => {
                            log::warn!(
                                "本机 Agent 用量：读取 {} 失败：{error}",
                                file.path.display()
                            );
                            break;
                        }
                    }
                }
                continue;
            }
            if tool == "zcode" && file.kind == FileKind::Jsonl {
                let previous = cursors.get(&key);
                if previous
                    .is_some_and(|cursor| file.skippable_as_unchanged(cursor.size, cursor.mtime_ms))
                {
                    continue;
                }
                let start = previous.map_or(0, |cursor| cursor.offset);
                let scan = match zcode_reader::read_file(&file.path, start, file.size) {
                    Ok(scan) => scan,
                    Err(error) => {
                        log::warn!(
                            "本机 Agent 用量：读取 {} 失败：{error}",
                            file.path.display()
                        );
                        continue;
                    }
                };
                if !report_batches(port, token, &scan.events) {
                    log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                    continue 'tools;
                }
                accepted += billable_event_count(&scan.events) as u64;
                cursors.insert(
                    key,
                    FileCursor {
                        offset: scan.offset,
                        size: file.size,
                        mtime_ms: file.mtime_ms,
                        codex_state: None,
                        opencode_state: None,
                        catpaw_state: None,
                        product_sqlite_state: None,
                    },
                );
                continue;
            }
            if tool == "catpaw" && file.kind == FileKind::Sqlite {
                let previous = cursors.get(&usage_key);
                if previous
                    .is_some_and(|cursor| file.skippable_as_unchanged(cursor.size, cursor.mtime_ms))
                {
                    continue;
                }
                let mut catpaw_state = previous.and_then(|cursor| cursor.catpaw_state.clone());
                let mut fallback_sequence = 0usize;
                loop {
                    match catpaw_reader::read(&file, catpaw_state.as_ref()) {
                        Ok(Some(page)) => {
                            if !report_batches_from_offset(
                                port,
                                token,
                                &page.events,
                                fallback_sequence,
                            ) {
                                log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                                continue 'tools;
                            }
                            let page_count = billable_event_count(&page.events);
                            accepted += page_count as u64;
                            fallback_sequence = fallback_sequence.saturating_add(page_count);
                            catpaw_state = Some(page.cursor);
                            if !page.has_more {
                                let offset = match catpaw_state.as_ref().expect("page cursor") {
                                    catpaw_reader::Cursor::Legacy { rowid } => {
                                        u64::try_from(*rowid).unwrap_or(0)
                                    }
                                    catpaw_reader::Cursor::Renamed { updated_at_ms, .. } => {
                                        u64::try_from(*updated_at_ms).unwrap_or(0)
                                    }
                                };
                                cursors.insert(
                                    usage_key.clone(),
                                    FileCursor {
                                        offset,
                                        size: file.size,
                                        mtime_ms: file.mtime_ms,
                                        codex_state: None,
                                        opencode_state: None,
                                        catpaw_state,
                                        product_sqlite_state: None,
                                    },
                                );
                                break;
                            }
                        }
                        Ok(None) => break,
                        Err(error) => {
                            log::warn!(
                                "本机 Agent 用量：读取 {} 失败：{error}",
                                file.path.display()
                            );
                            break;
                        }
                    }
                }
                continue;
            }
            if matches!(tool, "antigravity" | "antigravity_ide") && file.kind == FileKind::Sqlite {
                let previous = cursors.get(&key);
                let after_rowid = previous
                    .filter(|cursor| cursor.size == file.size && cursor.mtime_ms == file.mtime_ms)
                    .map(|cursor| cursor.offset)
                    .unwrap_or(0);
                match antigravity_reader::read(tool, &file, after_rowid) {
                    Ok(Some(scan)) => {
                        if !report_batches(port, token, &scan.events) {
                            log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                            continue 'tools;
                        }
                        cursors.insert(
                            key,
                            FileCursor {
                                offset: scan.rowid,
                                size: file.size,
                                mtime_ms: file.mtime_ms,
                                codex_state: None,
                                opencode_state: None,
                                catpaw_state: None,
                                product_sqlite_state: None,
                            },
                        );
                        accepted += billable_event_count(&scan.events) as u64;
                        continue;
                    }
                    Ok(None) => {
                        cursors.insert(
                            key,
                            FileCursor {
                                offset: file.size,
                                size: file.size,
                                mtime_ms: file.mtime_ms,
                                codex_state: None,
                                opencode_state: None,
                                catpaw_state: None,
                                product_sqlite_state: None,
                            },
                        );
                        continue;
                    }
                    Err(error) => {
                        log::warn!(
                            "本机 Agent 用量：读取 {} 失败：{error}",
                            file.path.display()
                        );
                        continue;
                    }
                }
            }
            if matches!(tool, "trae" | "trae_cn") && file.kind == FileKind::Sqlite {
                let previous = cursors.get(&key);
                if previous.is_some_and(|cursor| {
                    cursor.size == file.size && cursor.mtime_ms == file.mtime_ms
                }) {
                    continue;
                }
                match trae_reader::read(tool, &file) {
                    Ok(Some(scan)) => {
                        if !report_batches(port, token, &scan.events) {
                            log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                            continue 'tools;
                        }
                        cursors.insert(
                            key,
                            FileCursor {
                                offset: file.size,
                                size: file.size,
                                mtime_ms: file.mtime_ms,
                                codex_state: None,
                                opencode_state: None,
                                catpaw_state: None,
                                product_sqlite_state: None,
                            },
                        );
                        accepted += billable_event_count(&scan.events) as u64;
                        continue;
                    }
                    // An unsupported Trae schema cannot identify billable turns.
                    Ok(None) => continue,
                    Err(error) => {
                        log::warn!(
                            "本机 Agent 用量：读取 {} 失败：{error}",
                            file.path.display()
                        );
                        continue;
                    }
                }
            }
            if matches!(tool, "agnes" | "hermes" | "zcode") && file.kind == FileKind::Sqlite {
                if let Some(count) =
                    scan_product_sqlite_file(tool, &file, &key, &usage_key, &mut cursors, |batch| {
                        report_events(port, token, batch)
                    })
                {
                    accepted += count;
                    continue;
                }
                log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                continue 'tools;
            }
            if tool == "codex" {
                let previous = cursors.get(&key);
                match scan_codex_file(&file.path, file.size, file.mtime_ms, previous, |batch| {
                    report_events(port, token, batch)
                }) {
                    CodexScan::Handled(cursor, count) => {
                        cursors.insert(key, cursor);
                        accepted += count;
                        continue;
                    }
                    CodexScan::Retry => continue,
                }
            }
            if tool == "claude" && file.kind == FileKind::Jsonl {
                match scan_claude_file(
                    &file.path,
                    file.size,
                    file.mtime_ms,
                    cursors.get(&key),
                    |batch| report_events(port, token, batch),
                ) {
                    ClaudeScan::Handled(cursor, count) => {
                        cursors.insert(key, cursor);
                        accepted += count;
                        continue;
                    }
                    ClaudeScan::Retry => continue,
                }
            }
            if is_open_code_database {
                // Older cursor files used the raw file key for OpenCode. Read it once
                // for migration, then keep each dialect's cursor under its own key.
                let previous = cursors
                    .get(&usage_key)
                    .or_else(|| (tool == "opencode").then(|| cursors.get(&key)).flatten());
                match scan_opencode_file(
                    tool,
                    &file.path,
                    file.size,
                    file.mtime_ms,
                    previous,
                    |batch| report_events(port, token, batch),
                ) {
                    OpenCodeScan::Handled(cursor, count) => {
                        cursors.insert(usage_key, cursor);
                        if tool == "opencode" {
                            cursors.remove(&key);
                        }
                        accepted += count;
                        continue;
                    }
                    OpenCodeScan::Retry => continue,
                }
            }
            if tool == "atomcode" && file.kind == FileKind::Jsonl {
                let previous = cursors.get(&key);
                if previous
                    .is_some_and(|cursor| file.skippable_as_unchanged(cursor.size, cursor.mtime_ms))
                {
                    continue;
                }
                match scan_atomcode_file(&file.path, file.size, file.mtime_ms, previous, |batch| {
                    report_events(port, token, batch)
                }) {
                    AtomCodeScan::Handled(cursor, count) => {
                        cursors.insert(key, cursor);
                        accepted += count;
                        continue;
                    }
                    AtomCodeScan::Retry => continue,
                }
            }
            if matches!(
                tool,
                "kimicode"
                    | "minimaxcode"
                    | "codebuddy"
                    | "joycode"
                    | "dsh"
                    | "funide"
                    | "pi"
                    | "cola"
                    | "omp"
                    | "cline"
                    | "codely"
            ) && file.kind == FileKind::Tree
            {
                if cursors
                    .get(&key)
                    .is_some_and(|cursor| file.skippable_as_unchanged(cursor.size, cursor.mtime_ms))
                {
                    continue;
                }
                match scan_tree_file(tool, &file.path, file.size, file.mtime_ms, |batch| {
                    report_events(port, token, batch)
                }) {
                    TreeScan::Handled(cursor, count) => {
                        cursors.insert(key, cursor);
                        accepted += count;
                        continue;
                    }
                    TreeScan::Retry => continue,
                    TreeScan::Legacy => {}
                }
            }
            if let Some(c) = cursors.get(&key) {
                // SQLite 源不靠 stat 判断：主文件 mtime 会冻结、`-wal` 会被
                // checkpoint 清空，只有库内的 rowid 高水位才说得准有没有新行
                if file.skippable_as_unchanged(c.size, c.mtime_ms) {
                    continue;
                }
            }
            let result =
                if matches!(tool, "workbuddy" | "workbuddy_cn") && file.kind == FileKind::Jsonl {
                    let offset = cursors.get(&key).map_or(0, |cursor| cursor.offset);
                    generic_reader::read_lines_from(tool, &file, offset)
                } else {
                    generic_reader::read(tool, &file).map(|events| (events, file.size))
                };
            let (events, offset) = match result {
                Ok(events) => events,
                // 单文件读失败只跳过该文件（下轮游标未推进会重读），不中断整轮。
                Err(error) => {
                    log::warn!(
                        "本机 Agent 用量：读取 {} 失败：{error}",
                        file.path.display()
                    );
                    continue;
                }
            };
            let report_cursor = FileCursor {
                offset,
                size: file.size,
                mtime_ms: file.mtime_ms,
                codex_state: None,
                opencode_state: None,
                catpaw_state: None,
                product_sqlite_state: None,
            };
            // 分批上报：大文件首扫可能产出几十万事件，整包 POST 会把内存峰值
            // 与单次超时都推向不可控；分批后任一批失败同样整文件游标不推进，
            // 下轮重读，已入库批次由网关按 dedupeKey 幂等去重。
            if !report_batches(port, token, &events) {
                log::warn!("本机 Agent 用量：上报失败，游标不推进，下轮重试");
                continue 'tools;
            }
            cursors.insert(key, report_cursor);
            accepted += billable_event_count(&events) as u64;
        }
    }
    ScanReport { accepted, cursors }
}

fn report_batches(port: u16, token: &str, events: &[Value]) -> bool {
    report_batches_from_offset(port, token, events, 0)
}

fn report_batches_from_offset(
    port: u16,
    token: &str,
    events: &[Value],
    sequence_offset: usize,
) -> bool {
    let mut fallback_offset = sequence_offset;
    for batch in events.chunks(REPORT_BATCH) {
        let batch = prepare_gateway_batch(batch, fallback_offset);
        fallback_offset = fallback_offset.saturating_add(batch.len());
        if batch.is_empty() {
            continue;
        }
        if report_events(port, token, &batch).is_err() {
            return false;
        }
    }
    true
}

fn has_billable_tokens(event: &Value) -> bool {
    [
        "inputTokens",
        "outputTokens",
        "cacheCreationTokens",
        "cacheReadTokens",
    ]
    .iter()
    .map(|field| event.get(field).and_then(Value::as_f64).unwrap_or_default())
    .sum::<f64>()
        > 0.0
}

fn billable_event_count(events: &[Value]) -> usize {
    events
        .iter()
        .filter(|event| has_billable_tokens(event))
        .count()
}

/// Apply the old shell's token-meter gate, integer conversion, and fallback identity
fn prepare_gateway_batch(events: &[Value], sequence_offset: usize) -> Vec<Value> {
    events
        .iter()
        .filter(|event| has_billable_tokens(event))
        .enumerate()
        .map(|(index, source_event)| {
            let mut event = source_event.clone();
            for field in [
                "inputTokens",
                "outputTokens",
                "cacheCreationTokens",
                "cacheReadTokens",
                "thinkingTokens",
            ] {
                let value = event
                    .get(field)
                    .and_then(Value::as_f64)
                    .unwrap_or_default()
                    .round() as u64;
                event[field] = json!(value);
            }
            if event
                .get("dedupeKey")
                .and_then(Value::as_str)
                .is_some_and(|key| !key.is_empty())
            {
                return event;
            }

            let timestamp_ms = event
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(|timestamp| chrono::DateTime::parse_from_rfc3339(timestamp).ok())
                .map(|timestamp| timestamp.timestamp_millis())
                .unwrap_or_default();
            let token_count = |field: &str| event.get(field).and_then(Value::as_u64).unwrap_or(0);
            let tool = event
                .get("tool")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let session = event
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let key = format!(
                "{tool}#{session}#{timestamp_ms}#{}+{}+{}+{}#{}",
                token_count("inputTokens"),
                token_count("outputTokens"),
                token_count("cacheReadTokens"),
                token_count("cacheCreationTokens"),
                sequence_offset + index
            );
            event["dedupeKey"] = Value::String(key);
            event
        })
        .collect()
}

fn discover_usage_files(tool: &str) -> Vec<SourceFile> {
    match tool {
        "codex" => discover_codex_files(),
        "claude" => discover_claude_files(),
        "opencode" | "crow5" | "mimocode" | "opendesign" => opencode_discovery::discover(tool),
        "qoder" | "qoder_cn" => qoder_reader::discover(tool),
        "zcode" => zcode_reader::discover(),
        _ => source_registry::discover(tool),
    }
}

pub(crate) fn has_local_usage_source(tool: &str) -> bool {
    !discover_usage_files(tool).is_empty()
}

fn discover_codex_files() -> Vec<SourceFile> {
    let Some(root) = codex_reader::sessions_root() else {
        return Vec::new();
    };
    discover_codex_at(&root)
}

fn discover_codex_at(root: &Path) -> Vec<SourceFile> {
    let paths = match codex_reader::discover(root) {
        Ok(paths) => paths,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(error) => {
            log::warn!("Cannot discover Codex usage logs: {error}");
            return Vec::new();
        }
    };
    jsonl_sources(paths)
}

fn discover_claude_files() -> Vec<SourceFile> {
    let Some(root) = claude_reader::projects_root() else {
        return Vec::new();
    };
    match claude_reader::discover(&root) {
        Ok(paths) => jsonl_sources(paths),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => {
            log::warn!("Cannot discover Claude Code usage logs: {error}");
            Vec::new()
        }
    }
}

fn jsonl_sources(paths: Vec<std::path::PathBuf>) -> Vec<SourceFile> {
    paths
        .into_iter()
        .filter_map(|path| {
            let metadata = std::fs::metadata(&path).ok()?;
            let mtime_ms = metadata
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_millis()
                .try_into()
                .ok()?;
            Some(SourceFile {
                path,
                kind: FileKind::Jsonl,
                size: metadata.len(),
                mtime_ms,
            })
        })
        .collect()
}

enum CodexScan {
    Handled(FileCursor, u64),
    Retry,
}

fn scan_codex_file<F>(
    path: &Path,
    size: u64,
    mtime_ms: i64,
    previous: Option<&FileCursor>,
    mut send: F,
) -> CodexScan
where
    F: FnMut(&[Value]) -> Result<(), String>,
{
    let prior = match previous {
        Some(cursor) if cursor.codex_state.is_some() => cursor.codex_state.clone().unwrap(),
        Some(cursor) => {
            match codex_reader::migrate_cursor(path, cursor.offset, cursor.size, cursor.mtime_ms) {
                Ok(state) => state,
                Err(error) => {
                    log::warn!("Cannot migrate Codex usage cursor: {error}");
                    return CodexScan::Retry;
                }
            }
        }
        None => codex_reader::FileState::default(),
    };
    let (events, next) = match codex_reader::prepare_file(path, &prior) {
        Ok(result) => result,
        Err(error) => {
            log::warn!("Cannot read Codex usage log: {error}");
            return CodexScan::Retry;
        }
    };
    if !codex_reader::same_generation(&prior, &next) {
        log::warn!(
            "Codex usage log changed generation; preserving its cursor to avoid duplicate reports"
        );
        return CodexScan::Retry;
    }
    let mut fallback_offset = 0usize;
    for batch in events.chunks(REPORT_BATCH) {
        let batch = prepare_gateway_batch(batch, fallback_offset);
        fallback_offset = fallback_offset.saturating_add(batch.len());
        if batch.is_empty() {
            continue;
        }
        if send(&batch).is_err() {
            return CodexScan::Retry;
        }
    }
    let count = billable_event_count(&events) as u64;
    CodexScan::Handled(
        FileCursor {
            offset: next.offset,
            size,
            mtime_ms,
            codex_state: Some(next),
            opencode_state: None,
            catpaw_state: None,
            product_sqlite_state: None,
        },
        count,
    )
}

/// Incrementally scan a product SQLite database (Agnes, Hermes, or ZCode),
/// migrating legacy cursor keys and removing the old key once persisted
fn scan_product_sqlite_file<F>(
    tool: &str,
    file: &SourceFile,
    legacy_key: &str,
    usage_key: &str,
    cursors: &mut CursorMap,
    mut send: F,
) -> Option<u64>
where
    F: FnMut(&[Value]) -> Result<(), String>,
{
    let previous = cursors.get(usage_key);
    if previous.is_some_and(|cursor| file.skippable_as_unchanged(cursor.size, cursor.mtime_ms)) {
        return Some(0);
    }
    let mut product_state = previous.and_then(|cursor| cursor.product_sqlite_state.clone());
    if previous.is_none() {
        if let Some(cursor) = cursors.get(legacy_key) {
            let offset = i64::try_from(cursor.offset).unwrap_or(i64::MAX);
            product_state = match tool {
                "agnes" => Some(product_sqlite_reader::Cursor::Agnes { id: offset }),
                "zcode" => Some(product_sqlite_reader::Cursor::Zcode { rowid: offset }),
                _ => None,
            };
        }
    }
    let mut accepted: u64 = 0;
    let mut fallback_sequence = 0usize;
    loop {
        match product_sqlite_reader::read(tool, file, product_state.as_ref()) {
            Ok(Some(page)) => {
                for chunk in page.events.chunks(REPORT_BATCH) {
                    let batch = prepare_gateway_batch(chunk, fallback_sequence);
                    fallback_sequence = fallback_sequence.saturating_add(batch.len());
                    if !batch.is_empty() && send(&batch).is_err() {
                        return None;
                    }
                }
                accepted += billable_event_count(&page.events) as u64;
                product_state = Some(page.cursor);
                if !page.has_more {
                    let offset = match product_state.as_ref().expect("page cursor") {
                        product_sqlite_reader::Cursor::Agnes { id } => {
                            u64::try_from(*id).unwrap_or(0)
                        }
                        product_sqlite_reader::Cursor::Hermes => 0,
                        product_sqlite_reader::Cursor::Zcode { rowid } => {
                            u64::try_from(*rowid).unwrap_or(0)
                        }
                    };
                    cursors.insert(
                        usage_key.to_string(),
                        FileCursor {
                            offset,
                            size: file.size,
                            mtime_ms: file.mtime_ms,
                            codex_state: None,
                            opencode_state: None,
                            catpaw_state: None,
                            product_sqlite_state: product_state,
                        },
                    );
                    cursors.remove(legacy_key);
                    break;
                }
            }
            Ok(None) => break,
            Err(error) => {
                log::warn!(
                    "本机 Agent 用量：读取 {} 失败：{error}",
                    file.path.display()
                );
                break;
            }
        }
    }
    Some(accepted)
}

enum OpenCodeScan {
    Handled(FileCursor, u64),
    Retry,
}

enum TreeScan {
    Handled(FileCursor, u64),
    Legacy,
    Retry,
}

enum AtomCodeScan {
    Handled(FileCursor, u64),
    Retry,
}

fn scan_atomcode_file<F>(
    path: &Path,
    size: u64,
    mtime_ms: i64,
    previous: Option<&FileCursor>,
    mut send: F,
) -> AtomCodeScan
where
    F: FnMut(&[Value]) -> Result<(), String>,
{
    let offset = previous.map_or(0, |cursor| cursor.offset);
    let (events, next_offset) = match atomcode_reader::read_from(path, offset, mtime_ms) {
        Ok(result) => result,
        Err(error) => {
            log::warn!("Cannot read AtomCode usage log: {error}");
            return AtomCodeScan::Retry;
        }
    };
    let mut fallback_offset = usize::try_from(offset).unwrap_or(usize::MAX);
    for events in events.chunks(REPORT_BATCH) {
        let batch = prepare_gateway_batch(events, fallback_offset);
        fallback_offset = fallback_offset.saturating_add(batch.len());
        if batch.is_empty() {
            continue;
        }
        if send(&batch).is_err() {
            return AtomCodeScan::Retry;
        }
    }
    AtomCodeScan::Handled(
        FileCursor {
            offset: next_offset,
            size,
            mtime_ms,
            codex_state: None,
            opencode_state: None,
            catpaw_state: None,
            product_sqlite_state: None,
        },
        billable_event_count(&events) as u64,
    )
}

fn scan_tree_file<F>(tool: &str, path: &Path, size: u64, mtime_ms: i64, mut send: F) -> TreeScan
where
    F: FnMut(&[Value]) -> Result<(), String>,
{
    let events = match match tool {
        "codebuddy" => codebuddy_reader::read_file(path, size, mtime_ms),
        "joycode" => joycode_reader::read_file(path, size, mtime_ms),
        "kimicode" => kimi_reader::read_file(path, mtime_ms).map_err(|error| error.to_string()),
        "minimaxcode" => {
            minimax_reader::read_file(path, mtime_ms).map_err(|error| error.to_string())
        }
        "dsh" => dsh_reader::read_file(path, size, mtime_ms),
        "funide" => funide_reader::read_file(path, size, mtime_ms),
        "pi" | "cola" | "omp" => pi_reader::read_file(tool, path, size, mtime_ms),
        "cline" => cline_reader::read_file(path, size),
        "codely" => codely_reader::read_file(path, size, mtime_ms),
        _ => return TreeScan::Legacy,
    } {
        Ok(events) => events,
        Err(_) => return TreeScan::Retry,
    };
    let mut fallback_offset = 0usize;
    for batch in events.chunks(REPORT_BATCH) {
        let batch = prepare_gateway_batch(batch, fallback_offset);
        fallback_offset = fallback_offset.saturating_add(batch.len());
        if batch.is_empty() {
            continue;
        }
        if send(&batch).is_err() {
            return TreeScan::Retry;
        }
    }
    TreeScan::Handled(
        FileCursor {
            offset: 0,
            size,
            mtime_ms,
            codex_state: None,
            opencode_state: None,
            catpaw_state: None,
            product_sqlite_state: None,
        },
        billable_event_count(&events) as u64,
    )
}

enum ClaudeScan {
    Handled(FileCursor, u64),
    Retry,
}

fn scan_claude_file<F>(
    path: &Path,
    size: u64,
    mtime_ms: i64,
    previous: Option<&FileCursor>,
    mut send: F,
) -> ClaudeScan
where
    F: FnMut(&[Value]) -> Result<(), String>,
{
    let offset = previous.map_or(0, |cursor| cursor.offset);
    let (rows, next) = match claude_reader::read_file(path, offset, mtime_ms) {
        Ok(result) => result,
        Err(error) => {
            log::warn!("Cannot read Claude Code usage log: {error}");
            return ClaudeScan::Retry;
        }
    };
    let fallback_session = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    let fallback_project = claude_reader::project_fallback(path);
    let mut events = Vec::new();
    for row in rows {
        if row.input == 0.0
            && row.output == 0.0
            && row.cache_creation == 0.0
            && row.cache_read == 0.0
        {
            continue;
        }
        let Some(timestamp) = row
            .timestamp_ms
            .and_then(chrono::DateTime::<Utc>::from_timestamp_millis)
        else {
            return ClaudeScan::Retry;
        };
        events.push(json!({
            "dedupeKey": row.message_id,
            "tool": "claude",
            "timestamp": timestamp.to_rfc3339_opts(SecondsFormat::Millis, true),
            "model": row.model,
            "inputTokens": row.input,
            "outputTokens": row.output,
            "cacheCreationTokens": row.cache_creation,
            "cacheReadTokens": row.cache_read,
            "thinkingTokens": row.thinking.unwrap_or(0.0),
            "sessionId": row.session_id.as_deref().unwrap_or(fallback_session),
            "projectPath": row.cwd.as_deref().or(fallback_project.as_deref()),
        }));
    }
    let mut fallback_offset = 0usize;
    for batch in events.chunks(REPORT_BATCH) {
        let batch = prepare_gateway_batch(batch, fallback_offset);
        fallback_offset = fallback_offset.saturating_add(batch.len());
        if batch.is_empty() {
            continue;
        }
        if send(&batch).is_err() {
            return ClaudeScan::Retry;
        }
    }
    ClaudeScan::Handled(
        FileCursor {
            offset: next,
            size,
            mtime_ms,
            codex_state: None,
            opencode_state: None,
            catpaw_state: None,
            product_sqlite_state: None,
        },
        billable_event_count(&events) as u64,
    )
}

fn scan_opencode_file<F>(
    tool: &str,
    path: &Path,
    size: u64,
    mtime_ms: i64,
    previous: Option<&FileCursor>,
    mut send: F,
) -> OpenCodeScan
where
    F: FnMut(&[Value]) -> Result<(), String>,
{
    let prior = previous
        .and_then(|cursor| cursor.opencode_state.clone())
        .unwrap_or_default();
    let (rows, next) = match opencode_reader::read_sqlite_incremental(path, &prior, 2000) {
        Ok(result) => result,
        Err(error) => {
            log::warn!("Cannot read OpenCode usage database: {error}");
            return OpenCodeScan::Retry;
        }
    };
    let mut events = Vec::with_capacity(rows.len());
    for row in rows {
        let Some(timestamp) = chrono::DateTime::<Utc>::from_timestamp_millis(row.timestamp_ms)
        else {
            return OpenCodeScan::Retry;
        };
        events.push(json!({
            "dedupeKey": row.message_id,
            "tool": tool,
            "timestamp": timestamp.to_rfc3339_opts(SecondsFormat::Millis, true),
            "model": row.model,
            "inputTokens": row.input_tokens,
            "outputTokens": row.output_tokens,
            "cacheCreationTokens": row.cache_creation_tokens,
            "cacheReadTokens": row.cache_read_tokens,
            "thinkingTokens": row.reasoning_tokens,
            "sessionId": row.session_id,
            "projectPath": row.project,
        }));
    }
    let mut fallback_offset = 0usize;
    for batch in events.chunks(REPORT_BATCH) {
        let batch = prepare_gateway_batch(batch, fallback_offset);
        fallback_offset = fallback_offset.saturating_add(batch.len());
        if batch.is_empty() {
            continue;
        }
        if send(&batch).is_err() {
            return OpenCodeScan::Retry;
        }
    }
    OpenCodeScan::Handled(
        FileCursor {
            offset: 0,
            size,
            mtime_ms,
            codex_state: None,
            opencode_state: Some(next),
            catpaw_state: None,
            product_sqlite_state: None,
        },
        billable_event_count(&events) as u64,
    )
}

/// 批量上报（同步 ureq，在阻塞任务里调用）。返回 Err 表示未确认入库。
fn report_events(port: u16, token: &str, events: &[Value]) -> Result<(), String> {
    let response: Value = ureq::post(&format!("http://127.0.0.1:{port}/api/agent-usage/ingest"))
        .set("X-CLI-Token", token)
        .timeout(REPORT_TIMEOUT)
        .send_json(json!({ "events": events }))
        .map_err(|error| format!("Ingest request failed: {error}"))?
        .into_json()
        .map_err(|_| "Ingest response is not valid JSON".to_string())?;
    if is_batch_confirmed(&response, events.len()) {
        Ok(())
    } else {
        Err("Ingest response did not confirm the complete batch".to_string())
    }
}

fn is_batch_confirmed(response: &Value, expected: usize) -> bool {
    let accepted = response.get("accepted").and_then(Value::as_u64);
    let deduped = response.get("deduped").and_then(Value::as_u64);
    match (accepted, deduped, u64::try_from(expected)) {
        (Some(accepted), Some(deduped), Ok(expected)) => {
            accepted.checked_add(deduped) == Some(expected)
        }
        _ => false,
    }
}

/// Reset unreadable or damaged cursors and rely on gateway dedupe during replay
fn load_cursors(data_dir: &Path) -> CursorMap {
    let Ok(text) = std::fs::read_to_string(data_dir.join(CURSORS_FILE)) else {
        return CursorMap::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

/// 原子写游标文件（临时文件 + rename，避免半写状态）。
fn save_cursors(data_dir: &Path, cursors: &CursorMap) {
    let path = data_dir.join(CURSORS_FILE);
    let tmp = data_dir.join(format!("{CURSORS_FILE}.tmp"));
    let Ok(text) = serde_json::to_string_pretty(cursors) else {
        return;
    };
    if std::fs::write(&tmp, text).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The local reader emits the gateway ingestion schema.
    #[test]
    fn local_reader_maps_usage_to_gateway_schema() {
        let events = generic_reader::events_from_value(
            "claude",
            Path::new("/tmp/proj/sess-1.jsonl"),
            0,
            1_700_000_000_000,
            &json!({
                "timestamp": "2023-11-14T22:13:20Z",
                "sessionId": "sess-1",
                "messageId": "claude:abc",
                "model": "claude-sonnet-4-5",
                "cwd": "/tmp/proj",
                "usage": {
                    "input_tokens": 100,
                    "output_tokens": 51,
                    "cache_read_input_tokens": 900,
                    "cache_creation_input_tokens": 10,
                    "thinking_tokens": 7
                }
            }),
        );
        assert_eq!(events.len(), 1);
        let v = &events[0];
        assert_eq!(v["tool"], "claude");
        assert_eq!(v["timestamp"], "2023-11-14T22:13:20.000Z");
        assert_eq!(v["model"], "claude-sonnet-4-5");
        assert_eq!(v["inputTokens"], 100);
        assert_eq!(v["outputTokens"], 51);
        assert_eq!(v["cacheCreationTokens"], 10);
        assert_eq!(v["cacheReadTokens"], 900);
        assert_eq!(v["thinkingTokens"], 7);
        assert_eq!(v["sessionId"], "sess-1");
        assert_eq!(v["projectPath"], "/tmp/proj");
    }

    #[test]
    fn missing_source_ids_use_the_legacy_dedupe_key_shape_across_batches() {
        let events = prepare_gateway_batch(
            &[
                json!({
                    "tool":"atomcode",
                    "timestamp":"2023-11-14T22:13:20.000Z",
                    "sessionId":"session-1",
                    "inputTokens":100.4,
                    "outputTokens":50.6,
                    "cacheReadTokens":900,
                    "cacheCreationTokens":10,
                    "thinkingTokens":7.6
                }),
                json!({"dedupeKey":"source-id","tool":"atomcode","inputTokens":1.4,"outputTokens":2.6}),
            ],
            REPORT_BATCH,
        );
        assert_eq!(
            events[0]["dedupeKey"],
            "atomcode#session-1#1700000000000#100+51+900+10#5000"
        );
        assert_eq!(events[0]["inputTokens"], 100);
        assert_eq!(events[0]["thinkingTokens"], 8);
        assert_eq!(events[1]["dedupeKey"], "source-id");
        assert_eq!(events[1]["inputTokens"], 1);
        assert_eq!(events[1]["outputTokens"], 3);
    }

    #[test]
    fn gateway_batch_keeps_legacy_billable_rules_and_filtered_sequence() {
        let events = [
            json!({
                "tool":"codely",
                "timestamp":"2023-11-14T22:13:20.000Z",
                "sessionId":"session-1",
                "inputTokens":0,
                "outputTokens":0,
                "cacheReadTokens":0,
                "cacheCreationTokens":0,
                "thinkingTokens":9
            }),
            json!({
                "tool":"atomcode",
                "timestamp":"2023-11-14T22:13:20.000Z",
                "sessionId":"session-1",
                "inputTokens":0.4,
                "outputTokens":0,
                "cacheReadTokens":0,
                "cacheCreationTokens":0,
                "thinkingTokens":0
            }),
            json!({
                "tool":"atomcode",
                "timestamp":"2023-11-14T22:13:21.000Z",
                "sessionId":"session-1",
                "inputTokens":0,
                "outputTokens":0,
                "cacheReadTokens":8,
                "cacheCreationTokens":0,
                "thinkingTokens":0
            }),
        ];
        let batch = prepare_gateway_batch(&events, 7);
        assert_eq!(billable_event_count(&events), 2);
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0]["inputTokens"], 0);
        assert_eq!(
            batch[0]["dedupeKey"].as_str().unwrap().split('#').last(),
            Some("7")
        );
        assert_eq!(batch[1]["cacheReadTokens"], 8);
        assert_eq!(
            batch[1]["dedupeKey"].as_str().unwrap().split('#').last(),
            Some("8")
        );
    }

    #[test]
    fn zero_codely_snapshot_records_are_not_sent_to_the_gateway() {
        let directory = test_support::temp_dir("codely-zero-usage");
        let path = directory.join("chat-session.json");
        let root = json!({
            "conversationRecord": {
                "sessionId": "session-1",
                "messages": [{
                    "id": "thought-only",
                    "timestamp": "2023-11-14T22:13:20.000Z",
                    "tokens": {"input": 0, "cached": 0, "output": 0, "thoughts": 9}
                }]
            }
        });
        std::fs::write(&path, root.to_string()).unwrap();
        let metadata = std::fs::metadata(&path).unwrap();
        let source_events = codely_reader::read_file(&path, metadata.len(), 0).unwrap();
        assert_eq!(source_events.len(), 1);
        assert!(prepare_gateway_batch(&source_events, 0).is_empty());
    }

    #[test]
    fn incomplete_atomcode_turns_are_given_an_ingestable_key() {
        let directory = test_support::temp_dir("atomcode-fallback-key");
        let path = directory.join("session.jsonl");
        let row = r#"{"usage":{"prompt":30,"completion":5,"cached":0}}"#;
        std::fs::write(&path, format!("{row}\n")).unwrap();
        let size = std::fs::metadata(&path).unwrap().len();

        let result = scan_atomcode_file(&path, size, 1_700_000_000_000, None, |batch| {
            assert_eq!(batch.len(), 1);
            assert_eq!(
                batch[0]["dedupeKey"],
                "atomcode#session#1700000000000#30+5+0+0#0"
            );
            Ok(())
        });
        assert!(matches!(result, AtomCodeScan::Handled(_, 1)));
    }

    #[test]
    fn atomcode_jsonl_cursor_waits_for_complete_line_then_reads_appends() {
        let directory = test_support::temp_dir("atomcode-incremental");
        let path = directory.join("session.jsonl");
        let first = r#"{"session_id":"s-1","turn_id":1,"ts":1700000000000,"usage":{"prompt":30,"completion":5,"cached":0}}"#;
        let second = r#"{"session_id":"s-2","turn_id":2,"ts":1700000001000,"usage":{"prompt":40,"completion":6,"cached":0}}"#;
        let split = second.len() / 2;
        std::fs::write(&path, format!("{first}\n{}", &second[..split])).unwrap();
        let first_size = std::fs::metadata(&path).unwrap().len();
        let mut first_events = Vec::new();
        let first_cursor =
            match scan_atomcode_file(&path, first_size, 1_700_000_000_000, None, |batch| {
                first_events.extend_from_slice(batch);
                Ok(())
            }) {
                AtomCodeScan::Handled(cursor, 1) => cursor,
                _ => panic!("the complete first row should be accepted"),
            };
        assert_eq!(first_events.len(), 1);
        assert_eq!(first_events[0]["sessionId"], "s-1");
        assert_eq!(first_cursor.offset, (first.len() + 1) as u64);

        use std::io::Write as _;
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        writeln!(file, "{}", &second[split..]).unwrap();
        let final_size = std::fs::metadata(&path).unwrap().len();
        let mut appended_events = Vec::new();
        let next_cursor = match scan_atomcode_file(
            &path,
            final_size,
            1_700_000_000_001,
            Some(&first_cursor),
            |batch| {
                appended_events.extend_from_slice(batch);
                Ok(())
            },
        ) {
            AtomCodeScan::Handled(cursor, 1) => cursor,
            _ => panic!("the completed appended row should be accepted"),
        };
        assert_eq!(appended_events.len(), 1);
        assert_eq!(appended_events[0]["sessionId"], "s-2");
        assert_eq!(next_cursor.offset, final_size);
    }

    #[test]
    fn atomcode_jsonl_post_failure_does_not_return_an_advanced_cursor() {
        let directory = test_support::temp_dir("atomcode-retry-cursor");
        let path = directory.join("session.jsonl");
        std::fs::write(
            &path,
            r#"{"session_id":"s-1","turn_id":1,"ts":1700000000000,"usage":{"prompt":30,"completion":5,"cached":0}}"#
                .to_string()
                + "\n",
        )
        .unwrap();
        let size = std::fs::metadata(&path).unwrap().len();

        let failed = scan_atomcode_file(&path, size, 1_700_000_000_000, None, |_| {
            Err("transient failure".to_string())
        });
        assert!(matches!(failed, AtomCodeScan::Retry));

        let mut retried = 0;
        let accepted = scan_atomcode_file(&path, size, 1_700_000_000_000, None, |batch| {
            retried += batch.len();
            Ok(())
        });
        assert!(matches!(accepted, AtomCodeScan::Handled(_, 1)));
        assert_eq!(retried, 1);
    }

    #[test]
    fn workbuddy_keeps_per_call_identity_and_requires_its_id_and_timestamp() {
        let record = json!({
            "id":"call-1",
            "timestamp":1700000000000_i64,
            "sessionId":"record-session-is-not-the-owner",
            "cwd":"/Users/me/work/project",
            "providerData":{
                "model":"vendor-model",
                "requestModelId":"request-model",
                "rawUsage":{
                    "prompt_tokens":100,
                    "completion_tokens":10,
                    "prompt_cache_hit_tokens":20,
                    "prompt_cache_miss_tokens":75,
                    "prompt_cache_write_tokens":5,
                    "completion_thinking_tokens":2
                }
            }
        });
        let events = generic_reader::events_from_value(
            "workbuddy",
            Path::new("/work/projects/session-1.jsonl"),
            0,
            1_700_000_006_000,
            &record,
        );
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["dedupeKey"], "workbuddy#call-1");
        assert_eq!(events[0]["sessionId"], "session-1");
        assert_eq!(events[0]["projectPath"], "project");
        assert_eq!(events[0]["model"], "vendor-model");
        assert_eq!(events[0]["inputTokens"], 75.0);
        assert_eq!(events[0]["cacheReadTokens"], 20.0);
        assert_eq!(events[0]["cacheCreationTokens"], 5.0);
        assert_eq!(events[0]["outputTokens"], 10.0);
        assert_eq!(events[0]["thinkingTokens"], 2.0);

        let no_id =
            json!({"timestamp":1700000000000_i64,"providerData":{"rawUsage":{"prompt_tokens":10}}});
        let no_time = json!({"id":"call-2","providerData":{"rawUsage":{"prompt_tokens":10}}});
        assert!(generic_reader::events_from_value(
            "workbuddy",
            Path::new("s.jsonl"),
            0,
            1_700_000_000_000,
            &no_id
        )
        .is_empty());
        assert!(generic_reader::events_from_value(
            "workbuddy",
            Path::new("s.jsonl"),
            0,
            1_700_000_000_000,
            &no_time
        )
        .is_empty());
    }

    /// 游标表序列化往返（持久化格式契约）。
    #[test]
    fn cursors_roundtrip() {
        let mut cursors = CursorMap::new();
        cursors.insert(
            "claude:/tmp/a.jsonl".into(),
            FileCursor {
                offset: 1234,
                size: 5678,
                mtime_ms: 1_700_000_000_000,
                codex_state: None,
                opencode_state: None,
                catpaw_state: None,
                product_sqlite_state: None,
            },
        );
        let text = serde_json::to_string(&cursors).unwrap();
        let back: CursorMap = serde_json::from_str(&text).unwrap();
        assert_eq!(back, cursors);
        let old: FileCursor =
            serde_json::from_str(r#"{"offset":5,"size":5,"mtime_ms":10}"#).unwrap();
        assert!(old.codex_state.is_none());
    }

    #[test]
    fn missing_or_corrupt_cursors_reset_to_an_empty_map() {
        let dir = std::env::temp_dir().join(format!("orlaya-cursors-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(CURSORS_FILE);
        let _ = std::fs::remove_file(&path);
        assert!(load_cursors(&dir).is_empty());
        std::fs::write(&path, b"{invalid").unwrap();
        assert!(load_cursors(&dir).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn independent_codex_discovery_preserves_existing_cursor_keys() {
        let dir = std::env::temp_dir().join(format!("orlaya-discovery-{}", std::process::id()));
        let nested = dir.join("2026").join("12").join("02");
        std::fs::create_dir_all(&nested).unwrap();
        let path = nested.join("rollout.jsonl");
        std::fs::write(&path, b"{}\n").unwrap();
        std::fs::write(nested.join("other.json"), b"{}").unwrap();
        let files = discover_codex_at(&dir);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, path);
        assert_eq!(files[0].key(), path.to_string_lossy());
        assert_eq!(files[0].size, 3);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unrecognized_opencode_database_keeps_the_source_pending() {
        let dir = test_support::temp_dir("opencode-unknown-schema");
        let path = dir.join("opencode.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE message(id TEXT)").unwrap();
        for tool in ["opencode", "crow5", "mimocode", "opendesign"] {
            let result = scan_opencode_file(tool, &path, 0, 0, None, |_| {
                panic!("unrecognized usage must never be sent");
            });
            assert!(matches!(result, OpenCodeScan::Retry));
        }
    }

    #[test]
    fn opencode_migration_keeps_message_keys_and_retries_unconfirmed_batches() {
        let dir = std::env::temp_dir().join(format!("orlaya-oc-migration-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("opencode.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);",
        )
        .unwrap();
        let record = r#"{"role":"assistant","time":{"completed":1700000001000},"tokens":{"input":10,"output":5,"reasoning":2}}"#;
        db.execute(
            "INSERT INTO message VALUES ('msg1','session1',1700000000000,1700000000000,?1)",
            [record],
        )
        .unwrap();
        drop(db);
        let old = FileCursor {
            offset: 1,
            size: 0,
            mtime_ms: 0,
            codex_state: None,
            opencode_state: None,
            catpaw_state: None,
            product_sqlite_state: None,
        };
        let mut first_key = String::new();
        let failed = scan_opencode_file("opencode", &path, 0, 0, Some(&old), |batch| {
            first_key = batch[0]["dedupeKey"].as_str().unwrap().to_string();
            Err("synthetic failure".into())
        });
        assert!(matches!(failed, OpenCodeScan::Retry));
        assert_eq!(first_key, "msg1");
        let result = scan_opencode_file("opencode", &path, 0, 0, Some(&old), |batch| {
            assert_eq!(batch[0]["dedupeKey"], first_key);
            assert_eq!(batch[0]["outputTokens"], 7);
            Ok(())
        });
        let cursor = match result {
            OpenCodeScan::Handled(cursor, 1) => cursor,
            _ => panic!("expected acknowledged batch"),
        };
        assert!(cursor.opencode_state.is_some());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn claude_reader_uses_legacy_keys_and_retries_without_advancing() {
        use std::io::Write;
        let path =
            std::env::temp_dir().join(format!("orlaya-claude-reader-{}.jsonl", std::process::id()));
        let line = |output| {
            json!({"type":"assistant", "timestamp":"2024-01-01T00:00:00Z", "sessionId":"session", "message":{"id":"msg-a", "model":"model-a", "usage":{"input_tokens":10,"output_tokens":output}}}).to_string()
        };
        let contents = format!("{}\n{}\n", line(1), line(5));
        std::fs::write(&path, &contents).unwrap();
        let mut key = String::new();
        let failed = scan_claude_file(&path, contents.len() as u64, 0, None, |batch| {
            key = batch[0]["dedupeKey"].as_str().unwrap().to_string();
            assert_eq!(batch[0]["outputTokens"], 5);
            Err("synthetic failure".into())
        });
        assert!(matches!(failed, ClaudeScan::Retry));
        let cursor = match scan_claude_file(&path, contents.len() as u64, 0, None, |batch| {
            assert_eq!(batch[0]["dedupeKey"], key);
            Ok(())
        }) {
            ClaudeScan::Handled(cursor, 1) => cursor,
            _ => panic!("expected acknowledged record"),
        };
        assert_eq!(key, "msg-a");
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        file.write_all(b"{\"type\":").unwrap();
        drop(file);
        let partial =
            match scan_claude_file(&path, contents.len() as u64 + 8, 0, Some(&cursor), |_| {
                panic!("partial line")
            }) {
                ClaudeScan::Handled(cursor, 0) => cursor,
                _ => panic!("expected unchanged offset"),
            };
        assert_eq!(partial.offset, cursor.offset);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn kimi_reader_keeps_keys_and_retries_after_unconfirmed_ingest() {
        let root = std::env::temp_dir().join(format!("orlaya-kimi-reader-{}", std::process::id()));
        let dir = root.join("sessions/ws/sess/agents/main");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            root.join("workspaces.json"),
            r#"{"workspaces":{"ws":{"root":"/project"}}}"#,
        )
        .unwrap();
        let path = dir.join("wire.jsonl");
        let usage = r#"{"type":"usage.record","agentId":"main","time":1700000000000,"model":"kimi-code/model","usage":{"inputOther":3,"output":2}}"#;
        std::fs::write(&path, format!("{usage}\n{{\"type\":")).unwrap();
        let mut key = String::new();
        assert!(matches!(
            scan_tree_file("kimicode", &path, 10, 0, |batch| {
                assert_eq!(batch.len(), 1);
                key = batch[0]["dedupeKey"].as_str().unwrap().to_owned();
                assert_eq!(batch[0]["projectPath"], "/project");
                Err("synthetic failure".into())
            }),
            TreeScan::Retry
        ));
        assert_eq!(key, "kimicode#main#1700000000000#model");
        assert!(matches!(
            scan_tree_file("kimicode", &path, 10, 0, |batch| {
                assert_eq!(batch[0]["dedupeKey"], key);
                Ok(())
            }),
            TreeScan::Handled(_, 1)
        ));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn minimax_reader_uses_local_workspace_and_preserves_message_key() {
        let root =
            std::env::temp_dir().join(format!("orlaya-minimax-reader-{}", std::process::id()));
        let dir = root.join("v2/sessions/2026/12/02/run");
        let sqlite = root.join("v2/sqlite");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&sqlite).unwrap();
        let db = rusqlite::Connection::open(sqlite.join("runtime-state.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE local_runtime_sessions(session_id TEXT, workspace_dir TEXT); INSERT INTO local_runtime_sessions VALUES ('session1','/work');").unwrap();
        drop(db);
        std::fs::write(dir.join("manifest.json"), r#"{"sessionId":"session1"}"#).unwrap();
        let path = dir.join("messages.jsonl");
        std::fs::write(&path, "{\"message_id\":\"msg1\",\"message\":{\"role\":\"assistant\",\"timestamp\":1700000000000,\"usage\":{\"input\":2,\"output\":3}}}\n").unwrap();
        assert!(matches!(
            scan_tree_file("minimaxcode", &path, 0, 0, |batch| {
                assert_eq!(batch[0]["dedupeKey"], "minimaxcode#msg1");
                assert_eq!(batch[0]["projectPath"], "/work");
                Ok(())
            }),
            TreeScan::Handled(_, 1)
        ));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn codex_cursor_migration_and_retry_do_not_replay_acknowledged_lines() {
        use std::io::Write;
        let path =
            std::env::temp_dir().join(format!("orlaya-codex-migrate-{}.jsonl", std::process::id()));
        let meta = "{\"type\":\"session_meta\",\"payload\":{\"id\":\"s\",\"model\":\"m\"}}\n";
        let usage = "{\"timestamp\":\"2024-01-01T00:00:00Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"last_token_usage\":{\"input_tokens\":42}}}}\n";
        std::fs::write(&path, format!("{meta}{usage}")).unwrap();
        let metadata = std::fs::metadata(&path).unwrap();
        let mtime = metadata
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let old = FileCursor {
            offset: metadata.len(),
            size: metadata.len(),
            mtime_ms: mtime,
            codex_state: None,
            opencode_state: None,
            catpaw_state: None,
            product_sqlite_state: None,
        };
        let migrated = match scan_codex_file(&path, old.size, mtime, Some(&old), |_| {
            panic!("old events must not be resent")
        }) {
            CodexScan::Handled(cursor, 0) => cursor,
            _ => panic!("expected migration"),
        };
        let serialized = serde_json::to_string(&migrated).unwrap();
        let migrated: FileCursor = serde_json::from_str(&serialized).unwrap();
        std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(usage.as_bytes())
            .unwrap();
        let metadata = std::fs::metadata(&path).unwrap();
        let mtime = metadata
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let mut failed_key = String::new();
        let failed = scan_codex_file(&path, metadata.len(), mtime, Some(&migrated), |batch| {
            failed_key = batch[0]["dedupeKey"].as_str().unwrap().to_owned();
            Err("synthetic failure".into())
        });
        assert!(matches!(failed, CodexScan::Retry));
        let handled = scan_codex_file(&path, metadata.len(), mtime, Some(&migrated), |batch| {
            assert_eq!(batch.len(), 1);
            assert_eq!(batch[0]["dedupeKey"], failed_key);
            Ok(())
        });
        let current = match handled {
            CodexScan::Handled(cursor, 1) => cursor,
            _ => panic!("expected one acknowledged event"),
        };
        assert!(matches!(
            scan_codex_file(&path, metadata.len(), mtime, Some(&old), |batch| {
                assert_eq!(batch.len(), 1);
                assert_eq!(batch[0]["dedupeKey"], failed_key);
                Ok(())
            }),
            CodexScan::Handled(_, 1)
        ));
        let invalid = FileCursor { offset: 1, ..old };
        assert!(matches!(
            scan_codex_file(&path, metadata.len(), mtime, Some(&invalid), |_| panic!(
                "a legacy cursor inside a line must not report any usage"
            )),
            CodexScan::Retry
        ));
        std::fs::write(&path, format!("{meta}{usage}")).unwrap();
        let replaced = std::fs::metadata(&path).unwrap();
        assert!(matches!(
            scan_codex_file(&path, replaced.len(), mtime, Some(&current), |_| panic!(
                "a rewritten log must not be reported"
            )),
            CodexScan::Retry
        ));
        std::fs::remove_file(path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn codex_scan_resumes_after_unix_device_id_changes() {
        use std::io::Write;
        let dir = test_support::temp_dir("codex-device-change");
        let path = dir.join("session.jsonl");
        let meta = "{\"type\":\"session_meta\",\"payload\":{\"id\":\"s\",\"model\":\"gpt-6.2-sol\"}}\n";
        let first_usage = "{\"timestamp\":\"2026-12-07T02:52:06.311Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"total_tokens\":100},\"last_token_usage\":{\"input_tokens\":100,\"cached_input_tokens\":20,\"output_tokens\":10}}}}\n";
        let next_usage = "{\"timestamp\":\"2026-12-07T02:53:06.311Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"total_tokens\":220},\"last_token_usage\":{\"input_tokens\":110,\"cached_input_tokens\":30,\"output_tokens\":10}}}}\n";
        std::fs::write(&path, format!("{meta}{first_usage}")).unwrap();
        let metadata = std::fs::metadata(&path).unwrap();
        let initial = match scan_codex_file(&path, metadata.len(), 1000, None, |batch| {
            assert_eq!(batch.len(), 1);
            Ok(())
        }) {
            CodexScan::Handled(cursor, 1) => cursor,
            _ => panic!("expected initial codex scan to succeed"),
        };

        // Simulate a reboot that changes APFS st_dev in the persisted cursor
        let mut cursor_json: Value = serde_json::to_value(&initial).unwrap();
        let saved_device = cursor_json["codex_state"]["identity"]["device"]
            .as_u64()
            .unwrap();
        cursor_json["codex_state"]["identity"]["device"] = json!(saved_device.wrapping_add(3));
        let stale_cursor: FileCursor = serde_json::from_value(cursor_json).unwrap();

        std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(next_usage.as_bytes())
            .unwrap();
        let updated_meta = std::fs::metadata(&path).unwrap();

        let mut reported = Vec::new();
        let resumed = match scan_codex_file(
            &path,
            updated_meta.len(),
            2000,
            Some(&stale_cursor),
            |batch| {
                reported.extend_from_slice(batch);
                Ok(())
            },
        ) {
            CodexScan::Handled(cursor, 1) => cursor,
            _ => panic!("expected codex scan to resume appended events after device change"),
        };
        assert_eq!(reported.len(), 1);
        assert_eq!(reported[0]["model"], "gpt-6.2-sol");
        assert_eq!(reported[0]["inputTokens"], 80);
        assert_eq!(reported[0]["cacheReadTokens"], 30);
        assert_eq!(reported[0]["outputTokens"], 10);
        assert_eq!(resumed.offset, updated_meta.len());
    }

    /// Credit-only rows do not produce token usage events.
    #[test]
    fn filter_rules_exclude_non_token_events() {
        let events = generic_reader::events_from_value(
            "qoder",
            Path::new("/tmp/qoder.jsonl"),
            0,
            1_700_000_000_000,
            &json!({"credits": 5.0, "original_credits": 10.0}),
        );
        assert!(events.is_empty());
    }

    #[test]
    fn ingest_confirmation_requires_every_event() {
        assert!(is_batch_confirmed(&json!({"accepted": 2, "deduped": 1}), 3));
        assert!(!is_batch_confirmed(
            &json!({"accepted": 1, "deduped": 1}),
            3
        ));
        assert!(!is_batch_confirmed(&json!({"accepted": 3}), 3));
        assert!(!is_batch_confirmed(
            &json!({"accepted": -1, "deduped": 4}),
            3
        ));
    }

    #[test]
    fn zcode_cursor_migration_recovers_when_database_rebuilt() {
        let dir = test_support::temp_dir("zcode-rebuilt-cursor");
        let db_path = dir.join("db.sqlite");
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch(
            "CREATE TABLE session(id TEXT, directory TEXT, path TEXT, title TEXT);
             INSERT INTO session VALUES ('s-1', '/work/proj', '', '');
             CREATE TABLE model_usage(
                session_id TEXT, logical_request_id TEXT, attempt_index INTEGER,
                model_id TEXT, completed_at INTEGER, started_at INTEGER,
                input_tokens INTEGER, cache_read_input_tokens INTEGER,
                cache_creation_input_tokens INTEGER, output_tokens INTEGER,
                reasoning_tokens INTEGER);
             INSERT INTO model_usage VALUES
                ('s-1', 'req-1', 0, 'GLM-5.4', 1796556891963, NULL, 100, 40, 0, 10, 0),
                ('s-1', 'req-2', 0, 'GLM-5.4', 1796556892963, NULL, 50, 0, 0, 5, 0);",
        )
        .unwrap();
        drop(db);

        let file = SourceFile {
            path: db_path,
            kind: FileKind::Sqlite,
            size: 13_901_824,
            mtime_ms: 1_796_556_892_963,
        };
        let legacy_key = file.key();
        let usage_key = format!("local-agent::zcode::{legacy_key}");
        let mut cursors = CursorMap::new();
        cursors.insert(
            legacy_key.clone(),
            FileCursor {
                offset: 30_294,
                size: 668_872_704,
                mtime_ms: 1_795_970_146_021,
                codex_state: None,
                opencode_state: None,
                catpaw_state: None,
                product_sqlite_state: None,
            },
        );

        let mut reported = Vec::new();
        let accepted =
            scan_product_sqlite_file("zcode", &file, &legacy_key, &usage_key, &mut cursors, |batch| {
                reported.extend_from_slice(batch);
                Ok(())
            })
            .expect("zcode scan should recover from rebuilt database");

        assert_eq!(accepted, 2);
        assert_eq!(reported.len(), 2);
        assert_eq!(reported[0]["dedupeKey"], "s-1#req-1#0");
        assert_eq!(reported[1]["dedupeKey"], "s-1#req-2#0");
        assert!(!cursors.contains_key(&legacy_key));
        assert_eq!(cursors[&usage_key].offset, 2);
    }
}
