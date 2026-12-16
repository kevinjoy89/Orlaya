use std::collections::{BTreeSet, HashSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::source_registry::{FileKind, SourceFile};
use rusqlite::{Connection, OpenFlags};

pub(super) fn discover(tool: &str) -> Vec<SourceFile> {
    discover_in(tool, roots_for(tool))
}

fn discover_in(tool: &str, roots: Vec<PathBuf>) -> Vec<SourceFile> {
    let mut paths = BTreeSet::new();

    for root in roots {
        match tool {
            "opencode" => add_if_present(&mut paths, root.join("opencode.db")),
            "mimocode" => add_if_present(&mut paths, root.join("mimocode.db")),
            "crow5" => add_databases(&mut paths, &root),
            "opendesign" => add_session_databases(&mut paths, &root),
            _ => return Vec::new(),
        }
    }

    paths
        .into_iter()
        .filter_map(|path| source_file(path))
        .collect()
}

fn roots_for(tool: &str) -> Vec<PathBuf> {
    let Some((env_name, product_dir)) = product_root(tool) else {
        return Vec::new();
    };
    if let Some(value) = std::env::var_os(env_name) {
        let mut seen = HashSet::new();
        return split_roots(&value)
            .into_iter()
            .filter(|path| path.is_dir() && seen.insert(path.clone()))
            .collect();
    }

    let mut roots = Vec::new();
    let mut seen = HashSet::new();
    if tool == "opendesign" {
        if let Some(home) = dirs::home_dir() {
            let path = home.join(".amr").join("opencode-sessions");
            if seen.insert(path.clone()) {
                roots.push(path);
            }
        }
    } else {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from) {
            if xdg.is_absolute() {
                let path = xdg.join(product_dir);
                if seen.insert(path.clone()) {
                    roots.push(path);
                }
            }
        }
        if let Some(home) = dirs::home_dir() {
            let path = home.join(".local").join("share").join(product_dir);
            if seen.insert(path.clone()) {
                roots.push(path);
            }
        }
        if tool == "crow5" {
            if let Some(data) = dirs::data_dir() {
                let path = data.join("com.crow5.desktop").join("crow5");
                if seen.insert(path.clone()) {
                    roots.push(path);
                }
            }
        }
    }
    roots.into_iter().filter(|path| path.is_dir()).collect()
}

fn product_root(tool: &str) -> Option<(&'static str, &'static str)> {
    match tool {
        "opencode" => Some(("OPENCODE_DATA_DIR", "opencode")),
        "crow5" => Some(("CROW5_DATA_DIR", "crow5")),
        "mimocode" => Some(("MIMOCODE_DATA_DIR", "mimocode")),
        "opendesign" => Some(("OPEN_DESIGN_DATA_DIR", "")),
        _ => None,
    }
}

fn split_roots(value: &OsStr) -> Vec<PathBuf> {
    value
        .to_string_lossy()
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .collect()
}

fn add_if_present(paths: &mut BTreeSet<PathBuf>, path: PathBuf) {
    if path.is_file() && is_usage_database(&path) {
        paths.insert(path);
    }
}

fn add_databases(paths: &mut BTreeSet<PathBuf>, directory: &Path) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_file() && path.extension() == Some(OsStr::new("db")) && is_usage_database(&path)
        {
            paths.insert(path);
        }
    }
}

fn add_session_databases(paths: &mut BTreeSet<PathBuf>, root: &Path) {
    let Ok(sessions) = std::fs::read_dir(root) else {
        return;
    };
    for entry in sessions.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if !kind.is_dir() {
            continue;
        }
        add_databases(paths, &entry.path().join("data").join("opencode"));
    }
}

fn is_usage_database(path: &Path) -> bool {
    let Ok(connection) = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return false;
    };
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('message', 'session_message'))",
            [],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false)
}

fn source_file(path: PathBuf) -> Option<SourceFile> {
    let metadata = std::fs::metadata(&path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0);
    Some(
        SourceFile {
            path,
            kind: FileKind::Sqlite,
            size: metadata.len(),
            mtime_ms,
        }
        .with_wal_activity(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn product_layouts_select_only_their_usage_stores() {
        let root = crate::shell::agent_usage::test_support::temp_dir("opencode-layouts");
        let make_db = |name: &str, table: &str| {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            Connection::open(&path)
                .unwrap()
                .execute_batch(&format!("CREATE TABLE {table}(id TEXT)"))
                .unwrap();
            path
        };
        let opencode = make_db("opencode.db", "message");
        let mimo = make_db("mimocode.db", "session_message");
        let crow = make_db("history.db", "message");
        let design = make_db("sandbox/data/opencode/runtime.db", "session_message");
        make_db("sandbox/other.db", "message");
        make_db("settings.db", "settings");
        for (tool, mut expected) in [
            ("opencode", vec![opencode.clone()]),
            ("mimocode", vec![mimo.clone()]),
            ("crow5", vec![crow, mimo, opencode]),
            ("opendesign", vec![design]),
        ] {
            expected.sort();
            let paths: Vec<_> = discover_in(tool, vec![root.path().to_owned()])
                .into_iter()
                .map(|file| file.path)
                .collect();
            assert_eq!(paths, expected, "{tool}");
        }
    }
}
