use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FileKind {
    Json,
    Jsonl,
    Sqlite,
    Tree,
}

#[derive(Debug, Clone)]
pub(super) struct SourceFile {
    pub path: PathBuf,
    pub kind: FileKind,
    pub size: u64,
    pub mtime_ms: i64,
}

impl SourceFile {
    pub fn key(&self) -> String {
        self.path.to_string_lossy().into_owned()
    }

    pub fn skippable_as_unchanged(&self, size: u64, mtime_ms: i64) -> bool {
        self.size == size && self.mtime_ms == mtime_ms
    }

    pub fn with_wal_activity(mut self) -> Self {
        if self.kind != FileKind::Sqlite {
            return self;
        }
        let wal_path = PathBuf::from(format!("{}-wal", self.path.display()));
        if let Ok(metadata) = std::fs::metadata(wal_path) {
            self.size = self.size.saturating_add(metadata.len());
            self.mtime_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .and_then(|duration| i64::try_from(duration.as_millis()).ok())
                .unwrap_or(0)
                .max(self.mtime_ms);
        }
        self
    }
}

pub(super) const TOOL_IDS: &[&str] = &[
    "claude",
    "codex",
    "opencode",
    "pi",
    "cline",
    "codely",
    "zcode",
    "qoder",
    "qoder_cn",
    "antigravity",
    "antigravity_ide",
    "agnes",
    "atomcode",
    "codebuddy",
    "workbuddy",
    "workbuddy_cn",
    "hermes",
    "funide",
    "catpaw",
    "dsh",
    "crow5",
    "mimocode",
    "cola",
    "joycode",
    "trae",
    "trae_cn",
    "kimicode",
    "minimaxcode",
    "omp",
    "opendesign",
];

const MAX_DEPTH: usize = 12;

pub(super) fn discover(tool: &str) -> Vec<SourceFile> {
    match tool {
        "workbuddy" | "workbuddy_cn" => return discover_workbuddy(tool),
        "codebuddy" => return super::codebuddy_reader::discover(),
        "atomcode" => return super::atomcode_reader::discover(),
        "joycode" => return super::joycode_reader::discover(),
        "antigravity" | "antigravity_ide" => return super::antigravity_reader::discover(tool),
        "trae" | "trae_cn" => return super::trae_reader::discover(tool),
        "cline" => return discover_cline(),
        "codely" => return discover_codely(),
        "funide" => return discover_funide(),
        "agnes" => return discover_agnes(),
        "hermes" => return discover_hermes(),
        "catpaw" => return discover_catpaw(),
        "dsh" => return discover_dsh(),
        "kimicode" => return discover_recursive(tool, usize::MAX),
        "minimaxcode" => return discover_recursive(tool, 8),
        "pi" | "cola" | "omp" => return discover_recursive(tool, usize::MAX),
        _ => {}
    }
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    for root in roots_for(tool) {
        collect(&root, tool, 0, &mut seen, &mut files);
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    match tool {
        "zcode" => prefer_zcode_database_or_rollouts(files),
        _ => files,
    }
}

fn discover_workbuddy(tool: &str) -> Vec<SourceFile> {
    let env_name = if tool == "workbuddy_cn" {
        "WORKBUDDY_CN_CONFIG_DIR"
    } else {
        "WORKBUDDY_CONFIG_DIR"
    };
    let root = std::env::var_os(env_name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            dirs::home_dir().map(|home| {
                home.join(if tool == "workbuddy_cn" {
                    ".workbuddy"
                } else {
                    ".workbuddy-ai"
                })
            })
        });
    let Some(root) = root else {
        return Vec::new();
    };
    discover_workbuddy_projects(&root.join("projects"))
}

fn discover_workbuddy_projects(projects: &Path) -> Vec<SourceFile> {
    let mut directories = vec![projects.to_path_buf()];
    let mut files = Vec::new();
    while let Some(directory) = directories.pop() {
        let Ok(entries) = std::fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                directories.push(path);
            } else if kind.is_file() && path.extension().and_then(OsStr::to_str) == Some("jsonl") {
                if let Some(file) = stat_source_file(path, FileKind::Jsonl) {
                    files.push(file);
                }
            }
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn discover_recursive(tool: &str, max_depth: usize) -> Vec<SourceFile> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    for root in roots_for(tool) {
        collect_with_limits(&root, tool, 0, max_depth, false, &mut seen, &mut files);
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn discover_cline() -> Vec<SourceFile> {
    let Some(root) = cline_root() else {
        return Vec::new();
    };
    discover_cline_in(&root)
}

fn discover_cline_in(root: &Path) -> Vec<SourceFile> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    collect_with_limits(root, "cline", 0, 3, true, &mut seen, &mut files);
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn discover_codely() -> Vec<SourceFile> {
    let Some(root) = codely_tmp_root() else {
        return Vec::new();
    };
    discover_codely_in(&root)
}

fn discover_codely_in(root: &Path) -> Vec<SourceFile> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    collect_with_limits(root, "codely", 0, 2, false, &mut seen, &mut files);
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn discover_funide() -> Vec<SourceFile> {
    let Some(root) = funide_sessions_root() else {
        return Vec::new();
    };
    discover_funide_in(&root)
}

fn discover_funide_in(root: &Path) -> Vec<SourceFile> {
    let Ok(workspaces) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut by_session: std::collections::BTreeMap<String, PathBuf> =
        std::collections::BTreeMap::new();
    for workspace in workspaces.flatten() {
        let workspace_path = workspace.path();
        if !workspace_path.is_dir() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(workspace_path) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(OsStr::to_str) != Some("json") {
                continue;
            }
            let Some(name) = path.file_name().and_then(OsStr::to_str) else {
                continue;
            };
            if name == "index.json" {
                continue;
            }
            if let Some(session) = name.strip_suffix(".main.json") {
                by_session.insert(session.to_string(), path);
                continue;
            }
            if name.ends_with(".meta.json") || name.contains(".ckpt-") {
                continue;
            }
            if let Some(session) = name.strip_suffix(".json") {
                by_session.entry(session.to_string()).or_insert(path);
            }
        }
    }

    let mut files = Vec::new();
    for path in by_session.into_values() {
        let Some(mut file) = stat_source_file(path.clone(), FileKind::Tree) else {
            continue;
        };
        if let Some(stem) = path
            .file_name()
            .and_then(OsStr::to_str)
            .and_then(|name| name.strip_suffix(".main.json"))
        {
            if let Ok(header) = std::fs::metadata(path.with_file_name(format!("{stem}.meta.json")))
            {
                file.size = file.size.saturating_add(header.len());
                file.mtime_ms = header
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .and_then(|duration| i64::try_from(duration.as_millis()).ok())
                    .unwrap_or(0)
                    .max(file.mtime_ms);
            }
        }
        files.push(file);
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn discover_agnes() -> Vec<SourceFile> {
    let root =
        env_path("AGNES_PATH_ROOT").or_else(|| dirs::home_dir().map(|home| home.join(".agnes")));
    let Some(root) = root else {
        return Vec::new();
    };

    let database = root.join("data/sessions/sessions.db");
    if database.is_file() {
        return stat_source_file(database, FileKind::Sqlite)
            .map(SourceFile::with_wal_activity)
            .into_iter()
            .collect();
    }

    let logs = root.join("state/logs/llm");
    let Ok(entries) = std::fs::read_dir(&logs) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            let Ok(children) = std::fs::read_dir(path) else {
                continue;
            };
            for child in children.flatten() {
                let path = child.path();
                if is_agnes_log_file(&path) {
                    if let Some(file) = stat_source_file(path, FileKind::Jsonl) {
                        files.push(file);
                    }
                }
            }
        } else if is_agnes_log_file(&path) {
            if let Some(file) = stat_source_file(path, FileKind::Jsonl) {
                files.push(file);
            }
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn is_agnes_log_file(path: &Path) -> bool {
    path.is_file()
        && path
            .file_name()
            .and_then(OsStr::to_str)
            .is_some_and(|name| name.len() > ".jsonl".len() && name.ends_with(".jsonl"))
}

fn discover_hermes() -> Vec<SourceFile> {
    let database = hermes_home().join("state.db");
    stat_source_file(database, FileKind::Sqlite)
        .filter(|file| file.path.is_file())
        .map(SourceFile::with_wal_activity)
        .into_iter()
        .collect()
}

fn hermes_home() -> PathBuf {
    if let Some(path) = env_path("HERMES_HOME") {
        if let Some(home) = dirs::home_dir() {
            match path.to_str() {
                Some("~") => return home,
                Some(text) if text.starts_with("~/") => return home.join(&text[2..]),
                _ => {}
            }
        }
        return path;
    }

    let suffix = std::env::var("HERMES_DATA_DIR_SUFFIX").unwrap_or_default();
    #[cfg(target_os = "windows")]
    {
        dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("C:\\ProgramData"))
            .join(format!("hermes{suffix}"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("/"))
            .join(format!(".hermes{suffix}"))
    }
}

fn discover_catpaw() -> Vec<SourceFile> {
    let mut files = Vec::new();
    let legacy_root = env_path("CATPAW_DATA_DIR")
        .or_else(|| dirs::home_dir().map(|home| home.join(".sankuai/CatPawAI")));
    if let Some(root) = legacy_root {
        let database = root.join("sqliteDB/globalCache.sqlite");
        if let Some(file) = stat_source_file(database, FileKind::Sqlite) {
            if file.path.is_file() {
                files.push(file.with_wal_activity());
            }
        }
    }

    let renamed_root = env_path("CATPAW_MOON_DATA_DIR")
        .or_else(|| dirs::data_dir().map(|data| data.join("catpaw-moon")));
    if let Some(root) = renamed_root {
        if let Ok(entries) = std::fs::read_dir(root) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = path.file_name().and_then(OsStr::to_str).unwrap_or_default();
                if !name.starts_with("catpaw-memory-") || !name.ends_with(".db") {
                    continue;
                }
                if let Some(file) = stat_source_file(path, FileKind::Sqlite) {
                    if file.path.is_file() {
                        files.push(file.with_wal_activity());
                    }
                }
            }
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

fn discover_dsh() -> Vec<SourceFile> {
    let mut files = Vec::new();
    let mut seen_sessions = HashSet::new();
    for root in dsh_sessions_roots() {
        let mut root_files = Vec::new();
        collect_with_limits(
            &root,
            "dsh",
            0,
            usize::MAX,
            false,
            &mut HashSet::new(),
            &mut root_files,
        );
        for file in root_files {
            let Ok(relative) = file.path.strip_prefix(&root) else {
                continue;
            };
            if seen_sessions.insert(relative.to_string_lossy().into_owned()) {
                files.push(file);
            }
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    files
}

pub(super) fn dsh_sessions_roots() -> Vec<PathBuf> {
    let home_override = env_path("DSH_HOME");
    let desktop_override = env_path("DSH_DESKTOP_HOME");
    let mut candidates = Vec::new();
    if let Some(home) = &home_override {
        candidates.push(home.join("sessions"));
    } else if let Some(home) = dirs::home_dir() {
        candidates.push(home.join(".dsh/sessions"));
    }

    if let Some(desktop) = desktop_override {
        candidates.push(desktop.join("harness/sessions"));
    } else if home_override.is_none() {
        if let Some(config) = dirs::config_dir() {
            candidates.push(config.join("dsh-desktop/harness/sessions"));
        }
    }
    candidates
        .into_iter()
        .filter(|path| path.is_dir())
        .collect()
}

pub(super) fn stat_source_file(path: PathBuf, kind: FileKind) -> Option<SourceFile> {
    let metadata = std::fs::metadata(&path).ok()?;
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
        .unwrap_or(0);
    Some(SourceFile {
        path,
        kind,
        size: metadata.len(),
        mtime_ms,
    })
}

fn prefer_zcode_database_or_rollouts(files: Vec<SourceFile>) -> Vec<SourceFile> {
    if let Some(database) = files.iter().find(|file| {
        file.kind == FileKind::Sqlite
            && file.path.file_name().and_then(|name| name.to_str()) == Some("db.sqlite")
            && has_component(&file.path, "cli")
            && has_component(&file.path, "db")
    }) {
        return vec![database.clone()];
    }
    files
        .into_iter()
        .filter(|file| {
            file.kind == FileKind::Jsonl
                && has_component(&file.path, "rollout")
                && file
                    .path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("model-io-"))
        })
        .collect()
}

fn has_component(path: &Path, expected: &str) -> bool {
    path.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|value| value.eq_ignore_ascii_case(expected))
    })
}

fn is_hidden(path: &Path) -> bool {
    path.file_name()
        .and_then(OsStr::to_str)
        .is_some_and(|name| name.starts_with('.') && name.len() > 1)
}

fn roots_for(tool: &str) -> Vec<PathBuf> {
    let home = dirs::home_dir();
    match tool {
        "cline" => return cline_root().into_iter().collect(),
        "codely" => return codely_tmp_root().into_iter().collect(),
        "funide" => return funide_sessions_root().into_iter().collect(),
        "kimicode" => return kimicode_sessions_roots(),
        "minimaxcode" => return minimax_sessions_roots(),
        "pi" | "cola" | "omp" => return pi_family_sessions_root(tool).into_iter().collect(),
        _ => {}
    }
    let mut roots = Vec::new();
    match tool {
        "workbuddy" => push_env(&mut roots, "WORKBUDDY_CONFIG_DIR"),
        "workbuddy_cn" => push_env(&mut roots, "WORKBUDDY_CN_CONFIG_DIR"),
        _ => {}
    }

    let (hidden, app_names, vscode_ids): (&[&str], &[&str], &[&str]) = match tool {
        "claude" => (&[".claude/projects"], &["Claude"], &[]),
        "codex" => (&[".codex/sessions"], &["Codex"], &[]),
        "opencode" => (
            &[".local/share/opencode", ".config/opencode"],
            &["OpenCode"],
            &[],
        ),
        "zcode" => (&[".zcode"], &["ZCode"], &[]),
        "qoder" => (&[".qoder"], &["Qoder"], &["qoder.qoder"]),
        "qoder_cn" => (
            &[".qoder-cn"],
            &["Qoder CN", "QoderCN"],
            &["qoder.qoder-cn"],
        ),
        "atomcode" => (&[".atomcode"], &["AtomCode"], &["atomcode.atomcode"]),
        "codebuddy" => (
            &[".codebuddy"],
            &["CodeBuddy", "CodeBuddyIDE"],
            &["tencent.codebuddy"],
        ),
        "workbuddy" => (&[".workbuddy-ai"], &["WorkBuddy AI"], &[]),
        "workbuddy_cn" => (&[".workbuddy"], &["WorkBuddy", "WorkBuddy CN"], &[]),
        "crow5" => (&[".crow5"], &["Crow5"], &[]),
        "mimocode" => (&[".mimocode", ".mimo"], &["MimoCode", "Mimo"], &[]),
        "opendesign" => (&[".opendesign"], &["OpenDesign"], &[]),
        _ => return roots,
    };

    if let Some(home) = home.as_deref() {
        for relative in hidden {
            roots.push(home.join(relative));
        }
    }
    for base in platform_data_roots(home.as_deref()) {
        for name in app_names {
            roots.push(base.join(name));
        }
        if !vscode_ids.is_empty() {
            for product in vscode_product_roots(&base) {
                for extension_id in vscode_ids {
                    roots.push(product.join(extension_id));
                }
            }
        }
    }
    roots.sort();
    roots.dedup();
    roots
}

fn cline_root() -> Option<PathBuf> {
    let override_root = env_path("CLINE_DATA_DIR_SESSIONS");
    if let Some(root) = override_root.filter(|path| path.is_dir()) {
        return Some(root);
    }
    let root = dirs::home_dir()?.join(".cline/data/sessions");
    root.is_dir().then_some(root)
}

fn codely_tmp_root() -> Option<PathBuf> {
    let home = std::env::var("CODELY_CLI_HOME")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".codely-cli")))?;
    Some(home.join("tmp"))
}

fn funide_sessions_root() -> Option<PathBuf> {
    let root = if let Some(data) = std::env::var_os("FUNIDE_DATA_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
    {
        data.join("sessions")
    } else {
        dirs::data_dir()?
            .join("FunIDE")
            .join("User")
            .join("funide")
            .join("sessions")
    };
    root.is_dir().then_some(root)
}

fn kimicode_sessions_roots() -> Vec<PathBuf> {
    kimicode_home_roots()
        .into_iter()
        .map(|home| home.join("sessions"))
        .collect()
}

pub(super) fn kimicode_workspaces_files() -> Vec<PathBuf> {
    kimicode_home_roots()
        .into_iter()
        .map(|home| home.join("workspaces.json"))
        .filter(|path| path.is_file())
        .collect()
}

fn kimicode_home_roots() -> Vec<PathBuf> {
    let roots = if let Some(home) = env_path("KIMI_CODE_HOME")
        .map(|value| value.to_string_lossy().trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
    {
        vec![home]
    } else if let Ok(value) = std::env::var("KIMI_DATA_DIR") {
        let listed: Vec<PathBuf> = value
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .collect();
        if listed.is_empty() {
            kimi_default_homes()
        } else {
            listed
        }
    } else {
        kimi_default_homes()
    };
    existing_directories(roots)
}

fn kimi_default_homes() -> Vec<PathBuf> {
    let mut homes = Vec::new();
    if let Some(home) = dirs::home_dir() {
        homes.push(home.join(".kimi-code"));
        homes.push(home.join(".kimi"));
    }
    if let Some(data) = dirs::data_dir() {
        homes.push(data.join("kimi-desktop/daimon-share/daimon/runtime/kimi-code/home"));
    }
    homes
}

fn minimax_sessions_roots() -> Vec<PathBuf> {
    for name in ["MINIMAX_DATA_DIR", "MAVIS_DATA_DIR"] {
        let Ok(value) = std::env::var(name) else {
            continue;
        };
        let value = value.trim();
        if !value.is_empty() {
            return vec![PathBuf::from(value).join("v2/sessions")];
        }
    }
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let profile = std::env::var("MAVIS_PROFILE")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    [".minimax", ".mavis"]
        .into_iter()
        .map(|base| {
            let home = match &profile {
                Some(profile) => home.join(format!("{base}-{profile}")),
                None => home.join(base),
            };
            home.join("v2/sessions")
        })
        .filter(|root| root.parent().is_some_and(Path::is_dir))
        .collect()
}

fn pi_family_sessions_root(tool: &str) -> Option<PathBuf> {
    let (sessions_env, config_env, default): (&str, Option<&str>, &[&str]) = match tool {
        "pi" => (
            "PI_AGENT_DIR",
            Some("PI_CODING_AGENT_DIR"),
            &[".pi", "agent", "sessions"],
        ),
        "cola" => ("COLA_SESSIONS_DIR", None, &[".cola", "sessions"]),
        "omp" => (
            "OMP_AGENT_DIR",
            Some("OMP_CODING_AGENT_DIR"),
            &[".omp", "agent", "sessions"],
        ),
        _ => return None,
    };
    if let Some(root) = env_path(sessions_env) {
        return Some(root);
    }
    if let Some(root) = config_env.and_then(env_path) {
        return Some(root.join("sessions"));
    }
    let mut root = dirs::home_dir()?;
    for component in default {
        root.push(component);
    }
    Some(root)
}

fn existing_directories(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|path| path.is_dir())
        .filter(|path| {
            let key = path.canonicalize().unwrap_or_else(|_| path.clone());
            seen.insert(key)
        })
        .collect()
}

fn platform_data_roots(home: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(path) = dirs::data_dir() {
        roots.push(path);
    }
    if let Some(path) = dirs::config_dir() {
        roots.push(path);
    }
    if let Some(home) = home {
        for path in [
            home.join("Library/Application Support"),
            home.join("AppData/Roaming"),
            home.join("AppData/Local"),
        ] {
            if !roots.contains(&path) {
                roots.push(path);
            }
        }
    }
    roots
}

fn vscode_product_roots(base: &Path) -> Vec<PathBuf> {
    ["Code", "Code - Insiders", "Cursor", "Trae", "Antigravity"]
        .iter()
        .map(|product| base.join(product).join("User/globalStorage"))
        .collect()
}

fn collect(
    dir: &Path,
    tool: &str,
    depth: usize,
    seen: &mut HashSet<PathBuf>,
    out: &mut Vec<SourceFile>,
) {
    collect_with_limits(dir, tool, depth, MAX_DEPTH, false, seen, out);
}

fn collect_with_limits(
    dir: &Path,
    tool: &str,
    depth: usize,
    max_depth: usize,
    skip_hidden: bool,
    seen: &mut HashSet<PathBuf>,
    out: &mut Vec<SourceFile>,
) {
    if is_derived_session_directory(tool, dir) {
        return;
    }
    if depth > max_depth || !seen.insert(dir.to_path_buf()) {
        return;
    }
    if dir.is_file() {
        let kind = if matches!(tool, "trae" | "trae_cn") {
            Some(FileKind::Sqlite)
        } else {
            file_kind(tool, dir)
        };
        let (Some(file_kind), Ok(metadata)) = (kind, std::fs::metadata(dir)) else {
            return;
        };
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .and_then(|duration| i64::try_from(duration.as_millis()).ok())
            .unwrap_or(0);
        out.push(
            SourceFile {
                path: dir.to_path_buf(),
                kind: file_kind,
                size: metadata.len(),
                mtime_ms: modified,
            }
            .with_wal_activity(),
        );
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if depth.saturating_add(1) > max_depth {
            continue;
        }
        if skip_hidden && is_hidden(&path) {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            collect_with_limits(&path, tool, depth + 1, max_depth, skip_hidden, seen, out);
            continue;
        }
        if !kind.is_file() || !seen.insert(path.clone()) {
            continue;
        }
        let Some(file_kind) = file_kind(tool, &path) else {
            continue;
        };
        let Ok(metadata) = std::fs::metadata(&path) else {
            continue;
        };
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .and_then(|duration| i64::try_from(duration.as_millis()).ok())
            .unwrap_or(0);
        let mut size = metadata.len();
        let mut mtime_ms = modified;
        if tool == "funide" {
            if let Some(stem) = path
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_suffix(".main.json"))
            {
                let header = path.with_file_name(format!("{stem}.meta.json"));
                if let Ok(header_meta) = std::fs::metadata(header) {
                    size = size.saturating_add(header_meta.len());
                    mtime_ms = header_meta
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
                        .unwrap_or(0)
                        .max(mtime_ms);
                }
            }
        }
        if tool == "cline" {
            for meta_path in cline_meta_candidates(&path) {
                if let Ok(meta) = std::fs::metadata(meta_path) {
                    size = size.saturating_add(meta.len());
                    mtime_ms = meta
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
                        .unwrap_or(0)
                        .max(mtime_ms);
                }
            }
        }
        if file_kind == FileKind::Sqlite {
            let wal = PathBuf::from(format!("{}-wal", path.display()));
            if let Ok(wal_meta) = std::fs::metadata(wal) {
                size = size.saturating_add(wal_meta.len());
                let wal_mtime = wal_meta
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .and_then(|duration| i64::try_from(duration.as_millis()).ok())
                    .unwrap_or(0);
                mtime_ms = mtime_ms.max(wal_mtime);
            }
        }
        out.push(SourceFile {
            path,
            kind: file_kind,
            size,
            mtime_ms,
        });
    }
}

fn file_kind(tool: &str, path: &Path) -> Option<FileKind> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    if tool == "codebuddy"
        && extension == "json"
        && path
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            == Some("messages")
    {
        return Some(FileKind::Tree);
    }
    if tool == "kimicode" {
        return (extension == "jsonl"
            && path.file_name().is_some_and(|name| name == "wire.jsonl")
            && has_component(path, "sessions"))
        .then_some(FileKind::Tree);
    }
    if tool == "minimaxcode" {
        return (extension == "jsonl"
            && path
                .file_name()
                .is_some_and(|name| name == "messages.jsonl")
            && has_component(path, "sessions")
            && has_component(path, "v2"))
        .then_some(FileKind::Tree);
    }
    if tool == "atomcode" && extension == "jsonl" {
        return Some(FileKind::Jsonl);
    }
    if tool == "dsh" {
        return path
            .file_name()
            .and_then(OsStr::to_str)
            .is_some_and(|name| {
                matches!(
                    name,
                    "session.jsonl.zstd" | "session.v3.jsonl.zstd" | "session.v4.jsonl.zstd"
                )
            })
            .then_some(FileKind::Tree);
    }
    if matches!(tool, "pi" | "cola" | "omp")
        && extension == "jsonl"
        && has_component(path, "sessions")
    {
        return Some(FileKind::Tree);
    }
    if tool == "funide" && extension == "json" && has_component(path, "sessions") {
        let name = path.file_name()?.to_string_lossy();
        if name == "index.json" || name.ends_with(".meta.json") || name.contains(".ckpt-") {
            return None;
        }
        return Some(FileKind::Tree);
    }
    if tool == "cline"
        && extension == "json"
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.len() > ".messages.json".len() && name.ends_with(".messages.json")
            })
    {
        return Some(FileKind::Tree);
    }
    if tool == "cline" && extension == "json" {
        return None;
    }
    if tool == "codely"
        && extension == "json"
        && has_component(path, "tmp")
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("chat-"))
    {
        return Some(FileKind::Tree);
    }
    match extension.as_str() {
        "jsonl" | "ndjson" | "log" => Some(FileKind::Jsonl),
        "json" if is_record_candidate(path) => Some(FileKind::Json),
        "db" | "sqlite" | "sqlite3" if !path.to_string_lossy().ends_with("-wal") => {
            Some(FileKind::Sqlite)
        }
        _ => None,
    }
}

fn is_derived_session_directory(tool: &str, path: &Path) -> bool {
    matches!(tool, "pi" | "cola" | "omp")
        && path.file_name() == Some(OsStr::new("subagent-artifacts"))
}

fn cline_meta_candidates(transcript: &Path) -> Vec<PathBuf> {
    let Some(name) = transcript.file_name().and_then(|value| value.to_str()) else {
        return Vec::new();
    };
    let Some(stem) = name.strip_suffix(".messages.json") else {
        return Vec::new();
    };
    let mut paths = vec![transcript.with_file_name(format!("{stem}.json"))];
    if let (Some(directory), Some(parent), Some(dir_name)) = (
        transcript.parent(),
        transcript.parent().and_then(Path::parent),
        transcript
            .parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str()),
    ) {
        if dir_name != stem {
            let session_dir = format!("{dir_name}__{stem}");
            paths.push(
                parent
                    .join(&session_dir)
                    .join(format!("{session_dir}.json")),
            );
            paths.push(directory.join(format!("{dir_name}.json")));
        }
    }
    paths
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn push_env(roots: &mut Vec<PathBuf>, name: &str) {
    if let Some(path) = env_path(name) {
        roots.push(path);
    }
}

fn is_record_candidate(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    [
        "usage",
        "history",
        "session",
        "conversation",
        "turn",
        "request",
        "message",
        "chat",
    ]
    .iter()
    .any(|part| name.contains(part))
}

#[cfg(test)]
mod precise_discovery_tests {
    use super::*;
    use std::ffi::OsString;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    struct EnvRestore(Vec<(&'static str, Option<OsString>)>);

    impl EnvRestore {
        fn capture(names: &[&'static str]) -> Self {
            Self(
                names
                    .iter()
                    .map(|name| (*name, std::env::var_os(name)))
                    .collect(),
            )
        }
    }

    impl Drop for EnvRestore {
        fn drop(&mut self) {
            for (name, value) in &self.0 {
                if let Some(value) = value {
                    std::env::set_var(name, value);
                } else {
                    std::env::remove_var(name);
                }
            }
        }
    }

    fn write(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"{}").unwrap();
    }

    #[test]
    fn cline_discovery_honors_its_depth_and_hidden_directory_rules() {
        let dir = crate::shell::agent_usage::test_support::temp_dir("cline-discovery");
        let root = dir.path().join("cline");
        let expected = root.join("session").join("turn.messages.json");
        write(&expected);
        write(&root.join("session/.hidden/hidden.messages.json"));
        write(&root.join("a/b/c/too-deep.messages.json"));
        write(&root.join("session/turn.json"));

        let files = discover_cline_in(&root);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, expected);
        assert_eq!(files[0].kind, FileKind::Tree);
    }

    #[test]
    fn codely_discovery_reads_only_chat_snapshots_within_two_levels() {
        let dir = crate::shell::agent_usage::test_support::temp_dir("codely-discovery");
        let root = dir.path().join("codely/tmp");
        let root_chat = root.join("chat-root.json");
        let nested_chat = root.join("workspace/chat-nested.json");
        write(&root_chat);
        write(&nested_chat);
        write(&root.join("workspace/deeper/chat-too-deep.json"));
        write(&root.join("workspace/logs.json"));

        let files = discover_codely_in(&root);
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|file| file.path == root_chat));
        assert!(files.iter().any(|file| file.path == nested_chat));
        assert!(files.iter().all(|file| file.kind == FileKind::Tree));
    }

    #[test]
    fn funide_discovery_keeps_one_authoritative_body_per_session() {
        let dir = crate::shell::agent_usage::test_support::temp_dir("funide-discovery");
        let root = dir.path().join("funide/sessions");
        let legacy = root.join("workspace-old/shared.json");
        let main = root.join("workspace-new/shared.main.json");
        write(&legacy);
        write(&main);
        write(&root.join("workspace-new/shared.meta.json"));
        write(&root.join("workspace-new/shared.ckpt-0.json"));
        write(&root.join("workspace-new/index.json"));
        write(&root.join("workspace-new/extra.draft.txt"));
        write(&root.join("workspace-new/nested/too-deep.json"));

        let files = discover_funide_in(&root);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, main);
        assert!(files[0].size > std::fs::metadata(&main).unwrap().len());
    }

    #[test]
    fn vendor_environment_roots_are_exclusive_and_product_scoped() {
        let _lock = ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _restore = EnvRestore::capture(&[
            "CLINE_DATA_DIR_SESSIONS",
            "CODELY_CLI_HOME",
            "FUNIDE_DATA_DIR",
            "KIMI_CODE_HOME",
            "KIMI_DATA_DIR",
            "MINIMAX_DATA_DIR",
            "MAVIS_DATA_DIR",
            "MAVIS_PROFILE",
            "PI_AGENT_DIR",
            "PI_CODING_AGENT_DIR",
        ]);
        let dir = crate::shell::agent_usage::test_support::temp_dir("agent-source-roots");

        let cline = dir.path().join("cline-sessions");
        std::fs::create_dir_all(&cline).unwrap();
        std::env::set_var("CLINE_DATA_DIR_SESSIONS", &cline);
        assert_eq!(roots_for("cline"), vec![cline]);

        let codely = dir.path().join("codely");
        std::env::set_var("CODELY_CLI_HOME", &codely);
        assert_eq!(roots_for("codely"), vec![codely.join("tmp")]);

        let funide = dir.path().join("funide");
        std::fs::create_dir_all(funide.join("sessions")).unwrap();
        std::env::set_var("FUNIDE_DATA_DIR", &funide);
        assert_eq!(roots_for("funide"), vec![funide.join("sessions")]);

        let kimi = dir.path().join("kimi");
        let other_kimi = dir.path().join("other-kimi");
        std::fs::create_dir_all(kimi.join("sessions")).unwrap();
        std::fs::create_dir_all(other_kimi.join("sessions")).unwrap();
        std::env::set_var("KIMI_CODE_HOME", &kimi);
        std::env::set_var("KIMI_DATA_DIR", other_kimi.to_string_lossy().to_string());
        assert_eq!(roots_for("kimicode"), vec![kimi.join("sessions")]);

        let minimax = dir.path().join("minimax");
        let mavis = dir.path().join("mavis");
        std::env::set_var("MINIMAX_DATA_DIR", &minimax);
        std::env::set_var("MAVIS_DATA_DIR", &mavis);
        assert_eq!(roots_for("minimaxcode"), vec![minimax.join("v2/sessions")]);

        let pi_sessions = dir.path().join("pi-sessions");
        let pi_config = dir.path().join("pi-config");
        std::env::set_var("PI_AGENT_DIR", &pi_sessions);
        std::env::set_var("PI_CODING_AGENT_DIR", &pi_config);
        assert_eq!(roots_for("pi"), vec![pi_sessions]);
    }

    #[test]
    fn message_log_filters_match_product_file_names() {
        assert_eq!(
            file_kind("kimicode", Path::new("/home/.kimi/sessions/wire.jsonl")),
            Some(FileKind::Tree)
        );
        assert_eq!(
            file_kind("kimicode", Path::new("/home/.kimi/sessions/other.jsonl")),
            None
        );
        assert_eq!(
            file_kind(
                "minimaxcode",
                Path::new("/home/.minimax/v2/sessions/messages.jsonl")
            ),
            Some(FileKind::Tree)
        );
        assert_eq!(
            file_kind(
                "minimaxcode",
                Path::new("/home/.minimax/v2/sessions/other.jsonl")
            ),
            None
        );
        assert_eq!(
            file_kind("cline", Path::new("/sessions/.messages.json")),
            None
        );
    }

    #[test]
    fn agnes_discovery_prefers_its_ledger_then_reads_only_shallow_logs() {
        let _lock = ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _restore = EnvRestore::capture(&["AGNES_PATH_ROOT"]);
        let dir = crate::shell::agent_usage::test_support::temp_dir("agnes-discovery");
        let root = dir.path().join("agnes");
        std::env::set_var("AGNES_PATH_ROOT", &root);

        let ledger = root.join("data/sessions/sessions.db");
        write(&ledger);
        write(&root.join("elsewhere/sessions.db"));
        let files = discover_agnes();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, ledger);
        assert_eq!(files[0].kind, FileKind::Sqlite);

        std::fs::remove_file(&ledger).unwrap();
        let logs = root.join("state/logs/llm");
        let top_level = logs.join("100-request-chat.jsonl");
        let one_level = logs.join("session-a/101-request-embed.jsonl");
        write(&top_level);
        write(&one_level);
        write(&logs.join("session-a/deeper/102-request-chat.jsonl"));
        write(&logs.join("session-a/notes.txt"));
        let files = discover_agnes();
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|file| file.path == top_level));
        assert!(files.iter().any(|file| file.path == one_level));
        assert!(files.iter().all(|file| file.kind == FileKind::Jsonl));
    }

    #[test]
    fn hermes_discovery_reads_only_state_database_from_expanded_home() {
        let _lock = ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _restore = EnvRestore::capture(&["HERMES_HOME", "HERMES_DATA_DIR_SUFFIX"]);
        let dir = crate::shell::agent_usage::test_support::temp_dir("hermes-discovery");
        let root = dir.path().join("hermes");
        std::env::set_var("HERMES_HOME", &root);
        let state = root.join("state.db");
        write(&state);
        std::fs::write(format!("{}-wal", state.display()), b"wal").unwrap();
        write(&root.join("other.db"));
        write(&root.join("nested/state.db"));

        let files = discover_hermes();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, state);
        assert_eq!(files[0].size, std::fs::metadata(&state).unwrap().len() + 3);
    }

    #[test]
    fn catpaw_discovery_reads_both_exact_database_generations() {
        let _lock = ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _restore = EnvRestore::capture(&["CATPAW_DATA_DIR", "CATPAW_MOON_DATA_DIR"]);
        let dir = crate::shell::agent_usage::test_support::temp_dir("catpaw-discovery");
        let legacy_root = dir.path().join("legacy");
        let renamed_root = dir.path().join("renamed");
        std::env::set_var("CATPAW_DATA_DIR", &legacy_root);
        std::env::set_var("CATPAW_MOON_DATA_DIR", &renamed_root);

        let legacy = legacy_root.join("sqliteDB/globalCache.sqlite");
        let renamed = renamed_root.join("catpaw-memory-account.db");
        write(&legacy);
        write(&renamed);
        write(&legacy_root.join("unrelated.db"));
        write(&renamed_root.join("nested/catpaw-memory-nested.db"));
        write(&renamed_root.join("catpaw-memory-account.db-wal"));

        let files = discover_catpaw();
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|file| file.path == legacy));
        assert!(files.iter().any(|file| file.path == renamed));
        assert!(files.iter().all(|file| file.kind == FileKind::Sqlite));
    }

    #[test]
    fn dsh_discovery_deduplicates_mirrored_sessions_by_relative_identity() {
        let _lock = ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _restore = EnvRestore::capture(&["DSH_HOME", "DSH_DESKTOP_HOME"]);
        let dir = crate::shell::agent_usage::test_support::temp_dir("dsh-discovery");
        let home = dir.path().join("cli-home");
        let desktop = dir.path().join("desktop-home");
        std::env::set_var("DSH_HOME", &home);
        std::env::set_var("DSH_DESKTOP_HOME", &desktop);

        let first = home.join("sessions/workspace-a/session-a/session.v3.jsonl.zstd");
        let mirror = desktop.join("harness/sessions/workspace-a/session-a/session.v3.jsonl.zstd");
        let desktop_only =
            desktop.join("harness/sessions/workspace-b/session-b/session.jsonl.zstd");
        write(&first);
        write(&mirror);
        write(&desktop_only);
        write(&home.join("sessions/workspace-c/session-c/session.v5.jsonl.zstd"));
        write(&home.join("sessions/workspace-c/session-c/other.zst"));

        let files = discover_dsh();
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|file| file.path == first));
        assert!(files.iter().any(|file| file.path == desktop_only));
        assert!(!files.iter().any(|file| file.path == mirror));
        assert!(files.iter().all(|file| file.kind == FileKind::Tree));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pi_family_skips_derived_subagent_sessions_only() {
        let derived = Path::new("/home/user/.pi/agent/sessions/subagent-artifacts");
        assert!(is_derived_session_directory("pi", derived));
        assert!(is_derived_session_directory("cola", derived));
        assert!(is_derived_session_directory("omp", derived));
        assert!(!is_derived_session_directory("workbuddy", derived));
        assert!(!is_derived_session_directory(
            "pi",
            Path::new("/home/user/.pi/agent/sessions/main")
        ));
    }

    #[test]
    fn workbuddy_sources_are_limited_to_projects_jsonl() {
        let directory = crate::shell::agent_usage::test_support::temp_dir("agent-source-registry");
        let projects = directory.path().join("projects");
        let session = projects.join("workspace/session");
        std::fs::create_dir_all(session.join("subagents")).unwrap();
        std::fs::write(session.join("session.jsonl"), b"{}\n").unwrap();
        std::fs::write(session.join("subagents/agent-a.jsonl"), b"{}\n").unwrap();
        std::fs::write(session.join(".file-rollback.ndjson"), b"{}\n").unwrap();
        std::fs::write(directory.path().join("unrelated.jsonl"), b"{}\n").unwrap();
        std::fs::write(directory.path().join("workbuddy.db"), b"not a transcript").unwrap();

        let files = discover_workbuddy_projects(&projects);
        assert_eq!(files.len(), 2);
        assert!(files.iter().all(|file| file.kind == FileKind::Jsonl));
        assert!(files.iter().all(|file| file.path.starts_with(&projects)));
    }
}
