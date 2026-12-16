use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use std::{path::PathBuf, time::Duration};

// Trae's published tc envelope salts
const SALTS: [[u8; 64]; 4] = [
    [
        82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251, 124, 227, 57, 130,
        155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203, 84, 123, 148, 50, 166, 194, 35, 61,
        238, 76, 149, 11, 66, 250, 195, 78, 8, 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73,
        109, 139, 209, 37,
    ],
    [
        31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95, 96, 81, 127, 169, 25,
        181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239, 160, 224, 59, 77, 174, 42, 245, 176,
        200, 235, 187, 60, 131, 83, 153, 97, 23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99,
        85, 33, 12, 125,
    ],
    [
        191, 192, 216, 250, 122, 246, 220, 97, 31, 254, 98, 27, 8, 72, 71, 176, 135, 99, 96, 18,
        127, 101, 203, 104, 211, 102, 191, 125, 37, 72, 150, 156, 51, 229, 121, 35, 17, 153, 141,
        177, 110, 131, 150, 128, 172, 255, 254, 6, 18, 140, 55, 62, 236, 249, 135, 64, 135, 12,
        117, 4, 89, 149, 168, 209,
    ],
    [
        246, 204, 26, 232, 232, 70, 129, 109, 223, 146, 169, 242, 23, 241, 105, 145, 50, 196, 165,
        42, 254, 120, 3, 54, 244, 207, 209, 85, 53, 6, 138, 106, 175, 148, 31, 204, 186, 186, 165,
        182, 87, 142, 49, 10, 39, 110, 26, 154, 86, 56, 173, 125, 18, 64, 198, 225, 99, 99, 83, 82,
        191, 134, 76, 170,
    ],
];

fn decode_auth(value: &Value) -> Option<Value> {
    if value.is_object() {
        return Some(value.clone());
    }
    let encoded = value.as_str()?;
    if let Ok(body) = serde_json::from_str::<Value>(encoded) {
        return Some(body);
    }
    let bytes = STANDARD.decode(encoded).ok()?;
    if bytes.len() < 54 {
        return None;
    }
    let pair = match &bytes[..6] {
        [0x74, 0x63, 5, 16, 0, 0] => 0,
        [18, 57, 32, 32, 2, 3] => 2,
        _ => return None,
    };
    let salt: Vec<u8> = SALTS[pair]
        .iter()
        .zip(SALTS[pair + 1])
        .map(|(a, b)| a ^ b)
        .collect();
    let mut digest = Sha512::new();
    digest.update(Sha512::digest(&bytes[6..38]));
    digest.update(salt);
    let key = digest.finalize();
    let mut encrypted = bytes[38..].to_vec();
    let plaintext = cbc::Decryptor::<aes::Aes128>::new_from_slices(&key[..16], &key[16..32])
        .ok()?
        .decrypt_padded_mut::<Pkcs7>(&mut encrypted)
        .ok()?;
    if plaintext.len() < 64 || Sha512::digest(&plaintext[64..]).as_slice() != &plaintext[..64] {
        return None;
    }
    serde_json::from_slice(&plaintext[64..]).ok()
}

fn root() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        dirs::home_dir().map(|p| p.join("Library/Application Support"))
    }
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA").map(PathBuf::from)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        dirs::config_dir()
    }
}

fn region_host(tool: &str, auth: &Value) -> Option<&'static str> {
    match tool {
        "trae_cn" => Some("https://api.trae.cn"),
        "trae" => match auth.get("host").and_then(Value::as_str) {
            Some("https://grow-normal.traeapi.us") => Some("https://grow-normal.traeapi.us"),
            Some("https://grow-normal.trae.ai") => Some("https://grow-normal.trae.ai"),
            Some("https://growsg-normal.trae.ai") => Some("https://growsg-normal.trae.ai"),
            _ if auth
                .get("userRegion")
                .and_then(Value::as_str)
                .is_some_and(|v| v.eq_ignore_ascii_case("US")) =>
            {
                Some("https://grow-normal.traeapi.us")
            }
            _ => Some("https://growsg-normal.trae.ai"),
        },
        _ => None,
    }
}

fn credentials(tool: &str) -> Option<(String, Option<String>, &'static str, u8)> {
    let names: &[&str] = match tool {
        "trae" => &["Trae", "TRAE SOLO"],
        "trae_cn" => &["TRAE SOLO CN", "Trae CN"],
        _ => return None,
    };
    let root = root()?;
    for name in names {
        let path = root.join(name).join("User/globalStorage/storage.json");
        let Some(storage) = std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        else {
            continue;
        };
        let Some(auth) = storage
            .get("iCubeAuthInfo://icube.cloudide")
            .and_then(decode_auth)
        else {
            continue;
        };
        let Some(token) = auth
            .get("token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && !s.contains(['\r', '\n']))
        else {
            continue;
        };
        let device = storage.as_object().and_then(|o| {
            o.keys().find_map(|key| {
                key.strip_prefix("iCubeAuthInfo://icube-dc:")
                    .filter(|v| {
                        !v.is_empty()
                            && v.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                    })
                    .map(str::to_owned)
            })
        });
        let host = region_host(tool, &auth)?;
        let source = if *name == "Trae CN" { 1 } else { 2 };
        return Some((token.to_owned(), device, host, source));
    }
    None
}

fn request(
    host: &str,
    token: &str,
    device: Option<&str>,
    path: &str,
    body: Value,
) -> Result<Value, String> {
    let agent = super::proxy::builder_for(host)
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let mut req = agent
        .post(&format!("{host}{path}"))
        .set("Authorization", &format!("Cloud-IDE-JWT {token}"))
        .set("Content-Type", "application/json");
    if let Some(id) = device {
        req = req.set("X-Device-Id", id);
    }
    let response = req.send_json(body).map_err(|_| {
        "Trae request failed; open Trae and check the session or device registration".to_string()
    })?;
    let data: Value = response
        .into_json()
        .map_err(|_| "Invalid Trae response".to_string())?;
    if data
        .get("code")
        .and_then(Value::as_i64)
        .is_some_and(|code| code != 0)
    {
        return Err(format!("Trae rejected the request (code {})", data["code"]));
    }
    Ok(data)
}

fn data(body: &Value) -> &Value {
    body.get("data").filter(|v| v.is_object()).unwrap_or(body)
}

struct ParsedPack {
    label: String,
    group_label: Option<String>,
    group_type: Option<i64>,
    scope: Option<i64>,
    limit: f64,
    used: f64,
    reset_ms: i64,
}

struct MergedPack {
    label: String,
    group_label: Option<String>,
    group_type: Option<i64>,
    limit: f64,
    used: f64,
    count: usize,
    active_reset_ms: i64,
    expiring_remaining: f64,
    fallback_reset_ms: i64,
}

fn min_positive_ms(a: i64, b: i64) -> i64 {
    match (a > 0, b > 0) {
        (true, true) => a.min(b),
        (true, false) => a,
        (false, true) => b,
        (false, false) => 0,
    }
}

fn parse_entitlement_packs(body: &Value) -> Vec<ParsedPack> {
    let Some(packs) = body
        .get("user_entitlement_pack_list")
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for pack in packs {
        if pack.get("is_hide").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let Some(limit) = pack
            .pointer("/entitlement_base_info/quota/credits_limit")
            .and_then(Value::as_f64)
        else {
            continue;
        };
        let used = match pack.pointer("/usage/credits_amount") {
            Some(value) => match value.as_f64() {
                Some(n) => n,
                None => continue,
            },
            None => 0.0,
        };
        if !limit.is_finite() || !used.is_finite() || limit <= 0.0 || used < 0.0 {
            continue;
        }
        let base_label = pack
            .get("display_desc")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                pack.pointer("/entitlement_base_info/product_extra/package_extra/package_name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or("Credit pack");
        let scope = pack
            .pointer("/entitlement_base_info/quota/available_endpoint")
            .or_else(|| pack.get("available_endpoint"))
            .and_then(Value::as_i64);
        let suffix = if scope == Some(1) { " (Work)" } else { "" };
        let label = format!("{base_label}{suffix}");
        let group_label = pack
            .get("group_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|name| format!("{name}{suffix}"));
        let group_type = pack.get("group_type").and_then(Value::as_i64);
        let reset_ms = pack
            .get("expire_time")
            .and_then(Value::as_i64)
            .or_else(|| {
                pack.pointer("/entitlement_base_info/end_time")
                    .and_then(Value::as_i64)
            })
            .and_then(|n| n.checked_mul(1000))
            .unwrap_or(0);
        out.push(ParsedPack {
            label,
            group_label,
            group_type,
            scope,
            limit,
            used,
            reset_ms,
        });
    }
    out
}

fn merged_pack_rows(body: &Value) -> Vec<Value> {
    let mut groups: Vec<((Option<i64>, Option<i64>, String), MergedPack)> = Vec::new();
    for pack in parse_entitlement_packs(body) {
        let key_name = if pack.group_type.is_some() {
            pack.group_label
                .as_deref()
                .unwrap_or(&pack.label)
                .to_string()
        } else {
            pack.label.clone()
        };
        let key = (pack.group_type, pack.scope, key_name);
        let remaining = (pack.limit - pack.used).max(0.0);
        let active_reset = if remaining > 0.0 { pack.reset_ms } else { 0 };
        if let Some((_, existing)) = groups.iter_mut().find(|(k, _)| *k == key) {
            existing.limit += pack.limit;
            existing.used += pack.used;
            existing.count += 1;
            if active_reset > 0 {
                if existing.active_reset_ms == 0 || active_reset < existing.active_reset_ms {
                    existing.active_reset_ms = active_reset;
                    existing.expiring_remaining = remaining;
                } else if active_reset == existing.active_reset_ms {
                    existing.expiring_remaining += remaining;
                }
            }
            existing.fallback_reset_ms = min_positive_ms(existing.fallback_reset_ms, pack.reset_ms);
        } else {
            groups.push((
                key,
                MergedPack {
                    label: pack.label,
                    group_label: pack.group_label,
                    group_type: pack.group_type,
                    limit: pack.limit,
                    used: pack.used,
                    count: 1,
                    active_reset_ms: active_reset,
                    expiring_remaining: if active_reset > 0 { remaining } else { 0.0 },
                    fallback_reset_ms: pack.reset_ms,
                },
            ));
        }
    }
    // Order explicit official group types (e.g. daily check-in before monthly login gift)
    groups.sort_by_key(|((_, _, _), g)| g.group_type.unwrap_or(i64::MAX));
    groups
        .into_iter()
        .enumerate()
        .map(|(index, (_, g))| {
            let label = if g.count > 1 {
                g.group_label.unwrap_or(g.label)
            } else {
                g.label
            };
            let reset_ms = if g.active_reset_ms > 0 {
                g.active_reset_ms
            } else {
                g.fallback_reset_ms
            };
            let remaining = (g.limit - g.used).max(0.0);
            let mut row = json!({
                "used_percent": (g.used / g.limit * 100.0).clamp(0.0, 100.0),
                "window_minutes": 0,
                "resets_at_ms": reset_ms,
                "actual_total": g.limit,
                "actual_used": g.used,
                "actual_remaining": remaining,
                "label": label,
                "id": format!("credits-pack-{index}"),
            });
            if g.active_reset_ms > 0 {
                row["expiring_remaining"] = json!(g.expiring_remaining);
            }
            if g.count > 1 {
                row["pack_count"] = json!(g.count);
            }
            row
        })
        .collect()
}

fn summary_fallback_rows(body: &Value) -> Vec<Value> {
    let mut rows = Vec::new();
    if let Some(summary) = body.get("usage_summary") {
        if let (Some(total), Some(used)) = (
            summary.get("total_amount").and_then(Value::as_f64),
            summary.get("consumed_amount").and_then(Value::as_f64),
        ) {
            if total.is_finite() && used.is_finite() && total > 0.0 && used >= 0.0 {
                let remaining = (total - used).max(0.0);
                rows.push(json!({
                    "used_percent": (used / total * 100.0).clamp(0.0, 100.0),
                    "window_minutes": 0,
                    "resets_at_ms": 0,
                    "actual_total": total,
                    "actual_used": used,
                    "actual_remaining": remaining,
                    "label": "Credits",
                    "id": "credits",
                }));
            }
        }
    }
    rows
}

fn merged_samples(body: &Value) -> Vec<Value> {
    let body = data(body);
    let packs = merged_pack_rows(body);
    if !packs.is_empty() {
        return packs;
    }
    summary_fallback_rows(body)
}

fn samples(body: &Value) -> Vec<Value> {
    let body = data(body);
    let mut rows = summary_fallback_rows(body);
    rows.extend(merged_pack_rows(body));
    rows
}

#[derive(Debug, PartialEq)]
enum CheckinStatus {
    Checked,
    DeviceUsed,
    Disabled,
    Available,
}

fn status(body: &Value) -> Option<CheckinStatus> {
    let body = data(body);
    if body.get("checked_in")?.as_bool()? {
        return Some(CheckinStatus::Checked);
    }
    if body.get("did_checked_in").and_then(Value::as_bool) == Some(true) {
        return Some(CheckinStatus::DeviceUsed);
    }
    match body.get("enable").and_then(Value::as_bool) {
        Some(true) => Some(CheckinStatus::Available),
        Some(false) => Some(CheckinStatus::Disabled),
        None => None,
    }
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    let Some((token, device, host, source)) = credentials(tool) else {
        return vec![];
    };
    let path = if tool == "trae" {
        "/trae/api/v1/pay/ide_user_ent_usage"
    } else {
        "/trae/api/v2/pay/ide_user_ent_usage"
    };
    let primary = if tool == "trae_cn" {
        request(
            host,
            &token,
            device.as_deref(),
            "/trae/api/v2/pay/user_current_entitlement_list",
            json!({}),
        )
        .ok()
        .map(|v| merged_samples(&v))
        .filter(|v| !v.is_empty())
    } else {
        None
    };
    let mut result = primary.unwrap_or_else(|| {
        request(
            host,
            &token,
            device.as_deref(),
            path,
            json!({"require_usage": true, "req_source": source}),
        )
        .map(|body| merged_samples(&body))
        .unwrap_or_default()
    });
    if tool == "trae_cn"
        && request(
            host,
            &token,
            device.as_deref(),
            "/trae/api/v2/ug/checkin_credits/status",
            json!({"req_source": source}),
        )
        .ok()
        .and_then(|v| status(&v))
            == Some(CheckinStatus::Checked)
    {
        result.push(json!({"id":"checkin", "label":"Checked in"}));
    }
    result
}

pub(super) fn checkin(tool: &str) -> Result<(bool, String), String> {
    if tool != "trae_cn" {
        return Err("Check-in is only available for Trae CN".into());
    }
    let (token, device, host, source) = credentials(tool).ok_or("Trae CN session not found")?;
    let get_status = || {
        request(
            host,
            &token,
            device.as_deref(),
            "/trae/api/v2/ug/checkin_credits/status",
            json!({"req_source": source}),
        )
    };
    match status(&get_status()?) {
        Some(CheckinStatus::Checked) => return Ok((true, "Already checked in today".into())),
        Some(CheckinStatus::DeviceUsed) => {
            return Err("This device has already checked in today".into())
        }
        Some(CheckinStatus::Disabled) => {
            return Err("Trae check-in is disabled for this account".into())
        }
        Some(CheckinStatus::Available) => {}
        None => return Err("Trae check-in status is unavailable".into()),
    }
    let device = device
        .as_deref()
        .ok_or("Trae device ID unavailable; open Trae to check in")?;
    request(
        host,
        &token,
        Some(device),
        "/trae/api/v2/ug/checkin_credits/claim",
        json!({"req_source": source}),
    )?;
    if status(&get_status()?) == Some(CheckinStatus::Checked) {
        Ok((true, "Checked in successfully".into()))
    } else {
        Err("Trae did not confirm check-in".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_summary_and_rejects_invalid_quota() {
        let rows =
            samples(&json!({"data":{"usage_summary":{"total_amount":100,"consumed_amount":25}}}));
        assert_eq!(rows[0]["used_percent"], 25.0);
        assert!(
            samples(&json!({"usage_summary":{"total_amount":0,"consumed_amount":1}})).is_empty()
        );
    }
    #[test]
    fn parses_credit_packs_and_regions() {
        let rows = samples(
            &json!({"usage_summary":{"total_amount":1000,"consumed_amount":250}, "user_entitlement_pack_list":[
                {"display_desc":"Monthly","expire_time":1900000000,"entitlement_base_info":{"quota":{"credits_limit":800}},"usage":{"credits_amount":200}},
                {"display_desc":"Bonus","entitlement_base_info":{"end_time":1900000100,"quota":{"credits_limit":200,"available_endpoint":1}},"usage":{}},
                {"display_desc":"Feature", "entitlement_base_info":{"quota":{}}}
            ]}),
        );
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1]["used_percent"], 25.0);
        assert_eq!(rows[1]["resets_at_ms"], 1900000000000_i64);
        assert_eq!(rows[2]["label"], "Bonus (Work)");
        assert_eq!(rows[2]["used_percent"], 0.0);
        assert_eq!(
            region_host(
                "trae",
                &json!({"host":"https://evil.example","userRegion":"US"})
            ),
            Some("https://grow-normal.traeapi.us")
        );
        assert_eq!(
            region_host("trae_cn", &json!({"host":"https://evil.example"})),
            Some("https://api.trae.cn")
        );
    }
    #[test]
    fn recognizes_account_and_device_checkin_states() {
        assert_eq!(
            status(&json!({"checked_in":true,"enable":false})),
            Some(CheckinStatus::Checked)
        );
        assert_eq!(
            status(&json!({"checked_in":false,"did_checked_in":true})),
            Some(CheckinStatus::DeviceUsed)
        );
        assert_eq!(
            status(&json!({"checked_in":false,"enable":false})),
            Some(CheckinStatus::Disabled)
        );
        assert_eq!(
            status(&json!({"checked_in":false,"enable":true})),
            Some(CheckinStatus::Available)
        );
    }
    #[test]
    fn checks_only_explicit_status_and_plain_auth() {
        assert_eq!(
            status(&json!({"checked_in":false,"did_checked_in":true})),
            Some(CheckinStatus::DeviceUsed)
        );
        assert_eq!(status(&json!({"code":0})), None);
        assert_eq!(
            decode_auth(&json!("{\"token\":\"sample\"}")).unwrap()["token"],
            "sample"
        );
        assert!(decode_auth(&json!("dGMFAQAA")).is_none());
    }

    #[test]
    fn merges_repeated_checkin_packs_by_official_group_without_duplicating_total_summary() {
        let body = json!({
            "usage_summary": {"total_amount": 3600, "consumed_amount": 0},
            "user_entitlement_pack_list": [
                {"display_desc": "免费", "entitlement_base_info": {"quota": {}}},
                {"display_desc": "每月登录赠送", "group_type": 3, "group_name": "每月登录积分", "expire_time": 1798732799, "entitlement_base_info": {"quota": {"credits_limit": 500}}, "usage": {}},
                {"display_desc": "签到奖励", "group_type": 1, "group_name": "每日签到", "expire_time": 1796400058, "entitlement_base_info": {"quota": {"credits_limit": 100}}, "usage": {}},
                {"display_desc": "签到奖励", "group_type": 1, "group_name": "每日签到", "expire_time": 1796400058, "entitlement_base_info": {"quota": {"credits_limit": 100}}, "usage": {"credits_amount": 25}},
                {"display_desc": "签到奖励", "group_type": 1, "group_name": "每日签到", "expire_time": 1796486400, "entitlement_base_info": {"quota": {"credits_limit": 100}}, "usage": {}}
            ]
        });
        let rows = merged_samples(&body);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["label"], "每日签到");
        assert_eq!(rows[0]["actual_total"], 300.0);
        assert_eq!(rows[0]["actual_remaining"], 275.0);
        assert_eq!(rows[0]["expiring_remaining"], 175.0);
        assert_eq!(rows[0]["pack_count"], 3);
        assert_eq!(rows[0]["resets_at_ms"], 1796400058000_i64);

        assert_eq!(rows[1]["label"], "每月登录赠送");
        assert_eq!(rows[1]["actual_total"], 500.0);
        assert_eq!(rows[1]["actual_remaining"], 500.0);
        assert!(rows[1].get("pack_count").is_none());
        assert_eq!(rows[1]["resets_at_ms"], 1798732799000_i64);
    }
}
