//! One-shot cleanup for data left behind by the removed Tunnel and Tailscale features.
//!
//! Older builds could download cloudflared/tailscale binaries, keep daemon state under the
//! data directory, and leave background processes running. Those features no longer exist,
//! so startup removes their processes and on-disk artifacts before the gateway starts.

use std::path::{Path, PathBuf};

use tauri::AppHandle;

/// Runs the legacy cleanup. Failures are logged by the caller and never block startup.
pub fn run(app: &AppHandle) -> Result<(), String> {
    let data_dir = crate::gateway::resolve_data_dir(app)?;
    cleanup_data_dir(&data_dir);
    Ok(())
}

fn cleanup_data_dir(data_dir: &Path) {
    // Always check for stale daemons: a crashed cleanup may have removed the
    // binaries while leaving the old process running.
    kill_matching_processes(data_dir);

    let has_artifacts = legacy_paths(data_dir)
        .iter()
        .any(|path| path.exists());
    if !has_artifacts {
        return;
    }

    log::info!("检测到旧版 Tunnel/Tailscale 残留，开始清理：{}", data_dir.display());
    remove_legacy_files(data_dir);
    log::info!("旧版 Tunnel/Tailscale 残留清理完成");
}

fn legacy_paths(data_dir: &Path) -> [PathBuf; 4] {
    [
        data_dir.join("tunnel"),
        data_dir.join("tailscale"),
        data_dir.join("bin").join("cloudflared"),
        data_dir.join("bin").join(if cfg!(windows) { "tailscale.exe" } else { "tailscale" }),
    ]
}

fn remove_legacy_files(data_dir: &Path) {
    for dir in [data_dir.join("tunnel"), data_dir.join("tailscale")] {
        if dir.exists() {
            if let Err(e) = std::fs::remove_dir_all(&dir) {
                log::warn!("删除旧版目录 {} 失败：{e}", dir.display());
            } else {
                log::info!("已删除旧版目录 {}", dir.display());
            }
        }
    }

    for file in [
        data_dir.join("bin").join("cloudflared"),
        data_dir.join("bin").join("cloudflared.exe"),
        data_dir.join("bin").join("tailscale"),
        data_dir.join("bin").join("tailscale.exe"),
    ] {
        if file.exists() {
            if let Err(e) = std::fs::remove_file(&file) {
                log::warn!("删除旧版二进制 {} 失败：{e}", file.display());
            } else {
                log::info!("已删除旧版二进制 {}", file.display());
            }
        }
    }
}

/// Kills only processes whose command line identifies them as the app-managed daemons.
fn kill_matching_processes(data_dir: &Path) {
    let data_dir = data_dir.to_string_lossy();
    let mut victims = process_list()
        .into_iter()
        .filter(|(pid, command)| *pid != std::process::id() && is_legacy_process(command, &data_dir))
        .map(|(pid, _)| pid)
        .collect::<Vec<_>>();
    victims.sort_unstable();
    victims.dedup();

    for pid in &victims {
        log::info!("终止旧版 Tunnel/Tailscale 进程 pid={pid}");
        crate::gateway::kill_process_tree(*pid);
    }
}

fn is_legacy_process(command: &str, data_dir: &str) -> bool {
    let lower = command.to_lowercase();
    let data_dir_lower = data_dir.to_lowercase();
    if lower.contains("cloudflared") && lower.contains(&data_dir_lower) {
        return true;
    }
    if lower.contains("tailscaled") && lower.contains(&data_dir_lower) {
        return true;
    }
    lower.contains("tailscale") && lower.contains(&data_dir_lower) && lower.contains("tailscale.sock")
}

#[cfg(unix)]
fn process_list() -> Vec<(u32, String)> {
    let Ok(output) = std::process::Command::new("ps").args(["-axo", "pid=,command="]).output() else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .filter_map(|line| {
            let mut parts = line.trim_start().splitn(2, char::is_whitespace);
            let pid = parts.next()?.parse::<u32>().ok()?;
            let command = parts.next().unwrap_or("").to_string();
            Some((pid, command))
        })
        .collect()
}

#[cfg(windows)]
fn process_list() -> Vec<(u32, String)> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let script = "$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe' OR Name='tailscaled.exe' OR Name='tailscale.exe'\" | ForEach-Object { Write-Output (\"$($_.ProcessId)`t$($_.ExecutablePath)`t$($_.CommandLine)\") }";
    let Ok(output) = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let pid = parts.next()?.trim().parse::<u32>().ok()?;
            let exe = parts.next().unwrap_or("");
            let cmd = parts.next().unwrap_or("");
            Some((pid, format!("{exe} {cmd}")))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_legacy_directories_and_binaries() {
        let root = std::env::temp_dir().join(format!("orlaya-legacy-cleanup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("tunnel")).unwrap();
        std::fs::create_dir_all(root.join("tailscale")).unwrap();
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::fs::write(root.join("tunnel").join("state.json"), "{}").unwrap();
        std::fs::write(root.join("tailscale").join("tailscaled.sock"), "").unwrap();
        std::fs::write(root.join("bin").join("cloudflared"), "").unwrap();
        std::fs::write(root.join("bin").join("tailscale"), "").unwrap();

        remove_legacy_files(&root);

        assert!(!root.join("tunnel").exists());
        assert!(!root.join("tailscale").exists());
        assert!(!root.join("bin").join("cloudflared").exists());
        assert!(!root.join("bin").join("tailscale").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_process_match_requires_app_data_path() {
        let data = "/Users/test/.orlaya";
        assert!(is_legacy_process("/Users/test/.orlaya/bin/cloudflared tunnel run", data));
        assert!(is_legacy_process("/Users/test/.orlaya/bin/tailscale tailscaled --socket=/Users/test/.orlaya/tailscale/tailscaled.sock", data));
        assert!(!is_legacy_process("/usr/local/bin/cloudflared tunnel run", data));
        assert!(!is_legacy_process("/Applications/Tailscale.app/Contents/MacOS/Tailscale", data));
    }
}
