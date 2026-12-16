//! Proxy-aware HTTP agent construction shared by the local agent quota probes
//!
//! The probes talk to overseas providers, so they must honour the proxy the
//! desktop is configured to use. ureq does not read the operating system proxy
//! settings on its own, which left every probe on a direct connection and made
//! them time out behind a system proxy

use std::process::Command;

use ureq::{AgentBuilder, Proxy};

/// Environment variables consulted for an explicit proxy, in priority order
const PROXY_ENV_VARS: &[&str] = &[
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
];

/// Builds an agent builder that routes requests through the detected proxy
///
/// Candidates are tried in order so an unsupported SOCKS entry never forces the
/// probe back to a direct connection when a usable system proxy exists
///
/// @return ureq agent builder carrying the detected proxy when one is available
pub(super) fn builder() -> AgentBuilder {
    for raw in proxy_candidates() {
        if let Some(url) = normalize_proxy_url(&raw) {
            if let Ok(proxy) = Proxy::new(&url) {
                return AgentBuilder::new().proxy(proxy);
            }
        }
    }
    AgentBuilder::new()
}

/// Builds an agent builder for one target, keeping local endpoints direct
///
/// Some probes talk to a client running on this machine, so those requests must
/// never be routed through the proxy even when one is configured
///
/// @param url target endpoint the agent will request
/// @return ureq agent builder configured for the target
pub(super) fn builder_for(url: &str) -> AgentBuilder {
    if is_local_endpoint(url) {
        AgentBuilder::new()
    } else {
        builder()
    }
}

/// Collects every configured proxy candidate, environment variables first
///
/// @return raw proxy values in priority order
fn proxy_candidates() -> Vec<String> {
    let mut candidates: Vec<String> = PROXY_ENV_VARS
        .iter()
        .filter_map(|name| std::env::var(name).ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect();
    if let Some(system) = proxy_from_system() {
        candidates.push(system);
    }
    candidates
}

/// Extracts the host portion of an absolute URL
///
/// @param url absolute URL such as `http://127.0.0.1:20128/path`
/// @return host without userinfo, port or brackets
fn url_host(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let host = authority.rsplit_once('@').map(|(_, host)| host).unwrap_or(authority);
    if let Some(stripped) = host.strip_prefix('[') {
        return stripped.split_once(']').map(|(host, _)| host);
    }
    Some(host.rsplit_once(':').map(|(host, _)| host).unwrap_or(host))
}

/// Reports whether a host belongs to this machine or a private network
///
/// @param host host portion of a URL
/// @return true when the address cannot be a public provider endpoint
fn is_private_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host == "0.0.0.0" || host == "::1" {
        return true;
    }
    if host.ends_with(".local") {
        return true;
    }
    let octets: Vec<u8> = host
        .split('.')
        .map_while(|part| part.parse::<u8>().ok())
        .collect();
    if octets.len() != 4 {
        return false;
    }
    match octets.as_slice() {
        [127, ..] => true,
        [10, ..] => true,
        [192, 168, ..] => true,
        [172, second, ..] if (16..=31).contains(second) => true,
        [169, 254, ..] => true,
        _ => false,
    }
}

/// Reports whether a URL targets the local machine or a private network
///
/// @param url absolute URL to inspect
/// @return true when requests should bypass the proxy
fn is_local_endpoint(url: &str) -> bool {
    url_host(url).is_some_and(is_private_host)
}

/// Adds an HTTP scheme to a bare host:port proxy value
///
/// @param raw proxy value from the environment or the system settings
/// @return proxy URL using the HTTP scheme when none was supplied
fn normalize_proxy_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if raw.contains("://") {
        Some(raw.to_string())
    } else {
        Some(format!("http://{raw}"))
    }
}

/// Reads a `Key : Value` pair from `scutil --proxy` output
///
/// @param text complete scutil output
/// @param key dictionary key to look up
/// @return trimmed value when the key exists
fn scutil_value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        (name.trim() == key).then(|| value.trim())
    })
}

/// Parses `scutil --proxy` output into an HTTP proxy URL, preferring HTTPS
///
/// The system proxy client accepts plain HTTP CONNECT on the same port, so both
/// entries are represented as an `http://` URL
///
/// @param text complete scutil output
/// @return proxy URL when an HTTP or HTTPS proxy is enabled
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn parse_scutil_proxy(text: &str) -> Option<String> {
    for (enable_key, host_key, port_key) in [
        ("HTTPSEnable", "HTTPSProxy", "HTTPSPort"),
        ("HTTPEnable", "HTTPProxy", "HTTPPort"),
    ] {
        if scutil_value(text, enable_key) != Some("1") {
            continue;
        }
        let host = scutil_value(text, host_key).filter(|host| !host.is_empty())?;
        let port = scutil_value(text, port_key)?.parse::<u16>().ok()?;
        return Some(format!("http://{host}:{port}"));
    }
    None
}

/// Reads a value from `reg query` output lines such as `ProxyEnable REG_DWORD 0x1`
///
/// @param text complete reg output
/// @param key value name to look up
/// @return trimmed value when the name exists
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn reg_value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let name = parts.next()?;
        if name != key {
            return None;
        }
        parts.last().map(str::trim).filter(|value| !value.is_empty())
    })
}

/// Picks the HTTPS or HTTP entry from a Windows proxy server list
///
/// @param server `ProxyServer` value such as `http=host:port;https=host:port`
/// @return selected host:port entry
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn select_windows_proxy_server(server: &str) -> Option<String> {
    let entries: Vec<&str> = server.split(';').map(str::trim).filter(|e| !e.is_empty()).collect();
    for prefix in ["https=", "http="] {
        if let Some(entry) = entries
            .iter()
            .find_map(|entry| entry.strip_prefix(prefix))
        {
            return Some(entry.trim().to_string());
        }
    }
    entries
        .iter()
        .find(|entry| !entry.contains('='))
        .map(|entry| entry.to_string())
}

/// Parses Windows internet settings into an HTTP proxy URL
///
/// @param text complete reg query output for the Internet Settings key
/// @return proxy URL when the system proxy is enabled
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn parse_windows_proxy(text: &str) -> Option<String> {
    let enabled = reg_value(text, "ProxyEnable")?;
    if enabled != "0x1" && enabled != "1" {
        return None;
    }
    let server = reg_value(text, "ProxyServer")?;
    select_windows_proxy_server(server)
}

/// Reads the macOS system proxy from `scutil --proxy`
///
/// @return proxy URL when the system proxy is enabled
#[cfg(target_os = "macos")]
fn proxy_from_system() -> Option<String> {
    let output = Command::new("scutil").arg("--proxy").output().ok()?;
    if !output.status.success() {
        return None;
    }
    parse_scutil_proxy(&String::from_utf8_lossy(&output.stdout))
}

/// Reads the Windows system proxy from the Internet Settings registry key
///
/// @return proxy URL when the system proxy is enabled
#[cfg(target_os = "windows")]
fn proxy_from_system() -> Option<String> {
    let output = Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_windows_proxy(&String::from_utf8_lossy(&output.stdout))
}

/// Platforms without a supported system proxy source fall back to the environment
///
/// @return always None
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn proxy_from_system() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_bare_host_and_port() {
        assert_eq!(
            normalize_proxy_url("127.0.0.1:7688").as_deref(),
            Some("http://127.0.0.1:7688")
        );
        assert_eq!(
            normalize_proxy_url("http://127.0.0.1:7688").as_deref(),
            Some("http://127.0.0.1:7688")
        );
        assert_eq!(normalize_proxy_url("   "), None);
    }

    #[test]
    fn parses_scutil_https_proxy_first() {
        let text = r#"<dictionary> {
  ExceptionsList : <array> {
    0 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7688
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 0
}"#;
        assert_eq!(
            parse_scutil_proxy(text).as_deref(),
            Some("http://127.0.0.1:7688")
        );
    }

    #[test]
    fn parses_scutil_http_proxy_when_https_is_disabled() {
        let text = r#"<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : proxy.local
  HTTPSEnable : 0
}"#;
        assert_eq!(
            parse_scutil_proxy(text).as_deref(),
            Some("http://proxy.local:7890")
        );
    }

    #[test]
    fn ignores_scutil_output_without_enabled_proxy() {
        let text = r#"<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 1
  SOCKSPort : 7688
  SOCKSProxy : 127.0.0.1
}"#;
        assert_eq!(parse_scutil_proxy(text), None);
    }

    #[test]
    fn ignores_scutil_proxy_without_port() {
        let text = r#"<dictionary> {
  HTTPSEnable : 1
  HTTPSProxy : 127.0.0.1
}"#;
        assert_eq!(parse_scutil_proxy(text), None);
    }

    #[test]
    fn parses_windows_proxy_list() {
        let text = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7890\r\n";
        assert_eq!(
            parse_windows_proxy(text).as_deref(),
            Some("127.0.0.1:7890")
        );
    }

    #[test]
    fn ignores_disabled_windows_proxy() {
        let text = "\r\n    ProxyEnable    REG_DWORD    0x0\r\n    ProxyServer    REG_SZ    http=127.0.0.1:7890\r\n";
        assert_eq!(parse_windows_proxy(text), None);
    }

    #[test]
    fn extracts_hosts_from_absolute_urls() {
        assert_eq!(url_host("https://chatgpt.com/backend-api/wham/usage"), Some("chatgpt.com"));
        assert_eq!(url_host("http://127.0.0.1:20128/v1?x=1"), Some("127.0.0.1"));
        assert_eq!(url_host("http://[::1]:8080/path"), Some("::1"));
        assert_eq!(url_host("http://user:pass@example.test:8080/p"), Some("example.test"));
        assert_eq!(url_host("not a url"), None);
    }

    #[test]
    fn classifies_private_and_local_hosts() {
        for host in [
            "localhost",
            "app.localhost",
            "0.0.0.0",
            "::1",
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.9",
            "172.16.0.1",
            "172.31.255.254",
            "169.254.10.1",
            "printer.local",
        ] {
            assert!(is_private_host(host), "{host} should be private");
        }
        for host in ["chatgpt.com", "api.github.com", "172.32.0.1", "8.8.8.8"] {
            assert!(!is_private_host(host), "{host} should be public");
        }
    }

    #[test]
    fn keeps_local_endpoints_out_of_the_proxy() {
        assert!(is_local_endpoint("http://127.0.0.1:20128/api/usage"));
        assert!(is_local_endpoint("http://localhost:7788/v1"));
        assert!(!is_local_endpoint("https://api.github.com/copilot_internal/user"));
    }
}
