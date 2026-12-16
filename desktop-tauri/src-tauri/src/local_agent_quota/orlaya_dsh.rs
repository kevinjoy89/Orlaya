use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

const BALANCE_URL: &str = "https://api.deepseek.com/user/balance";
const PLATFORM_ORIGIN: &str = "https://platform.deepseek.com";
const PLATFORM_SUMMARY_PATH: &str = "/api/v0/users/get_user_summary";
const MAX_CREDENTIAL_BYTES: u64 = 1024 * 1024;

pub(super) fn fetch() -> Vec<Value> {
    let client = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();

    if let Some((origin, token)) = platform_grant() {
        if let Some(rows) = fetch_platform_balance(&client, origin, &token) {
            return rows;
        }
    }

    let Some(key) = api_key() else {
        return Vec::new();
    };
    if !key.starts_with("sk-") || key.bytes().any(|byte| byte.is_ascii_control()) {
        return Vec::new();
    }
    let Ok(response) = client
        .get(BALANCE_URL)
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {key}"))
        .call()
    else {
        return Vec::new();
    };
    let Ok(body) = response.into_json::<Value>() else {
        return Vec::new();
    };
    balance_rows(&body)
}

fn fetch_platform_balance(client: &ureq::Agent, origin: &str, token: &str) -> Option<Vec<Value>> {
    let url = format!("{origin}{PLATFORM_SUMMARY_PATH}");
    let platform = match std::env::consts::OS {
        "macos" => "desktop-mac",
        "windows" => "desktop-win",
        _ => "web",
    };
    let response = client
        .get(&url)
        .set("Accept", "application/json")
        .set("x-dsh-auth-token", token)
        .set("x-client-platform", platform)
        .call()
        .ok()?;
    let body = response.into_json::<Value>().ok()?;
    let rows = platform_balance_rows(&body);
    (!rows.is_empty()).then_some(rows)
}

fn read_credentials_text() -> Option<String> {
    credentials_candidates()
        .into_iter()
        .find_map(|path| read_credentials_file(&path))
}

fn read_credentials_file(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_CREDENTIAL_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn credentials_candidates() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(root) = std::env::var_os("DSH_HOME").filter(|value| !value.is_empty()) {
        let base = PathBuf::from(root);
        paths.push(base.join(".credentials.yaml"));
        paths.push(base.join("harness/.credentials.yaml"));
    }
    if let Some(root) = dirs::config_dir() {
        let desktop = root.join("dsh-desktop");
        paths.push(desktop.join(".credentials.yaml"));
        paths.push(desktop.join("harness/.credentials.yaml"));
    }
    if let Some(home) = dirs::home_dir() {
        let dsh = home.join(".dsh");
        paths.push(dsh.join(".credentials.yaml"));
        paths.push(dsh.join("harness/.credentials.yaml"));
    }
    paths
}

fn approved_platform_origin(raw: &str) -> Option<&'static str> {
    let normalized = raw.trim().trim_matches(['"', '\'']).trim_end_matches('/');
    (normalized == PLATFORM_ORIGIN).then_some(PLATFORM_ORIGIN)
}

fn parse_platform_grant(content: &str) -> Option<(&'static str, String)> {
    let mut record_indent: Option<usize> = None;
    let mut token: Option<String> = None;
    let mut issuer: Option<&'static str> = None;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = raw_line.len() - raw_line.trim_start().len();
        if let Some(base_indent) = record_indent {
            if indent <= base_indent {
                break;
            }
            if let Some((key, val)) = trimmed.split_once(':') {
                let value = val.trim().trim_matches(['"', '\'']);
                match key.trim() {
                    "token" => {
                        if !value.is_empty()
                            && !value.starts_with("dsh_mock_")
                            && !value.bytes().any(|b| b.is_ascii_control())
                        {
                            token = Some(value.to_owned());
                        }
                    }
                    "issuer" => {
                        issuer = approved_platform_origin(value);
                    }
                    _ => {}
                }
            }
        } else if let Some((key, _)) = trimmed.split_once(':') {
            if key.trim() == "deepseek-account-platform/default" {
                record_indent = Some(indent);
            }
        }
    }

    Some((issuer.unwrap_or(PLATFORM_ORIGIN), token?))
}

fn platform_grant() -> Option<(&'static str, String)> {
    let content = read_credentials_text()?;
    parse_platform_grant(&content)
}

fn api_key() -> Option<String> {
    if let Some(value) = std::env::var("DEEPSEEK_API_KEY")
        .or_else(|_| std::env::var("DEEPSSEEK_API_KEY"))
        .ok()
        .and_then(|value| normalize_key(&value))
    {
        return Some(value);
    }
    for path in credentials_candidates() {
        let Some(content) = read_credentials_file(&path) else {
            continue;
        };
        if let Some(found) = content.lines().find_map(|line| {
            let (name, raw) = line.trim().split_once(':')?;
            matches!(
                name.trim(),
                "DEEPSEEK_API_KEY"
                    | "DEEPSSEEK_API_KEY"
                    | "refs.DEEPSEEK_API_KEY"
                    | "refs.DEEPSSEEK_API_KEY"
            )
            .then(|| normalize_key(raw))
            .flatten()
        }) {
            return Some(found);
        }
    }
    None
}

fn normalize_key(raw: &str) -> Option<String> {
    let value = raw.trim().trim_matches(['"', '\'']);
    (!value.is_empty() && value.starts_with("sk-") && !value.bytes().any(|b| b.is_ascii_control()))
        .then(|| value.to_owned())
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    let value = value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse::<f64>().ok())?;
    (value.is_finite() && value >= 0.0).then_some(value)
}

fn format_balance_row(currency: &str, balance: f64) -> Value {
    let symbol = match currency {
        "CNY" => "¥",
        "USD" => "$",
        _ => currency,
    };
    json!({
        "kind": "balance",
        "balance": balance,
        "label": format!("余额 {symbol}{balance:.2}"),
        "unit": currency,
        "id": format!("dsh-balance-{currency}"),
    })
}

fn platform_balance_rows(body: &Value) -> Vec<Value> {
    if body.get("code").and_then(Value::as_i64).is_some_and(|c| c != 0) {
        return Vec::new();
    }
    let summary = body
        .pointer("/data/biz_data")
        .or_else(|| body.get("biz_data"))
        .or_else(|| body.get("data"))
        .unwrap_or(body);
    let normal = summary.get("normal_wallets").and_then(Value::as_array);
    let bonus = summary.get("bonus_wallets").and_then(Value::as_array);
    if normal.is_none() && bonus.is_none() {
        return Vec::new();
    }
    let mut totals: BTreeMap<String, f64> = BTreeMap::new();
    for wallets in [normal, bonus].into_iter().flatten() {
        for wallet in wallets {
            let Some(balance) = number(wallet.get("balance")) else {
                continue;
            };
            let currency = wallet
                .get("currency")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .unwrap_or("CNY")
                .to_owned();
            *totals.entry(currency).or_insert(0.0) += balance;
        }
    }
    totals
        .into_iter()
        .map(|(currency, balance)| format_balance_row(&currency, balance))
        .collect()
}

fn balance_rows(body: &Value) -> Vec<Value> {
    body.get("balance_infos")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|info| {
            let balance = number(info.get("total_balance"))?;
            let currency = info
                .get("currency")
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("CNY");
            Some(format_balance_row(currency, balance))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_platform_grant_and_rejects_untrusted_issuer() {
        let yaml = r#"
version: 1
records:
  deepseek-account-platform/default:
    kind: grant
    payload:
      version: 1
      token: valid-token-123
      issuer: https://platform.deepseek.com
refs:
  DEEPSEEK_API_KEY: sk-test-123
"#;
        assert_eq!(
            parse_platform_grant(yaml),
            Some((PLATFORM_ORIGIN, "valid-token-123".to_owned()))
        );
        assert!(approved_platform_origin("https://attacker.example").is_none());
        let mock_yaml = "records:\n  deepseek-account-platform/default:\n    payload:\n      token: dsh_mock_abc\n";
        assert!(parse_platform_grant(mock_yaml).is_none());
    }

    #[test]
    fn parses_platform_summary_wallets_by_currency() {
        let body = json!({
            "code": 0,
            "data": {
                "biz_code": 0,
                "biz_data": {
                    "normal_wallets": [{"currency": "CNY", "balance": "23.53"}],
                    "bonus_wallets": [{"currency": "CNY", "balance": "1.47"}]
                }
            }
        });
        let rows = platform_balance_rows(&body);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["kind"], "balance");
        assert_eq!(rows[0]["unit"], "CNY");
        assert_eq!(rows[0]["balance"], 25.0);
    }

    #[test]
    fn reads_dsh_credentials_directly_under_dsh_home() {
        let root = std::env::temp_dir().join(format!("orlaya-dsh-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let cred_file = root.join(".credentials.yaml");
        std::fs::write(
            &cred_file,
            "records:\n  deepseek-account-platform/default:\n    payload:\n      token: plat-tok\n      issuer: https://platform.deepseek.com\nrefs:\n  DEEPSEEK_API_KEY: sk-dsh-key\n",
        )
        .unwrap();
        let text = read_credentials_file(&cred_file).unwrap();
        assert_eq!(
            parse_platform_grant(&text),
            Some((PLATFORM_ORIGIN, "plat-tok".to_owned()))
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
