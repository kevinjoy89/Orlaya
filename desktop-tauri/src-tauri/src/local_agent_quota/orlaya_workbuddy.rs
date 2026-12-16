use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

struct Session {
    token: String,
    user_id: Option<String>,
    enterprise_id: Option<String>,
    base: &'static str,
    prefix: &'static str,
}

fn session_from_json(tool: &str, body: &Value) -> Option<Session> {
    let token = body.pointer("/auth/accessToken")?.as_str()?.trim();
    if token.is_empty() || token.contains(['\r', '\n']) {
        return None;
    }
    let domain = body
        .pointer("/auth/domain")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (base, prefix) = match tool {
        "workbuddy" if domain == "www.workbuddy.ai" || domain == "workbuddy.ai" => {
            ("https://www.workbuddy.ai", "/billing")
        }
        "workbuddy_cn" if ["", "www.workbuddy.cn", "workbuddy.cn"].contains(&domain) => {
            ("https://www.workbuddy.cn", "/billing")
        }
        "codebuddy" if ["www.codebuddy.ai", "codebuddy.ai"].contains(&domain) => {
            ("https://www.codebuddy.ai", "/v2/billing")
        }
        "codebuddy"
            if ["www.codebuddy.cn", "codebuddy.cn", "copilot.tencent.com"].contains(&domain) =>
        {
            ("https://copilot.tencent.com", "/v2/billing")
        }
        _ => return None,
    };
    let header = |path| {
        body.pointer(path)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty() && !v.contains(['\r', '\n']))
            .map(str::to_owned)
    };
    Some(Session {
        token: token.to_owned(),
        user_id: header("/account/uid"),
        enterprise_id: header("/account/enterpriseId"),
        base,
        prefix,
    })
}

fn auth_paths(tool: &str) -> Vec<PathBuf> {
    let filename = match tool {
        "workbuddy" => "workbuddy-desktop-ai.info",
        "workbuddy_cn" => "workbuddy-desktop.info",
        "codebuddy" => "Tencent-Cloud.coding-copilot.info",
        _ => return Vec::new(),
    };
    let mut roots = Vec::new();
    if let Some(path) = dirs::data_local_dir() {
        roots.push(path);
    }
    if let Some(path) = dirs::config_dir() {
        if !roots.contains(&path) {
            roots.push(path);
        }
    }
    roots
        .into_iter()
        .map(|root| {
            root.join("CodeBuddyExtension/Data/Public/auth")
                .join(filename)
        })
        .collect()
}

fn session(tool: &str) -> Option<Session> {
    auth_paths(tool).into_iter().find_map(|path| {
        let bytes = std::fs::read(path).ok()?;
        let value = serde_json::from_slice(&bytes).ok()?;
        session_from_json(tool, &value)
    })
}

pub(super) fn has_credentials(tool: &str) -> bool {
    match super::orlaya_workbuddy_oauth::access_mode(tool) {
        super::orlaya_workbuddy_oauth::AccessMode::Browser => {
            super::orlaya_workbuddy_oauth::has_valid_oauth(tool)
        }
        super::orlaya_workbuddy_oauth::AccessMode::Desktop => session(tool).is_some(),
    }
}

pub(super) fn has_oauth_record(tool: &str) -> bool {
    let status = super::orlaya_workbuddy_oauth::auth_status(tool);
    status.authorized
        || status.expired
        || status.mode == super::orlaya_workbuddy_oauth::AccessMode::Browser
}

fn number(value: Option<&Value>) -> Option<f64> {
    let value = value?;
    let n = value.as_f64().or_else(|| value.as_str()?.parse().ok())?;
    n.is_finite().then_some(n)
}

fn millis(value: Option<&Value>) -> i64 {
    let Some(value) = value else { return 0 };
    if let Some(n) = number(Some(value)) {
        return if n > 0.0 && n < 100_000_000_000.0 {
            (n * 1000.0) as i64
        } else {
            n.max(0.0) as i64
        };
    }
    let Some(raw) = value.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
        return 0;
    };
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
        return dt.timestamp_millis();
    }
    // Tencent billing timestamps omit the timezone and use UTC+8 wall clock time
    if let Some(offset) = chrono::FixedOffset::east_opt(8 * 3600) {
        for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"] {
            if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(raw, fmt) {
                if let Some(dt) = naive.and_local_timezone(offset).single() {
                    return dt.timestamp_millis();
                }
            }
        }
    }
    0
}

struct ParsedAccount<'a> {
    package_code: &'a str,
    package_name: &'a str,
    sub_product_code: &'a str,
    total: f64,
    used: f64,
    remaining: f64,
    recurring: bool,
    window_minutes: i64,
    resets_at_ms: i64,
}

fn parse_accounts(body: &Value) -> Vec<ParsedAccount<'_>> {
    if body.get("code").is_some() && body.get("code").and_then(Value::as_i64) != Some(0) {
        return Vec::new();
    }
    let Some(accounts) = body
        .pointer("/data/Response/Data/Accounts")
        .or_else(|| body.pointer("/Response/Data/Accounts"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    accounts
        .iter()
        .filter_map(|account| {
            let end = millis(account.get("CycleEndTime"));
            let expiry = millis(account.get("DeductionEndTime"));
            let recurring = end > 0 && expiry.saturating_sub(end) > 2 * 86_400_000;
            let (used, total) = if recurring {
                (
                    number(
                        account
                            .get("CycleCapacityUsedPrecise")
                            .or_else(|| account.get("CycleCapacityUsed")),
                    ),
                    number(
                        account
                            .get("CycleCapacitySizePrecise")
                            .or_else(|| account.get("CycleCapacitySize")),
                    ),
                )
            } else {
                (
                    number(
                        account
                            .get("CapacityUsedPrecise")
                            .or_else(|| account.get("CapacityUsed")),
                    ),
                    number(
                        account
                            .get("CapacitySizePrecise")
                            .or_else(|| account.get("CapacitySize")),
                    ),
                )
            };
            let total = total?;
            let used = used.or_else(|| {
                let (precise, plain) = if recurring {
                    ("CycleCapacityRemainPrecise", "CycleCapacityRemain")
                } else {
                    ("CapacityRemainPrecise", "CapacityRemain")
                };
                Some(total - number(account.get(precise)).or_else(|| number(account.get(plain)))?)
            })?;
            if total <= 0.0 || used < 0.0 {
                return None;
            }
            let start = millis(account.get("CycleStartTime"));
            let window_minutes = if recurring && start > 0 && end > start {
                (end - start) / 60_000
            } else {
                0
            };
            let package_name = account
                .get("PackageName")
                .or_else(|| account.get("SubProductName"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Credits");
            let package_code = account
                .get("PackageCode")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let sub_product_code = account
                .get("SubProductCode")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            Some(ParsedAccount {
                package_code,
                package_name,
                sub_product_code,
                total,
                used,
                remaining: (total - used).max(0.0),
                recurring,
                window_minutes,
                resets_at_ms: end,
            })
        })
        .collect()
}

fn samples(body: &Value) -> Vec<Value> {
    parse_accounts(body)
        .into_iter()
        .enumerate()
        .map(|(i, acc)| {
            json!({
                "used_percent": (acc.used / acc.total * 100.0).clamp(0.0, 100.0),
                "window_minutes": acc.window_minutes,
                "resets_at_ms": acc.resets_at_ms,
                "expiring_remaining": if acc.recurring { 0.0 } else { acc.remaining },
                "actual_total": acc.total,
                "actual_used": acc.used,
                "actual_remaining": acc.remaining,
                "label": acc.package_name,
                "id": format!("package_{i}"),
            })
        })
        .collect()
}

struct PackageSummary<'a> {
    code: &'a str,
    name: &'a str,
    sub_product_code: &'a str,
    total: f64,
    used: f64,
    remaining: f64,
    count: usize,
    recurring: bool,
    window_minutes: i64,
    resets_at_ms: i64,
    expiring_remaining: f64,
}

fn min_positive(a: i64, b: i64) -> i64 {
    match (a > 0, b > 0) {
        (true, true) => a.min(b),
        (true, false) => a,
        (false, true) => b,
        (false, false) => 0,
    }
}

fn package_summaries(body: &Value) -> Vec<PackageSummary<'_>> {
    let mut buckets: Vec<(PackageSummary<'_>, i64)> = Vec::new();
    for acc in parse_accounts(body) {
        let key = if acc.package_code.is_empty() {
            acc.package_name
        } else {
            acc.package_code
        };
        let existing_idx = buckets.iter().position(|(bucket, _)| {
            let bucket_key = if bucket.code.is_empty() {
                bucket.name
            } else {
                bucket.code
            };
            bucket_key == key && bucket.recurring == acc.recurring
        });
        let active_reset = if acc.remaining > 0.0 {
            acc.resets_at_ms
        } else {
            0
        };
        if let Some(idx) = existing_idx {
            let (bucket, fallback_reset) = &mut buckets[idx];
            bucket.total += acc.total;
            bucket.used += acc.used;
            bucket.remaining += acc.remaining;
            bucket.count += 1;
            if bucket.window_minutes == 0 && acc.window_minutes > 0 {
                bucket.window_minutes = acc.window_minutes;
            }
            if active_reset > 0 && (bucket.resets_at_ms == 0 || active_reset < bucket.resets_at_ms) {
                bucket.expiring_remaining = if acc.recurring { 0.0 } else { acc.remaining };
            } else if active_reset > 0 && active_reset == bucket.resets_at_ms && !acc.recurring {
                bucket.expiring_remaining += acc.remaining;
            }
            bucket.resets_at_ms = min_positive(bucket.resets_at_ms, active_reset);
            *fallback_reset = min_positive(*fallback_reset, acc.resets_at_ms);
        } else {
            buckets.push((
                PackageSummary {
                    code: acc.package_code,
                    name: acc.package_name,
                    sub_product_code: acc.sub_product_code,
                    total: acc.total,
                    used: acc.used,
                    remaining: acc.remaining,
                    count: 1,
                    recurring: acc.recurring,
                    window_minutes: acc.window_minutes,
                    resets_at_ms: active_reset,
                    expiring_remaining: if !acc.recurring && active_reset > 0 { acc.remaining } else { 0.0 },
                },
                acc.resets_at_ms,
            ));
        }
    }
    buckets
        .into_iter()
        .map(|(mut bucket, fallback_reset)| {
            if bucket.resets_at_ms == 0 {
                bucket.resets_at_ms = fallback_reset;
            }
            bucket
        })
        .collect()
}

fn approx_equal(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.01
}

fn bucket_matches_kind(kind: &str, bucket: &PackageSummary<'_>) -> bool {
    let sub = bucket.sub_product_code.to_ascii_lowercase();
    let name = bucket.name.to_ascii_lowercase();
    match kind {
        "plan_base" => bucket.recurring && !sub.contains("bonus") && !sub.contains("addon"),
        "plan_bonus" => !bucket.recurring && (sub.contains("plan_bonus") || name.contains("套餐赠送")),
        "addon" => sub.contains("addon") || name.contains("购买") || name.contains("加油"),
        "benefit" => {
            !bucket.recurring
                && (sub.contains("bonus")
                    || name.contains("裂变")
                    || name.contains("奖励")
                    || name.contains("赠送")
                    || name.contains("补偿"))
        }
        _ => false,
    }
}

fn match_group_timing(
    kind: &str,
    total: f64,
    count: Option<usize>,
    summaries: &[PackageSummary<'_>],
    used_indices: &mut [bool],
) -> (i64, i64, f64) {
    // Prefer an exact total + package-count match before heuristic kind grouping
    let exact_idx = summaries
        .iter()
        .enumerate()
        .filter(|(idx, _)| !used_indices[*idx])
        .find(|(_, bucket)| {
            approx_equal(bucket.total, total)
                && count.is_some_and(|c| bucket.count == c)
                && bucket_matches_kind(kind, bucket)
        })
        .or_else(|| {
            summaries
                .iter()
                .enumerate()
                .filter(|(idx, _)| !used_indices[*idx])
                .find(|(_, bucket)| {
                    approx_equal(bucket.total, total) && count.is_some_and(|c| bucket.count == c)
                })
        })
        .map(|(idx, _)| idx);

    if let Some(idx) = exact_idx {
        used_indices[idx] = true;
        return (summaries[idx].window_minutes, summaries[idx].resets_at_ms, summaries[idx].expiring_remaining);
    }

    let mut window_minutes = 0;
    let mut resets_at_ms = 0;
    let mut expiring_remaining = 0.0;
    for (idx, bucket) in summaries.iter().enumerate() {
        if used_indices[idx] {
            continue;
        }
        let matches = bucket_matches_kind(kind, bucket) || (kind == "plan_base" && bucket.recurring);
        if matches {
            used_indices[idx] = true;
            if window_minutes == 0 && bucket.window_minutes > 0 {
                window_minutes = bucket.window_minutes;
            }
            if bucket.resets_at_ms > 0 && (resets_at_ms == 0 || bucket.resets_at_ms < resets_at_ms) {
                expiring_remaining = bucket.expiring_remaining;
            } else if bucket.resets_at_ms > 0 && bucket.resets_at_ms == resets_at_ms {
                expiring_remaining += bucket.expiring_remaining;
            }
            resets_at_ms = min_positive(resets_at_ms, bucket.resets_at_ms);
        }
    }
    (window_minutes, resets_at_ms, expiring_remaining)
}

fn credit_group_fallback_label(kind: &str) -> &'static str {
    match kind {
        "plan_base" => "Plan credits",
        "plan_bonus" => "Bonus credits",
        "addon" => "Purchased credits",
        "benefit" => "Reward credits",
        _ => "Credits",
    }
}

fn credit_group_samples(body: &Value, summaries: &[PackageSummary<'_>]) -> Vec<Value> {
    if body.get("code").and_then(Value::as_i64) != Some(0) {
        return Vec::new();
    }
    let Some(groups) = body.pointer("/data/CreditGroups").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut used_indices = vec![false; summaries.len()];
    groups
        .iter()
        .enumerate()
        .filter_map(|(i, group)| {
            if group
                .get("CapacityUnit")
                .and_then(Value::as_str)
                .is_some_and(|unit| !unit.eq_ignore_ascii_case("credits"))
            {
                return None;
            }
            let total = number(group.get("CycleTotalCapacity"))?;
            let used = number(group.get("CycleUsedCapacity"))
                .or_else(|| Some(total - number(group.get("CycleRemainCapacity"))?))?;
            if total <= 0.0 || used < 0.0 {
                return None;
            }
            let remaining = number(group.get("CycleRemainCapacity")).unwrap_or((total - used).max(0.0));
            let kind = group
                .get("Kind")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let label = group
                .get("Name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| credit_group_fallback_label(kind));
            let count = group
                .get("TotalCount")
                .and_then(Value::as_u64)
                .and_then(|v| usize::try_from(v).ok());
            let (window_minutes, resets_at_ms, expiring_remaining) =
                match_group_timing(kind, total, count, summaries, &mut used_indices);
            let id = if kind.is_empty() {
                format!("credit_group_{i}")
            } else {
                format!("credit_group_{kind}")
            };
            Some(json!({
                "used_percent": (used / total * 100.0).clamp(0.0, 100.0),
                "window_minutes": window_minutes,
                "resets_at_ms": resets_at_ms,
                "expiring_remaining": expiring_remaining,
                "actual_total": total,
                "actual_used": used,
                "actual_remaining": remaining,
                "label": label,
                "id": id,
            }))
        })
        .collect()
}

fn summary_packages_with_resource(body: &Value, summaries: &[PackageSummary<'_>]) -> Vec<Value> {
    if body.get("code").and_then(Value::as_i64) != Some(0) {
        return Vec::new();
    }
    let Some(packages) = body.pointer("/data/Packages").and_then(Value::as_array) else {
        return Vec::new();
    };
    packages
        .iter()
        .enumerate()
        .filter_map(|(i, package)| {
            if package
                .get("CapacityUnit")
                .and_then(Value::as_str)
                .is_some_and(|unit| !unit.eq_ignore_ascii_case("credits"))
            {
                return None;
            }
            let total = number(package.get("CycleTotalCapacity"))?;
            let used = number(package.get("CycleUsedCapacity"))
                .or_else(|| Some(total - number(package.get("CycleRemainCapacity"))?))?;
            if total <= 0.0 || used < 0.0 {
                return None;
            }
            let remaining = number(package.get("CycleRemainCapacity")).unwrap_or((total - used).max(0.0));
            let code = package
                .get("PackageCode")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let matched = (!code.is_empty())
                .then(|| summaries.iter().find(|s| s.code == code))
                .flatten();
            let label = matched
                .map(|s| s.name)
                .or_else(|| (!code.is_empty()).then_some(code))
                .unwrap_or("Credits");
            let window_minutes = matched.map_or(0, |s| s.window_minutes);
            let resets_at_ms = matched.map_or(0, |s| s.resets_at_ms);
            Some(json!({
                "used_percent": (used / total * 100.0).clamp(0.0, 100.0),
                "window_minutes": window_minutes,
                "resets_at_ms": resets_at_ms,
                "expiring_remaining": matched.map_or(0.0, |s| s.expiring_remaining),
                "actual_total": total,
                "actual_used": used,
                "actual_remaining": remaining,
                "label": label,
                "id": format!("summary_{i}"),
            }))
        })
        .collect()
}

fn summary_samples(body: &Value) -> Vec<Value> {
    summary_packages_with_resource(body, &[])
}

fn aggregated_resource_samples(body: &Value) -> Vec<Value> {
    let raw = samples(body);
    let grouped = package_summaries(body);
    if grouped.is_empty() || grouped.len() >= raw.len() {
        return raw;
    }
    grouped
        .into_iter()
        .enumerate()
        .map(|(i, bucket)| {
            json!({
                "used_percent": (bucket.used / bucket.total * 100.0).clamp(0.0, 100.0),
                "window_minutes": bucket.window_minutes,
                "resets_at_ms": bucket.resets_at_ms,
                "expiring_remaining": bucket.expiring_remaining,
                "actual_total": bucket.total,
                "actual_used": bucket.used,
                "actual_remaining": bucket.remaining,
                "label": bucket.name,
                "id": format!("package_group_{i}"),
            })
        })
        .collect()
}

fn combined_samples(summary: Option<&Value>, resource: Option<&Value>) -> Vec<Value> {
    let pkg_summaries = resource.map(package_summaries).unwrap_or_default();
    if let Some(summary_body) = summary {
        let groups = credit_group_samples(summary_body, &pkg_summaries);
        if !groups.is_empty() {
            return groups;
        }
        let pkgs = summary_packages_with_resource(summary_body, &pkg_summaries);
        if !pkgs.is_empty() {
            return pkgs;
        }
    }
    resource.map(aggregated_resource_samples).unwrap_or_default()
}

fn enterprise_samples(body: &Value) -> Vec<Value> {
    if body.get("code").and_then(Value::as_i64) != Some(0) {
        return Vec::new();
    }
    let Some(data) = body.get("data") else {
        return Vec::new();
    };
    let Some(total) = number(data.get("limitNum")) else {
        return Vec::new();
    };
    let Some(used) = number(data.get("credit")) else {
        return Vec::new();
    };
    if total <= 0.0 || used < 0.0 {
        return Vec::new();
    }
    let start = millis(data.get("cycleStartTime"));
    let end = millis(data.get("cycleEndTime"));
    let minutes = if start > 0 && end > start {
        (end - start) / 60_000
    } else {
        0
    };
    vec![
        json!({"used_percent": (used / total * 100.0).clamp(0.0, 100.0), "window_minutes": minutes, "resets_at_ms": end, "label": "Enterprise credits", "id": "enterprise"}),
    ]
}

fn request(session: &Session, path: &str) -> Result<Value, String> {
    request_with_body(session, path, &json!({}))
}

fn request_with_body(session: &Session, path: &str, body: &Value) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(6))
        .build();
    let mut req = agent
        .post(&format!("{}{}", session.base, path))
        .set("Authorization", &format!("Bearer {}", session.token))
        .set("Content-Type", "application/json")
        .set("Accept", "application/json");
    if let Some(id) = &session.user_id {
        req = req.set("X-User-Id", id);
    }
    if let Some(id) = &session.enterprise_id {
        req = req.set("X-Enterprise-Id", id).set("X-Tenant-Id", id);
    }
    if let Some(domain) = session.base.strip_prefix("https://") {
        req = req.set("X-Domain", domain).set("User-Agent", "WorkBuddy");
    }
    req.send_json(body)
        .map_err(|e| match e {
            ureq::Error::Status(status, _) => format!("HTTP {status}"),
            _ => "Network request failed".to_owned(),
        })?
        .into_json()
        .map_err(|_| "Invalid response".to_owned())
}

fn ipc_checkin_done() -> bool {
    super::orlaya_workbuddy_ipc::request("/billing/meter/checkin-activity-status", &json!({}))
        .filter(|value| value.get("code").and_then(Value::as_i64) == Some(0))
        .and_then(|value| {
            value
                .pointer("/data/today_checked_in")
                .and_then(Value::as_bool)
        })
        == Some(true)
}

fn append_checkin_marker(rows: &mut Vec<Value>, checked_in: bool) {
    if checked_in {
        rows.push(json!({"id": "checkin", "label": "Checked in"}));
    }
}

fn oauth_post_with_retry(
    tool: &str,
    path: &str,
    body: &Value,
) -> Result<super::orlaya_workbuddy_oauth::HttpResponse, String> {
    let session = super::orlaya_workbuddy_oauth::fresh_session_with(None, tool, false, None)
        .ok_or_else(|| "WorkBuddy authorization expired; please re-authorize in browser".to_owned())?;
    let resp = super::orlaya_workbuddy_oauth::post_json(&session, path, body)?;
    if super::orlaya_workbuddy_oauth::is_invalid_token_response(&resp) {
        if let Some(refreshed) = super::orlaya_workbuddy_oauth::fresh_session_with(
            None,
            tool,
            true,
            Some(&session.access_token),
        ) {
            return super::orlaya_workbuddy_oauth::post_json(&refreshed, path, body);
        }
    }
    Ok(resp)
}

fn oauth_checkin_done(tool: &str) -> bool {
    let resp = oauth_post_with_retry(tool, "/v2/billing/meter/checkin-activity-status", &json!({}))
        .or_else(|_| oauth_post_with_retry(tool, "/billing/meter/checkin-activity-status", &json!({})));
    let Ok(resp) = resp else {
        return false;
    };
    if super::orlaya_workbuddy_oauth::response_code(&resp) == Some(1001) {
        return true;
    }
    (200..300).contains(&resp.status)
        && super::orlaya_workbuddy_oauth::response_code(&resp) == Some(0)
        && resp
            .body
            .as_ref()
            .and_then(|v| v.pointer("/data/today_checked_in"))
            .and_then(Value::as_bool)
            == Some(true)
}

fn oauth_fetch(tool: &str, meter_body: &Value) -> Vec<Value> {
    let Some(session) = super::orlaya_workbuddy_oauth::fresh_session_with(None, tool, false, None) else {
        return Vec::new();
    };
    if session.enterprise_id.is_some() {
        let path = format!("{}/meter/get-enterprise-user-usage", session.prefix);
        if let Ok(resp) = oauth_post_with_retry(tool, &path, &json!({})) {
            if (200..300).contains(&resp.status) {
                if let Some(body) = resp.body.as_ref() {
                    let mut rows = enterprise_samples(body);
                    if !rows.is_empty() {
                        if tool == "workbuddy_cn" {
                            append_checkin_marker(&mut rows, oauth_checkin_done(tool));
                        }
                        return rows;
                    }
                }
            }
        }
    }
    let summary = oauth_post_with_retry(tool, "/billing/meter/get-user-resource-summary", &json!({}))
        .ok()
        .filter(|resp| (200..300).contains(&resp.status))
        .and_then(|resp| resp.body);
    let path = format!("{}/meter/get-user-resource", session.prefix);
    let body = if tool == "workbuddy_cn" {
        meter_body.clone()
    } else {
        json!({})
    };
    let resource_resp = oauth_post_with_retry(tool, &path, &body).and_then(|resp| {
        if session.prefix == "/billing" && resp.status == 404 {
            oauth_post_with_retry(tool, "/v2/billing/meter/get-user-resource", &body)
        } else {
            Ok(resp)
        }
    });
    let resource = resource_resp
        .ok()
        .filter(|resp| (200..300).contains(&resp.status))
        .and_then(|resp| resp.body);
    let mut rows = combined_samples(summary.as_ref(), resource.as_ref());
    if !rows.is_empty() && tool == "workbuddy_cn" {
        append_checkin_marker(&mut rows, oauth_checkin_done(tool));
    }
    rows
}

pub(super) fn fetch(tool: &str) -> Vec<Value> {
    let meter_body = json!({
        "PageNumber": 1, "PageSize": 200, "ProductCode": "p_tcaca",
        "Status": [0, 3], "OnlyValidPeriod": true, "NeedInUsage": true,
    });
    if matches!(tool, "workbuddy" | "workbuddy_cn")
        && super::orlaya_workbuddy_oauth::access_mode(tool)
            == super::orlaya_workbuddy_oauth::AccessMode::Browser
    {
        if !super::orlaya_workbuddy_oauth::has_valid_oauth(tool) {
            return Vec::new();
        }
        return oauth_fetch(tool, &meter_body);
    }
    if tool == "workbuddy_cn" {
        let summary = super::orlaya_workbuddy_ipc::request(
            "/billing/meter/get-user-resource-summary",
            &json!({}),
        );
        let resource =
            super::orlaya_workbuddy_ipc::request("/billing/meter/get-user-resource", &meter_body);
        let mut rows = combined_samples(summary.as_ref(), resource.as_ref());
        if !rows.is_empty() {
            append_checkin_marker(&mut rows, ipc_checkin_done());
            return rows;
        }
    }
    let Some(session) = session(tool) else {
        return Vec::new();
    };
    if session.enterprise_id.is_some() {
        let path = format!("{}/meter/get-enterprise-user-usage", session.prefix);
        if let Ok(body) = request(&session, &path) {
            let rows = enterprise_samples(&body);
            if !rows.is_empty() {
                return rows;
            }
        }
    }
    let summary = if tool == "workbuddy" || tool == "workbuddy_cn" {
        request(&session, "/billing/meter/get-user-resource-summary").ok()
    } else {
        None
    };
    let path = format!("{}/meter/get-user-resource", session.prefix);
    let body = if tool == "workbuddy_cn" {
        meter_body
    } else {
        json!({})
    };
    let resource = request_with_body(&session, &path, &body)
        .or_else(|e| {
            if session.prefix == "/billing" && e == "HTTP 404" {
                request_with_body(&session, "/v2/billing/meter/get-user-resource", &body)
            } else {
                Err(e)
            }
        })
        .ok();
    combined_samples(summary.as_ref(), resource.as_ref())
}

fn ipc_checkin_with<F>(mut request: F) -> Option<Result<(bool, String), String>>
where
    F: FnMut(&str) -> Option<Value>,
{
    let status = request("/billing/meter/checkin-activity-status")?;
    if status.get("code").and_then(Value::as_i64) != Some(0) {
        return Some(Err("WorkBuddy check-in status is unavailable".into()));
    }
    let data = status.get("data");
    match data
        .and_then(|value| value.get("today_checked_in"))
        .and_then(Value::as_bool)
    {
        Some(true) => return Some(Ok((true, "Already checked in today".into()))),
        Some(false) => {}
        None => return Some(Err("WorkBuddy check-in status is incomplete".into())),
    }
    if data
        .and_then(|value| value.get("active"))
        .and_then(Value::as_bool)
        != Some(true)
    {
        return Some(Err("WorkBuddy check-in is not available".into()));
    }
    let claim = request("/billing/meter/daily-checkin");
    if claim
        .as_ref()
        .and_then(|value| value.get("code"))
        .and_then(Value::as_i64)
        != Some(0)
    {
        return Some(Err(
            "WorkBuddy did not confirm check-in; refresh status before retrying".into(),
        ));
    }
    let confirmed = request("/billing/meter/checkin-activity-status")
        .filter(|value| value.get("code").and_then(Value::as_i64) == Some(0))
        .and_then(|value| {
            value
                .pointer("/data/today_checked_in")
                .and_then(Value::as_bool)
        })
        == Some(true);
    Some(if confirmed {
        Ok((true, "Checked in today".into()))
    } else {
        Err("WorkBuddy did not confirm check-in; refresh status before retrying".into())
    })
}

pub(super) fn ipc_checkin() -> Option<Result<(bool, String), String>> {
    ipc_checkin_with(|path| super::orlaya_workbuddy_ipc::request(path, &json!({})))
}

fn has_encrypted_session(tool: &str) -> bool {
    auth_paths(tool).into_iter().any(|path| {
        let Ok(bytes) = std::fs::read(path) else {
            return false;
        };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            return false;
        };
        value.pointer("/auth/accessToken/$wbEncrypted").is_some()
    })
}

fn checkin_with_client_state(
    tool: &str,
    plain_session: Option<Session>,
    requires_running_client: bool,
) -> Result<(bool, String), String> {
    if tool != "workbuddy_cn" {
        return Err("Check-in is unavailable for this tool".to_owned());
    }
    let Some(session) = plain_session else {
        if requires_running_client {
            return Err(
                "WorkBuddy is not running; open the WorkBuddy app and try again".to_owned(),
            );
        }
        return Err("WorkBuddy credentials unavailable".to_owned());
    };
    let response = request(&session, "/v2/billing/meter/daily-checkin")?;
    if response.get("code").and_then(Value::as_i64) == Some(0) {
        Ok((true, "Check-in completed".to_owned()))
    } else {
        Err("Check-in was rejected by WorkBuddy".to_owned())
    }
}

fn oauth_checkin_with<F>(mut request: F) -> Result<(bool, String), String>
where
    F: FnMut(&str) -> Result<super::orlaya_workbuddy_oauth::HttpResponse, String>,
{
    let status = request("/v2/billing/meter/checkin-activity-status")?;
    if status.status == 401 {
        return Err("WorkBuddy authorization expired; please re-authorize in browser".to_owned());
    }
    let status_code = super::orlaya_workbuddy_oauth::response_code(&status);
    if status_code == Some(1001) {
        return Ok((true, "Already checked in today".to_owned()));
    }
    if !(200..300).contains(&status.status) || status_code != Some(0) {
        return Err("WorkBuddy check-in status is unavailable".to_owned());
    }
    let data = status.body.as_ref().and_then(|v| v.get("data"));
    match data
        .and_then(|value| value.get("today_checked_in"))
        .and_then(Value::as_bool)
    {
        Some(true) => return Ok((true, "Already checked in today".to_owned())),
        Some(false) => {}
        None => return Err("WorkBuddy check-in status is incomplete".to_owned()),
    }
    if data
        .and_then(|value| value.get("active"))
        .and_then(Value::as_bool)
        != Some(true)
    {
        return Err("WorkBuddy check-in is not available".to_owned());
    }

    let claim = request("/v2/billing/meter/daily-checkin")?;
    let claim_code = super::orlaya_workbuddy_oauth::response_code(&claim);
    if claim_code == Some(1001) {
        return Ok((true, "Already checked in today".to_owned()));
    }
    if claim_code == Some(1002) {
        return Err("WorkBuddy check-in is not available for this account".to_owned());
    }
    if claim_code == Some(1003) {
        return Err("WorkBuddy check-in is not available".to_owned());
    }
    if claim.status == 401 {
        // Distinguish bare 401 (desktop app environment required) from expired token
        let summary_ok = request("/billing/meter/get-user-resource-summary")
            .is_ok_and(|resp| {
                (200..300).contains(&resp.status)
                    && super::orlaya_workbuddy_oauth::response_code(&resp) == Some(0)
            });
        if summary_ok {
            return Err(
                "WorkBuddy check-in requires the WorkBuddy desktop app for this account; switch to Desktop mode or open WorkBuddy"
                    .to_owned(),
            );
        }
        return Err("WorkBuddy authorization expired; please re-authorize in browser".to_owned());
    }
    if !(200..300).contains(&claim.status) || claim_code != Some(0) {
        return Err(
            "WorkBuddy did not confirm check-in; refresh status before retrying".to_owned(),
        );
    }

    let confirmed = request("/v2/billing/meter/checkin-activity-status")
        .ok()
        .filter(|resp| {
            (200..300).contains(&resp.status)
                && super::orlaya_workbuddy_oauth::response_code(resp) == Some(0)
        })
        .and_then(|resp| {
            resp.body
                .as_ref()
                .and_then(|v| v.pointer("/data/today_checked_in"))
                .and_then(Value::as_bool)
        })
        == Some(true);
    if confirmed {
        Ok((true, "Checked in today".to_owned()))
    } else {
        Err("WorkBuddy did not confirm check-in; refresh status before retrying".to_owned())
    }
}

fn oauth_checkin(tool: &str) -> Result<(bool, String), String> {
    oauth_checkin_with(|path| oauth_post_with_retry(tool, path, &json!({})))
}

pub(super) fn client_offline(tool: &str) -> bool {
    if tool != "workbuddy_cn" {
        return false;
    }
    if super::orlaya_workbuddy_oauth::access_mode(tool)
        != super::orlaya_workbuddy_oauth::AccessMode::Desktop
    {
        return false;
    }
    session(tool).is_none()
        && (super::orlaya_workbuddy_ipc::has_endpoint_discovery() || has_encrypted_session(tool))
}

fn checkin_for_mode<I, O, D>(
    tool: &str,
    auth: &super::orlaya_workbuddy_oauth::AuthStatus,
    mut run_ipc: I,
    mut run_oauth: O,
    mut run_desktop_file: D,
) -> Result<(bool, String), String>
where
    I: FnMut() -> Option<Result<(bool, String), String>>,
    O: FnMut() -> Result<(bool, String), String>,
    D: FnMut() -> Result<(bool, String), String>,
{
    if tool != "workbuddy_cn" {
        return Err("Check-in is unavailable for this tool".to_owned());
    }
    match auth.mode {
        super::orlaya_workbuddy_oauth::AccessMode::Browser => {
            if auth.authorized {
                run_oauth()
            } else if auth.expired {
                Err("WorkBuddy authorization expired; please re-authorize in browser".to_owned())
            } else {
                Err("WorkBuddy browser authorization is required; sign in in browser first".to_owned())
            }
        }
        super::orlaya_workbuddy_oauth::AccessMode::Desktop => {
            if let Some(res) = run_ipc() {
                return res;
            }
            run_desktop_file()
        }
    }
}

pub(super) fn checkin(tool: &str) -> Result<(bool, String), String> {
    let auth = super::orlaya_workbuddy_oauth::auth_status(tool);
    checkin_for_mode(
        tool,
        &auth,
        ipc_checkin,
        || oauth_checkin(tool),
        || checkin_with_client_state(tool, session(tool), client_offline(tool)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_scoped_to_the_correct_product_and_reject_envelopes() {
        let cn = json!({"auth":{"accessToken":"example","domain":"www.workbuddy.cn"},"account":{"uid":"u"}});
        assert!(session_from_json("workbuddy_cn", &cn).is_some());
        assert!(session_from_json("workbuddy", &cn).is_none());
        let encrypted =
            json!({"auth":{"accessToken":{"$wbEncrypted":1},"domain":"www.workbuddy.ai"}});
        assert!(session_from_json("workbuddy", &encrypted).is_none());
        let malicious = json!({"auth":{"accessToken":"example","domain":"evil.example"}});
        assert!(session_from_json("codebuddy", &malicious).is_none());
    }

    #[test]
    fn reads_unwrapped_resource_accounts_with_remaining_credits() {
        let body = json!({"Response":{"Data":{"Accounts":[
            {"CapacitySize": 100, "CapacityRemainPrecise": "73.5"}
        ]}}});
        let rows = samples(&body);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["used_percent"], 26.5);
    }

    #[test]
    fn parses_credit_packages_and_rejects_invalid_totals() {
        let body = json!({"code":0,"data":{"Response":{"Data":{"Accounts":[
            {"PackageName":"Monthly","CycleCapacityUsedPrecise":"25","CycleCapacitySizePrecise":"100","CycleStartTime":1700000000000_i64,"CycleEndTime":1702592000000_i64,"DeductionEndTime":1710000000000_i64},
            {"CapacityUsed":5,"CapacitySize":10,"CycleEndTime":1702592000000_i64,"DeductionEndTime":1702592000000_i64},
            {"CapacityUsed":1,"CapacitySize":0}
        ]}}}});
        let rows = samples(&body);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["used_percent"], 25.0);
        assert_eq!(rows[0]["window_minutes"], 43200);
        assert_eq!(rows[1]["used_percent"], 50.0);
        assert_eq!(rows[1]["window_minutes"], 0);
        assert!(samples(&json!({"code":1,"data":body["data"]})).is_empty());
    }
    #[test]
    fn parses_summary_and_enterprise_usage() {
        let summary = json!({"code":0,"data":{"Packages":[{"PackageCode":"base","CapacityUnit":"credits","CycleTotalCapacity":"100","CycleUsedCapacity":"30"},{"CapacityUnit":"tokens","CycleTotalCapacity":100,"CycleUsedCapacity":20}]}});
        let rows = summary_samples(&summary);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["used_percent"], 30.0);
        let without_unit = json!({"code":0,"data":{"Packages":[{"PackageCode":"base","CycleTotalCapacity":100,"CycleRemainCapacity":65}]}});
        assert_eq!(summary_samples(&without_unit)[0]["used_percent"], 35.0);
        let enterprise = json!({"code":0,"data":{"limitNum":2000,"credit":500}});
        assert_eq!(enterprise_samples(&enterprise)[0]["used_percent"], 25.0);
        assert!(
            enterprise_samples(&json!({"code":0,"data":{"limitNum":-1,"credit":500}})).is_empty()
        );
    }

    #[test]
    fn ipc_checkin_does_not_retry_a_possibly_sent_claim() {
        let mut calls = Vec::new();
        let result = ipc_checkin_with(|path| {
            calls.push(path.to_string());
            if calls.len() == 1 {
                Some(json!({"code":0,"data":{"active":true,"today_checked_in":false}}))
            } else {
                None
            }
        });
        assert!(matches!(result, Some(Err(_))));
        assert_eq!(
            calls,
            [
                "/billing/meter/checkin-activity-status",
                "/billing/meter/daily-checkin"
            ]
        );
    }

    #[test]
    fn ipc_checkin_skips_completed_or_inactive_days() {
        let mut calls = 0;
        let result = ipc_checkin_with(|_| {
            calls += 1;
            Some(json!({"code":0,"data":{"today_checked_in":true}}))
        });
        assert!(matches!(result, Some(Ok((true, _)))));
        assert_eq!(calls, 1);
        let result = ipc_checkin_with(|_| {
            Some(json!({"code":0,"data":{"active":false,"today_checked_in":false}}))
        });
        assert!(matches!(result, Some(Err(_))));
    }

    #[test]
    fn ipc_checkin_confirms_the_claim_with_a_fresh_status() {
        let mut calls = Vec::new();
        let result = ipc_checkin_with(|path| {
            calls.push(path.to_string());
            match calls.len() {
                1 => Some(json!({"code":0,"data":{"active":true,"today_checked_in":false}})),
                2 => Some(json!({"code":0})),
                3 => Some(json!({"code":0,"data":{"today_checked_in":true}})),
                _ => panic!("unexpected request"),
            }
        });
        assert!(matches!(result, Some(Ok((true, _)))));
        assert_eq!(calls.len(), 3);
    }

    #[test]
    fn parses_tencent_wall_clock_timestamps_as_utc_plus_8() {
        let expected = chrono::DateTime::parse_from_rfc3339("2026-12-31T23:59:59+08:00")
            .unwrap()
            .timestamp_millis();
        assert_eq!(
            millis(Some(&json!("2026-12-31 23:59:59"))),
            expected
        );
        assert_eq!(millis(Some(&json!("invalid-date"))), 0);
    }

    #[test]
    fn combines_credit_groups_with_readable_names_counts_and_earliest_reset_times() {
        let summary = json!({
            "code": 0,
            "data": {
                "Packages": [
                    { "PackageCode": "TCACA_code_007_nzdH5h4Nl0", "CapacityUnit": "credits", "CycleTotalCapacity": "3156", "CycleRemainCapacity": "3156", "CycleUsedCapacity": "0", "TotalCount": 2 },
                    { "PackageCode": "TCACA_code_008_cfWoLwvjU4", "CapacityUnit": "credits", "CycleTotalCapacity": "500", "CycleRemainCapacity": "500", "CycleUsedCapacity": "0", "TotalCount": 1 }
                ],
                "CreditGroups": [
                    { "Kind": "plan_base", "Name": "套餐基础积分", "CapacityUnit": "credits", "CycleTotalCapacity": "500", "CycleRemainCapacity": "500", "CycleUsedCapacity": "0", "TotalCount": 1 },
                    { "Kind": "plan_bonus", "Name": "套餐赠送积分", "CapacityUnit": "credits", "CycleTotalCapacity": "0", "CycleRemainCapacity": "0", "CycleUsedCapacity": "0", "TotalCount": 0 },
                    { "Kind": "benefit", "Name": "平台奖励积分", "CapacityUnit": "credits", "CycleTotalCapacity": "3156", "CycleRemainCapacity": "3156", "CycleUsedCapacity": "0", "TotalCount": 2 }
                ]
            }
        });
        let resource = json!({
            "code": 0,
            "data": {
                "Response": {
                    "Data": {
                        "Accounts": [
                            {
                                "PackageCode": "TCACA_code_007_nzdH5h4Nl0",
                                "PackageName": "CodeBuddy个人版国内运营裂变包",
                                "SubProductCode": "sp_tcaca_codebuddyide_bonus_pack",
                                "CycleStartTime": "2026-11-05 00:42:20",
                                "CycleEndTime": "2026-12-05 00:42:19",
                                "DeductionEndTime": 1796402539000_i64,
                                "CapacitySizePrecise": "100",
                                "CapacityRemainPrecise": "100",
                                "CapacityUsedPrecise": "0"
                            },
                            {
                                "PackageCode": "TCACA_code_007_nzdH5h4Nl0",
                                "PackageName": "CodeBuddy个人版国内运营裂变包",
                                "SubProductCode": "sp_tcaca_codebuddyide_bonus_pack",
                                "CycleStartTime": "2026-11-06 00:01:52",
                                "CycleEndTime": "2026-12-06 00:01:51",
                                "DeductionEndTime": 1796486511000_i64,
                                "CapacitySizePrecise": "3056",
                                "CapacityRemainPrecise": "3056",
                                "CapacityUsedPrecise": "0"
                            },
                            {
                                "PackageCode": "TCACA_code_008_cfWoLwvjU4",
                                "PackageName": "CodeBuddy个人体验版",
                                "SubProductCode": "sp_tcaca_codebuddy_ide",
                                "CycleStartTime": "2026-12-01 00:00:00",
                                "CycleEndTime": "2026-12-31 23:59:59",
                                "DeductionEndTime": 2033560426000_i64,
                                "CycleCapacitySizePrecise": "500",
                                "CycleCapacityRemainPrecise": "500",
                                "CycleCapacityUsedPrecise": "0"
                            }
                        ]
                    }
                }
            }
        });

        let rows = combined_samples(Some(&summary), Some(&resource));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["label"], "套餐基础积分");
        assert_eq!(rows[0]["actual_total"], 500.0);
        assert_eq!(rows[0]["actual_remaining"], 500.0);
        assert_eq!(rows[0]["window_minutes"], 44639);
        assert_eq!(rows[0]["expiring_remaining"], 0.0);
        assert_eq!(
            rows[0]["resets_at_ms"],
            millis(Some(&json!("2026-12-31 23:59:59")))
        );

        assert_eq!(rows[1]["label"], "平台奖励积分");
        assert_eq!(rows[1]["actual_total"], 3156.0);
        assert_eq!(rows[1]["actual_remaining"], 3156.0);
        assert_eq!(rows[1]["expiring_remaining"], 100.0);
        assert_eq!(rows[1]["window_minutes"], 0);
        assert_eq!(
            rows[1]["resets_at_ms"],
            millis(Some(&json!("2026-12-05 00:42:19")))
        );
    }

    #[test]
    fn resolves_package_names_when_credit_groups_are_absent_and_aggregates_duplicate_packages() {
        let summary_without_groups = json!({
            "code": 0,
            "data": {
                "Packages": [
                    { "PackageCode": "TCACA_code_007_nzdH5h4Nl0", "CapacityUnit": "credits", "CycleTotalCapacity": "300", "CycleRemainCapacity": "200", "CycleUsedCapacity": "100" }
                ]
            }
        });
        let resource = json!({
            "code": 0,
            "data": {
                "Response": {
                    "Data": {
                        "Accounts": [
                            { "PackageCode": "TCACA_code_007_nzdH5h4Nl0", "PackageName": "CodeBuddy赠送包", "CycleEndTime": "2026-12-05 00:42:19", "DeductionEndTime": 1796402539000_i64, "CapacitySize": 100, "CapacityUsed": 100, "CapacityRemain": 0 },
                            { "PackageCode": "TCACA_code_007_nzdH5h4Nl0", "PackageName": "CodeBuddy赠送包", "CycleEndTime": "2026-12-08 00:00:00", "DeductionEndTime": 1796661600000_i64, "CapacitySize": 200, "CapacityUsed": 0, "CapacityRemain": 200 }
                        ]
                    }
                }
            }
        });

        let rows = combined_samples(Some(&summary_without_groups), Some(&resource));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["label"], "CodeBuddy赠送包");
        assert_eq!(rows[0]["actual_remaining"], 200.0);
        assert_eq!(
            rows[0]["resets_at_ms"],
            millis(Some(&json!("2026-12-08 00:00:00")))
        );

        let fallback_rows = combined_samples(None, Some(&resource));
        assert_eq!(fallback_rows.len(), 1);
        assert_eq!(fallback_rows[0]["label"], "CodeBuddy赠送包");
        assert_eq!(fallback_rows[0]["actual_total"], 300.0);
        assert_eq!(fallback_rows[0]["actual_remaining"], 200.0);
    }

    #[test]
    fn explains_when_workbuddy_desktop_client_must_be_running_for_checkin() {
        let err = checkin_with_client_state("workbuddy_cn", None, true).unwrap_err();
        assert_eq!(
            err,
            "WorkBuddy is not running; open the WorkBuddy app and try again"
        );
        let missing = checkin_with_client_state("workbuddy_cn", None, false).unwrap_err();
        assert_eq!(missing, "WorkBuddy credentials unavailable");
    }

    #[test]
    fn oauth_checkin_distinguishes_bare_401_from_expired_token_and_confirms_claim() {
        let mut calls = Vec::new();
        let ok = oauth_checkin_with(|path| {
            calls.push(path.to_string());
            let body = match calls.len() {
                1 => json!({"code":0,"data":{"active":true,"today_checked_in":false}}),
                2 => json!({"code":0,"data":{"credit":5,"streak_days":1}}),
                3 => json!({"code":0,"data":{"today_checked_in":true}}),
                _ => panic!("unexpected call"),
            };
            Ok(super::super::orlaya_workbuddy_oauth::HttpResponse {
                status: 200,
                www_authenticate: None,
                body: Some(body),
            })
        })
        .unwrap();
        assert_eq!(ok, (true, "Checked in today".to_string()));
        assert_eq!(calls.len(), 3);

        let mut own_app_calls = 0;
        let own_app_err = oauth_checkin_with(|path| {
            own_app_calls += 1;
            match path {
                "/v2/billing/meter/checkin-activity-status" => Ok(
                    super::super::orlaya_workbuddy_oauth::HttpResponse {
                        status: 200,
                        www_authenticate: None,
                        body: Some(json!({"code":0,"data":{"active":true,"today_checked_in":false}})),
                    },
                ),
                "/v2/billing/meter/daily-checkin" => Ok(
                    super::super::orlaya_workbuddy_oauth::HttpResponse {
                        status: 401,
                        www_authenticate: None,
                        body: Some(json!({"code":401,"msg":"unauthorized"})),
                    },
                ),
                "/billing/meter/get-user-resource-summary" => Ok(
                    super::super::orlaya_workbuddy_oauth::HttpResponse {
                        status: 200,
                        www_authenticate: None,
                        body: Some(json!({"code":0,"data":{}})),
                    },
                ),
                _ => panic!("unexpected call {path}"),
            }
        })
        .unwrap_err();
        assert_eq!(own_app_calls, 3);
        assert!(own_app_err.contains("requires the WorkBuddy desktop app"));
    }

    #[test]
    fn routes_checkin_strictly_by_selected_mode_without_fallback() {
        let desktop_auth = super::super::orlaya_workbuddy_oauth::AuthStatus {
            mode: super::super::orlaya_workbuddy_oauth::AccessMode::Desktop,
            authorized: true,
            expired: false,
            account_label: Some("Alice".to_string()),
            expires_at_ms: None,
        };
        let desktop_err = checkin_for_mode(
            "workbuddy_cn",
            &desktop_auth,
            || None,
            || panic!("desktop mode must not fall back to browser oauth"),
            || Err("WorkBuddy is not running; open the WorkBuddy app and try again".to_string()),
        )
        .unwrap_err();
        assert_eq!(
            desktop_err,
            "WorkBuddy is not running; open the WorkBuddy app and try again"
        );

        let browser_unauth = super::super::orlaya_workbuddy_oauth::AuthStatus {
            mode: super::super::orlaya_workbuddy_oauth::AccessMode::Browser,
            authorized: false,
            expired: false,
            account_label: None,
            expires_at_ms: None,
        };
        let browser_err = checkin_for_mode(
            "workbuddy_cn",
            &browser_unauth,
            || panic!("browser mode must not fall back to desktop ipc"),
            || panic!("unauthenticated browser mode must not call oauth checkin"),
            || panic!("browser mode must not read desktop file"),
        )
        .unwrap_err();
        assert_eq!(
            browser_err,
            "WorkBuddy browser authorization is required; sign in in browser first"
        );
    }
}
