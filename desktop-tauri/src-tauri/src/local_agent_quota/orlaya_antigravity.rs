use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const SUMMARY_PATH: &str = "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary";
const MAX_SERVERS: usize = 4;
const MAX_PORTS_PER_SERVER: usize = 4;

#[derive(Clone, Copy, PartialEq, Eq)]
enum ServerKind {
    Desktop,
    Ide,
    Cli,
}

struct LanguageServer {
    csrf: Option<String>,
    ports: Vec<u16>,
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    let want_ide = tool == "antigravity_ide";
    let daemon_dir = dirs::home_dir().map(|home| home.join(".gemini/antigravity/daemon"));
    let servers = process_list()
        .into_iter()
        .filter_map(|(pid, command)| {
            let kind = classify(&command)?;
            let matches = if want_ide {
                kind == ServerKind::Ide
            } else {
                matches!(kind, ServerKind::Desktop | ServerKind::Cli)
            };
            if !matches {
                return None;
            }
            let ports = listening_ports(pid);
            let csrf = flag_value(&command, "--csrf_token").or_else(|| {
                if kind != ServerKind::Desktop {
                    return None;
                }
                discovery_csrf(daemon_dir.as_deref()?, pid, &ports)
            });
            if kind != ServerKind::Cli && csrf.is_none() {
                return None;
            }
            Some(LanguageServer { csrf, ports })
        })
        .take(MAX_SERVERS)
        .collect::<Vec<_>>();

    let client = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(2))
        .timeout_read(Duration::from_secs(4))
        .build();
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    for server in servers {
        for port in server.ports.iter().copied().take(MAX_PORTS_PER_SERVER) {
            for scheme in ["http", "https"] {
                let Some(body) = quota_summary(&client, &server, port, scheme) else {
                    continue;
                };
                for row in samples_from(&body) {
                    let identity = row
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .or_else(|| {
                            Some(format!(
                                "{}:{}",
                                row.get("label")?.as_str()?,
                                row.get("window_minutes")?.as_i64()?
                            ))
                        });
                    if identity
                        .as_ref()
                        .is_some_and(|key| seen.insert(key.clone()))
                    {
                        rows.push(row);
                    }
                }
                if !rows.is_empty() {
                    return rows;
                }
            }
        }
    }
    if want_ide {
        return rows;
    }
    cli_quota().unwrap_or_default()
}

pub(super) fn agy_path() -> Option<PathBuf> {
    let name = if cfg!(windows) { "agy.exe" } else { "agy" };
    let home_bin = dirs::home_dir().map(|home| home.join(".local").join("bin"));
    let search_path = std::env::var_os("PATH");
    home_bin
        .into_iter()
        .chain(search_path.iter().flat_map(std::env::split_paths))
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|path| path.is_file())
}

fn cli_quota() -> Option<Vec<Value>> {
    run_usage(&["usage", "--json"]).or_else(|| {
        run_usage(&["-p", "/usage", "--output-format", "json"])
    })
}

fn run_usage(args: &[&str]) -> Option<Vec<Value>> {
    const MAX_OUTPUT: u64 = 256 * 1024;
    // Use a file so a full stdout pipe cannot stall the child before it exits
    let mut output = tempfile::tempfile().ok()?;
    let mut child = Command::new(agy_path()?)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::from(output.try_clone().ok()?))
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if Instant::now() < deadline && output.metadata().is_ok_and(|m| m.len() <= MAX_OUTPUT) => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    output.seek(SeekFrom::Start(0)).ok()?;
    let mut bytes = Vec::new();
    output.take(MAX_OUTPUT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_OUTPUT {
        return None;
    }
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    if args.first() == Some(&"-p") && value.pointer("/command/name")?.as_str()? != "usage" {
        return None;
    }
    let rows = samples_from(&value);
    (!rows.is_empty()).then_some(rows)
}

fn discovery_csrf(directory: &Path, pid: u32, ports: &[u16]) -> Option<String> {
    ports.iter().find_map(|port| {
        let path = directory.join(format!("hub_{port}.json"));
        if std::fs::metadata(&path).ok()?.len() > 65_536 {
            return None;
        }
        let value: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        discovery_token(&value, pid, *port)
    })
}

fn discovery_token(value: &Value, pid: u32, port: u16) -> Option<String> {
    if value.get("pid")?.as_u64()? != u64::from(pid)
        || value.get("httpPort")?.as_u64()? != u64::from(port)
    {
        return None;
    }
    value
        .get("csrfToken")?
        .as_str()
        .filter(|token| !token.is_empty() && !token.bytes().any(|byte| byte.is_ascii_control()))
        .map(str::to_owned)
}

fn classify(command: &str) -> Option<ServerKind> {
    let lower = command.to_ascii_lowercase();
    if !lower.contains("language_server") && !lower.contains("language-server") {
        return None;
    }
    if lower.contains("antigravity-ide")
        || lower.contains("antigravity ide")
        || lower.contains("--subclient_type ide")
    {
        Some(ServerKind::Ide)
    } else if lower.contains("agy language-server")
        || lower.contains("/agy ")
        || lower.starts_with("agy ")
    {
        Some(ServerKind::Cli)
    } else if lower.contains("antigravity") || lower.contains("--override_ide_name antigravity") {
        Some(ServerKind::Desktop)
    } else {
        None
    }
}

fn flag_value(command: &str, flag: &str) -> Option<String> {
    let prefix = format!("{flag}=");
    let args = command.split_whitespace().collect::<Vec<_>>();
    args.iter().enumerate().find_map(|(index, arg)| {
        if *arg == flag {
            return args
                .get(index + 1)
                .map(|value| value.trim_matches(['"', '\'']).to_owned())
                .filter(|value| {
                    !value.is_empty() && !value.bytes().any(|byte| byte.is_ascii_control())
                });
        }
        arg.strip_prefix(&prefix)
            .map(|value| value.trim_matches(['"', '\'']).to_owned())
            .filter(|value| !value.is_empty() && !value.bytes().any(|byte| byte.is_ascii_control()))
    })
}

#[cfg(unix)]
fn process_list() -> Vec<(u32, String)> {
    let Ok(output) = Command::new("ps").args(["-axo", "pid=,command="]).output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.trim_start().splitn(2, char::is_whitespace);
            Some((fields.next()?.parse().ok()?, fields.next()?.to_owned()))
        })
        .collect()
}

#[cfg(windows)]
fn process_list() -> Vec<(u32, String)> {
    let script = "Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()
        .or_else(|_| {
            Command::new("pwsh.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", script])
                .output()
        });
    let Ok(output) = output else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_slice::<Value>(&output.stdout) else {
        return Vec::new();
    };
    let rows = match value {
        Value::Array(rows) => rows,
        Value::Object(_) => vec![value],
        _ => return Vec::new(),
    };
    rows.into_iter()
        .filter_map(|row| {
            Some((
                row.get("ProcessId")?.as_u64()? as u32,
                row.get("CommandLine")?.as_str()?.to_owned(),
            ))
        })
        .collect()
}

#[cfg(not(any(unix, windows)))]
fn process_list() -> Vec<(u32, String)> {
    Vec::new()
}

#[cfg(unix)]
fn listening_ports(pid: u32) -> Vec<u16> {
    let Ok(output) = Command::new("lsof")
        .args([
            "-a",
            "-p",
            &pid.to_string(),
            "-iTCP",
            "-sTCP:LISTEN",
            "-P",
            "-n",
        ])
        .output()
    else {
        return Vec::new();
    };
    let mut ports = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some(port) = line
            .split_whitespace()
            .filter_map(loopback_port)
            .find(|port| !ports.contains(port))
        else {
            continue;
        };
        ports.push(port);
    }
    ports
}

#[cfg(windows)]
fn listening_ports(pid: u32) -> Vec<u16> {
    let Ok(output) = Command::new("netstat.exe")
        .args(["-ano", "-p", "tcp"])
        .output()
    else {
        return Vec::new();
    };
    let mut ports = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        if fields.len() < 5
            || fields[0].eq_ignore_ascii_case("TCP") == false
            || !fields[3].eq_ignore_ascii_case("LISTENING")
            || fields[4].parse::<u32>().ok() != Some(pid)
        {
            continue;
        }
        if let Some(port) = loopback_port(fields[1]) {
            if !ports.contains(&port) {
                ports.push(port);
            }
        }
    }
    ports
}

#[cfg(not(any(unix, windows)))]
fn listening_ports(_pid: u32) -> Vec<u16> {
    Vec::new()
}

fn loopback_port(value: &str) -> Option<u16> {
    let address = value.split("->").next()?;
    if !(address.starts_with("127.0.0.1:")
        || address.starts_with("localhost:")
        || address.starts_with("[::1]:"))
    {
        return None;
    }
    address.rsplit_once(':')?.1.parse().ok()
}

fn quota_summary(
    client: &ureq::Agent,
    server: &LanguageServer,
    port: u16,
    scheme: &str,
) -> Option<Value> {
    let url = format!("{scheme}://127.0.0.1:{port}{SUMMARY_PATH}");
    let mut request = client
        .post(&url)
        .set("Content-Type", "application/json")
        .set("Accept", "application/json");
    if let Some(csrf) = server.csrf.as_deref() {
        request = request.set("X-Codeium-Csrf-Token", csrf);
    }
    request
        .send_json(json!({ "forceRefresh": true }))
        .ok()?
        .into_json()
        .ok()
}

fn samples_from(value: &Value) -> Vec<Value> {
    let Some(groups) = [
        "/response/groups", "/command/data/groups", "/groups",
        "/quotaSummary/groups", "/response/quotaSummary/groups", "/quota_summary/groups",
    ]
    .iter()
    .filter_map(|path| value.pointer(path)?.as_array())
    .find(|groups| !groups.is_empty())
    else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    for (group_index, group) in groups.iter().filter_map(Value::as_object).enumerate() {
        let group_name = string_field(group, &["displayName", "name"]).unwrap_or("Antigravity");
        let Some(buckets) = group.get("buckets").and_then(Value::as_array) else {
            continue;
        };
        for bucket in buckets.iter().filter_map(Value::as_object) {
            if bucket.get("disabled").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let Some(remaining) =
                number_field(bucket, &["remainingFraction", "remaining_fraction"])
            else {
                continue;
            };
            if !(0.0..=1.0).contains(&remaining) {
                continue;
            }
            let window = string_field(bucket, &["window"]).unwrap_or("");
            let minutes = match window.to_ascii_lowercase().as_str() {
                "5h" | "daily" => 300,
                "weekly" => 10_080,
                _ => 0,
            };
            let bucket_name = string_field(bucket, &["displayName", "name"]);
            let label = match bucket_name {
                Some(name) if !name.is_empty() => format!("{} · {name}", short_group(group_name)),
                _ => format!("{} · {window}", short_group(group_name)),
            };
            let reset = bucket
                .get("resetTime")
                .or_else(|| bucket.get("reset_time"))
                .and_then(timestamp_ms)
                .unwrap_or(0);
            let id = string_field(bucket, &["bucketId", "bucket_id", "id"])
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{}-{window}", short_group(group_name)));
            rows.push((
                group_index,
                json!({
                    "used_percent": (1.0 - remaining) * 100.0,
                    "window_minutes": minutes,
                    "resets_at_ms": reset,
                    "label": label,
                    "id": id
                }),
            ));
        }
    }
    // Keep each group's windows adjacent so a model family shares one layout row
    rows.sort_by_key(|(group_index, row)| {
        (
            *group_index,
            row.get("window_minutes")
                .and_then(Value::as_i64)
                .unwrap_or(0),
        )
    });
    rows.into_iter().map(|(_, row)| row).collect()
}

fn string_field<'a>(object: &'a serde_json::Map<String, Value>, names: &[&str]) -> Option<&'a str> {
    names
        .iter()
        .find_map(|name| object.get(*name).and_then(Value::as_str))
}

fn number_field(object: &serde_json::Map<String, Value>, names: &[&str]) -> Option<f64> {
    names.iter().find_map(|name| {
        object
            .get(*name)
            .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
            .filter(|number| number.is_finite())
    })
}

fn timestamp_ms(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
        .or_else(|| {
            value
                .as_str()
                .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                .map(|value| value.timestamp_millis())
        })
}

fn short_group(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.contains("gemini") {
        "Gemini".to_owned()
    } else if lower.contains("claude") && lower.contains("gpt") {
        "Claude/GPT".to_owned()
    } else {
        name.split_whitespace().next().unwrap_or(name).to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Requires a running, signed-in Antigravity desktop client"]
    fn live_hub_quota() {
        let rows = fetch("antigravity");
        assert!(!rows.is_empty(), "Expected local Antigravity quota samples");
        assert!(rows.iter().all(|row| row["used_percent"]
            .as_f64()
            .is_some_and(|used| (0.0..=100.0).contains(&used))));
    }

    #[test]
    fn reads_hub_discovery_for_the_listening_process() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(
            directory.path().join("hub_54321.json"),
            json!({"pid": 123, "httpPort": 54321, "csrfToken": "test-token"}).to_string(),
        )
        .unwrap();
        assert_eq!(
            discovery_csrf(directory.path(), 123, &[54320, 54321]).as_deref(),
            Some("test-token")
        );
        assert!(discovery_csrf(directory.path(), 124, &[54321]).is_none());
        assert!(discovery_csrf(directory.path(), 123, &[54320]).is_none());
    }

    #[test]
    fn rejects_mismatched_ports_and_invalid_tokens() {
        for value in [
            json!({"pid": 123, "httpPort": 54322, "csrfToken": "test-token"}),
            json!({"pid": 123, "httpPort": 54321, "csrfToken": ""}),
            json!({"pid": 123, "httpPort": 54321, "csrfToken": "bad\nheader"}),
            json!({"pid": 123, "httpPort": 54321}),
        ] {
            assert!(discovery_token(&value, 123, 54321).is_none());
        }
    }

    #[test]
    fn parses_nested_summary_and_zero_balance() {
        let data = json!({"groups": [{"name": "Gemini", "buckets": [
            {"window": "WEEKLY", "remaining_fraction": "0"},
            {"window": "5h", "remainingFraction": "invalid"}
        ]}]});
        for value in [data.clone(), json!({"response": {"quotaSummary": data}})] {
            let rows = samples_from(&value);
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0]["used_percent"], 100.0);
            assert_eq!(rows[0]["window_minutes"], 10080);
        }
    }

    #[test]
    fn parses_agy_usage_envelope() {
        let rows = samples_from(&json!({
            "response": "Account quota",
            "command": {"name": "usage", "data": {"groups": [{
                "name": "Gemini",
                "buckets": [{"id": "daily", "name": "Five Hour Limit Remaining",
                    "window": "5h", "remaining_fraction": 0.75,
                    "reset_time": "2026-12-04T12:00:00Z"}]
            }]}}
        }));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["used_percent"], 25.0);
        assert_eq!(rows[0]["resets_at_ms"], 1796385600000_i64);
    }

    #[test]
    fn parses_hub_quota_into_remaining_percentages() {
        let rows = samples_from(&json!({"response": {"groups": [{
            "displayName": "Gemini Models",
            "buckets": [
                {"bucketId": "session", "window": "5h", "remainingFraction": 0.6,
                 "resetTime": "2026-12-04T12:00:00Z"},
                {"bucketId": "weekly", "window": "weekly", "remainingFraction": 0.4},
                {"bucketId": "disabled", "disabled": true, "remainingFraction": 1}
            ]
        }]}}));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["used_percent"], 40.0);
        assert_eq!(rows[0]["window_minutes"], 300);
        assert_eq!(rows[0]["resets_at_ms"], 1796385600000_i64);
        assert_eq!(rows[1]["used_percent"], 60.0);
        assert_eq!(rows[1]["window_minutes"], 10080);
    }

    #[test]
    fn keeps_model_families_adjacent_for_row_layout() {
        let rows = samples_from(&json!({"response": {"groups": [
            {"displayName": "Gemini", "buckets": [
                {"window": "weekly", "remainingFraction": 0.4},
                {"window": "5h", "remainingFraction": 0.5}
            ]},
            {"displayName": "Claude/GPT", "buckets": [
                {"window": "weekly", "remainingFraction": 1.0},
                {"window": "5h", "remainingFraction": 1.0}
            ]}
        ]}}));
        let labels: Vec<&str> = rows.iter().filter_map(|row| row["label"].as_str()).collect();
        assert_eq!(
            labels,
            [
                "Gemini · 5h",
                "Gemini · weekly",
                "Claude/GPT · 5h",
                "Claude/GPT · weekly"
            ]
        );
    }
}
