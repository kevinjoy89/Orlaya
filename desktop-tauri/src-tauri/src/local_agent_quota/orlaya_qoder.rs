use std::time::Duration;

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{Offset, Timelike};

use serde_json::{json, Value};

const CAMPAIGNS_PATH: &str = "/sash/api/v1/me/campaigns";

fn region(tool: &str) -> Option<(&'static str, &'static str)> {
    match tool {
        "qoder" => Some(("https://openapi.qoder.sh", "QODER_PERSONAL_ACCESS_TOKEN")),
        "qoder_cn" => Some((
            "https://openapi.qoder.com.cn",
            "QODERCN_PERSONAL_ACCESS_TOKEN",
        )),
        _ => None,
    }
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    let n = value.as_f64().or_else(|| value.as_str()?.parse().ok())?;
    n.is_finite().then_some(n)
}

fn quota_rows(body: &Value) -> Vec<Value> {
    let reset = body
        .get("expiresAt")
        .and_then(Value::as_i64)
        .filter(|n| *n > 0 && *n != 253_402_214_400_000)
        .unwrap_or(0);
    [
        ("userQuota", "plan", "Plan credits"),
        ("addOnQuota", "addon", "Add-on credits"),
        ("orgResourcePackage", "organization", "Organization credits"),
    ]
    .into_iter()
    .filter_map(|(field, id, label)| {
        let bucket = body.get(field)?;
        let total = number(bucket.get("total")).or_else(|| number(bucket.get("cap")))?;
        let used = number(bucket.get("used"))?;
        if total <= 0.0 || used < 0.0 {
            return None;
        }
        Some(json!({
            "used_percent": (used / total * 100.0).clamp(0.0, 100.0),
            "window_minutes": 0,
            "resets_at_ms": if id == "addon" { 0 } else { reset },
            "label": format!("{label} ({used}/{total})"),
            "id": id,
        }))
    })
    .collect()
}

fn decode_cli_token(machine: &str, encoded: &str) -> Option<String> {
    let key = machine.trim().as_bytes().get(..16)?;
    let mut ciphertext = STANDARD.decode(encoded.trim()).ok()?;
    let plain = cbc::Decryptor::<aes::Aes128>::new_from_slices(key, key)
        .ok()?
        .decrypt_padded_mut::<Pkcs7>(&mut ciphertext)
        .ok()?;
    let value: Value = serde_json::from_slice(plain).ok()?;
    ["security_oauth_token", "access_token", "token"]
        .iter()
        .find_map(|name| {
            let token = value.get(*name)?.as_str()?;
            (token.starts_with("dt-") || token.starts_with("jt-")).then(|| token.to_owned())
        })
}

fn cli_token(tool: &str) -> Option<String> {
    let (variable, suffix) = match tool {
        "qoder" => ("QODER_CONFIG_DIR", ".qoder"),
        "qoder_cn" => ("QODERCN_CONFIG_DIR", ".qoder-cn"),
        _ => return None,
    };
    let root = std::env::var_os(variable)
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(suffix)))?;
    let machine = std::fs::read_to_string(root.join(".auth/machine_id")).ok()?;
    let encoded = std::fs::read_to_string(root.join(".auth/user")).ok()?;
    decode_cli_token(&machine, &encoded)
}

fn agent(base: &str) -> ureq::Agent {
    super::proxy::builder_for(base)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .redirects(0)
        .build()
}

fn access_token(tool: &str, base: &str, variable: &str, agent: &ureq::Agent) -> Option<String> {
    if let Some(pat) = std::env::var(variable).ok().filter(|s| !s.is_empty()) {
        if !pat.starts_with("pt-") {
            return None;
        }
        return agent
            .post(&format!("{base}/api/v1/jobToken/exchange"))
            .set("Accept", "application/json")
            .set("User-Agent", "qodercli/1.0.0")
            .send_json(json!({"personal_token": pat}))
            .ok()
            .and_then(|r| r.into_json::<Value>().ok())
            .and_then(|v| {
                v.get("token")?
                    .as_str()
                    .filter(|s| s.starts_with("jt-"))
                    .map(str::to_owned)
            });
    }
    cli_token(tool)
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    let Some((base, variable)) = region(tool) else {
        return Vec::new();
    };
    let agent = agent(base);
    let Some(token) = access_token(tool, base, variable, &agent) else {
        return Vec::new();
    };
    agent
        .get(&format!("{base}/api/v2/quota/usage"))
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .ok()
        .and_then(|r| r.into_json::<Value>().ok())
        .map(|body| quota_rows(&body))
        .unwrap_or_default()
}

pub(super) fn checkin(tool: &str) -> Result<(bool, String), String> {
    let (base, variable) = region(tool).ok_or("Unknown Qoder edition")?;
    let client = agent(base);
    let token = access_token(tool, base, variable, &client).ok_or("Qoder login was not found")?;
    let timezone = quota_timezone(tool);
    let now = chrono::Utc::now();
    if now.with_timezone(&timezone).hour() < 10 {
        return Ok((false, "未到签到时间，10:00 后可领".into()));
    }
    let today = quota_day(tool, now);
    let before = fetch_campaigns(&client, base, &token)?;
    let today_rows = today_campaigns(tool, &today, &before)?;
    if is_today_claimed(&today_rows) {
        return Ok((true, "今日已签到".into()));
    }
    let campaign_id = today_rows
        .iter()
        .find(|campaign| campaign.get("claimStatus").and_then(Value::as_str) == Some("CLAIMABLE"))
        .and_then(|campaign| campaign.get("campaignId"))
        .and_then(|id| {
            id.as_str()
                .map(str::to_owned)
                .or_else(|| id.as_i64().map(|n| n.to_string()))
        })
        .filter(|id| {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        });
    let Some(campaign_id) = campaign_id else {
        return Ok((false, "今日暂无可领的签到活动".into()));
    };
    let claim_url = format!("{base}{CAMPAIGNS_PATH}/{campaign_id}/claim");
    let claim_result = client
        .post(&claim_url)
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .set("Cosy-ClientType", "10")
        .set("User-Agent", "Qoder")
        .send_string("");
    let after = fetch_campaigns(&client, base, &token);
    if let Ok(body) = after {
        let today_rows = today_campaigns(tool, &today, &body)?;
        if is_today_claimed(&today_rows) {
            return Ok((true, "签到成功".into()));
        }
    }
    if claim_result.is_err() {
        return Ok((
            false,
            "签到结果尚未确认，请在 Qoder 客户端检查后再重试".into(),
        ));
    }
    let name = if tool == "qoder_cn" {
        "Qoder CN"
    } else {
        "Qoder"
    };
    Ok((false, format!("请在 {name} 客户端内确认签到状态")))
}

fn fetch_campaigns(client: &ureq::Agent, base: &str, token: &str) -> Result<Value, String> {
    let body = client
        .get(&format!("{base}{CAMPAIGNS_PATH}"))
        .set("Accept", "application/json")
        .set("Authorization", &format!("Bearer {token}"))
        .set("Cosy-ClientType", "10")
        .set("User-Agent", "Qoder")
        .call()
        .map_err(|_| "无法读取 Qoder 签到状态".to_owned())?
        .into_json::<Value>()
        .map_err(|_| "Qoder 返回了无法识别的活动信息".to_owned())?;
    if body
        .get("code")
        .and_then(Value::as_i64)
        .is_some_and(|code| code != 0)
    {
        return Err("Qoder 未接受当前登录凭据".into());
    }
    if body
        .get("campaigns")
        .or_else(|| body.pointer("/data/campaigns"))
        .and_then(Value::as_array)
        .is_none()
    {
        return Err("Qoder 签到状态信息不完整".into());
    }
    Ok(body)
}

fn today_campaigns<'a>(tool: &str, today: &str, body: &'a Value) -> Result<Vec<&'a Value>, String> {
    let campaigns = body
        .get("campaigns")
        .or_else(|| body.pointer("/data/campaigns"))
        .and_then(Value::as_array)
        .ok_or("Qoder 签到状态信息不完整")?;
    Ok(campaigns
        .iter()
        .filter(|campaign| {
            campaign.get("actionType").and_then(Value::as_str) == Some("CLAIM_BENEFIT")
                && campaign_day(tool, campaign).as_deref() == Some(today)
        })
        .collect())
}

fn is_today_claimed(campaigns: &[&Value]) -> bool {
    !campaigns.is_empty()
        && campaigns
            .iter()
            .all(|campaign| campaign.get("claimStatus").and_then(Value::as_str) == Some("CLAIMED"))
}

fn quota_timezone(tool: &str) -> chrono::FixedOffset {
    if tool == "qoder_cn" {
        chrono::FixedOffset::east_opt(8 * 60 * 60).expect("valid timezone offset")
    } else {
        chrono::Local::now().offset().fix()
    }
}

fn quota_day(tool: &str, time: chrono::DateTime<chrono::Utc>) -> String {
    time.with_timezone(&quota_timezone(tool))
        .format("%Y-%m-%d")
        .to_string()
}

fn campaign_day(tool: &str, campaign: &Value) -> Option<String> {
    let raw = campaign
        .get("startAt")
        .or_else(|| campaign.get("start_at"))?;
    let timestamp = raw.as_i64().or_else(|| raw.as_str()?.parse::<i64>().ok())?;
    let seconds = if timestamp.unsigned_abs() >= 1_000_000_000_000 {
        timestamp / 1000
    } else {
        timestamp
    };
    let started = chrono::DateTime::<chrono::Utc>::from_timestamp(seconds, 0)?;
    Some(quota_day(tool, started))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decrypts_synthetic_cli_auth_and_rejects_bad_inputs() {
        let text = "gzF4jY4dor66EmQzm+U5tWkkPYIdy8XVYvsntCzo9Nc=";
        assert_eq!(
            decode_cli_token("0123456789abcdef-extra", text).as_deref(),
            Some("dt-synthetic")
        );
        assert_eq!(decode_cli_token("short", text), None);
        assert_eq!(decode_cli_token("0123456789abcdef", "invalid"), None);
    }

    #[test]
    fn quota_buckets_are_independent_and_addon_has_no_plan_expiry() {
        let rows = quota_rows(&json!({
            "expiresAt": 1800000000000_i64,
            "userQuota": {"total": 100, "used": 30},
            "addOnQuota": {"total": 20, "used": 5},
            "orgResourcePackage": {"cap": 40, "used": 10}
        }));
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["used_percent"], 30.0);
        assert_eq!(rows[0]["resets_at_ms"], 1800000000000_i64);
        assert_eq!(rows[1]["resets_at_ms"], 0);
        assert_eq!(rows[2]["used_percent"], 25.0);
    }

    #[test]
    fn rejects_incomplete_and_zero_buckets_and_suppresses_sentinel() {
        let rows = quota_rows(&json!({"expiresAt": 253402214400000_i64,
            "userQuota": {"total": 10, "used": 4},
            "addOnQuota": {"total": 0, "used": 0},
            "orgResourcePackage": {"total": 30}}));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["resets_at_ms"], 0);
        assert!(region("other").is_none());
    }
}
