import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { stripDeprecatedSettings } from "../helpers/deprecatedSettings.js";
import { pickProtectedSettings } from "../protectedSettings.js";

const DEFAULT_HEADROOM_URL = process.env.HEADROOM_URL || "http://localhost:8787";

export const DEFAULT_SETTINGS = {
  cloudEnabled: false,
  stickyRoundRobinLimit: 3,
  providerStrategies: {},
  quotaVisibility: {},
  comboStrategy: "fallback",
  comboStickyRoundRobinLimit: 1,
  comboStickyRespectRetries: false,
  comboStrategies: {},
  // 思考强度上限（自维护特性，ADR 0003）：{ "provider/model": ["low","medium","high","xhigh"] }
  effortCaps: {},
  // effort-aware 路由默认开；每 combo 可用 comboStrategies[name].effortAwareRoute 覆盖
  effortAwareRoute: true,
  // 用量统计周期口径：calendar 自然周期（今日/本周/本月/今年），rolling 滑动窗口（过去 24 小时/7/30/365 天）
  usagePeriodMode: "calendar",
  usageCostCurrency: "USD",
  // Mask account identities in the quick panel by default
  maskAccountInfo: true,
  // Starred quota project ids shared by the main window and the quick panel.
  // An empty list means the quick panel watches every enabled quota project.
  quotaWatchlist: [],
  // See DEFAULT_AUTO_RETRY in engine/services/autoRetry.ts for the full defaults
  autoRetry: {
    enabled: true,
    statusCodes: [429, 500, 502, 503, 504, 529],
    maxRetries: 20,
    memberRetries: 0,
    accountRetries: 0,
    intervalSeconds: 5,
    backoff: true,
    backoffMaxSeconds: 60,
    retryAfterMaxSeconds: 120,
    totalWaitBudgetSeconds: 600,
    rateLimitLockMaxSeconds: 120,
    rateLimitLockBaseSeconds: 2,
  },
  capacityAdapter: {
    vision: { enabled: true, roundRobin: false, models: [] },
    pdf: { enabled: false, roundRobin: false, models: [] },
    audioInput: { enabled: true, roundRobin: false, models: [] },
    videoInput: { enabled: false, roundRobin: false, models: [] },
  },
  requireLogin: true,
  requireApiKey: true,
  // The dashboard is published through a reverse proxy: the end user is
  // remote, so only the desktop app itself counts as a local client.
  trustedProxy: false,
  authMode: "password",
  ssoType: "oidc",
  oidcIssuerUrl: "",
  oidcClientId: "",
  oidcClientSecret: "",
  oidcScopes: "openid profile email",
  oidcLoginLabel: "Sign in with OIDC",
  samlEntryPoint: "",
  // New entity ID for the rebrand. Upgraded deployments keep their effective
  // issuer: migration 007 pins `urn:orlaya:sp` into blobs that relied on the
  // old default, and custom entity IDs are always preserved as stored.
  samlIssuer: "urn:orlaya:sp",
  samlCert: "",
  samlLoginLabel: "Sign in with SAML SSO",
  samlAttributeEmail: "email",
  samlAttributeName: "name",
  enableObservability: false,
  // 完整异常日志：开启后上游异常时把「发给 LLM 的请求体」与「LLM 返回的原文」
  // 全文写入实时日志（仅流式累积设 1MB 上限）。默认关，避免正常运行时刷屏。
  verboseErrorLog: false,
  observabilityBatchSize: 20,
  observabilityFlushIntervalMs: 5000,
  // 单字段落盘上限（KB）。写库时还会被 requestDetailsRepo.clampJsonSize 钳到 256KB 硬顶：
  // 该值可被历史版本或直接 PATCH 写成很大（线上实测 2048 = 2MB/字段 × 4 字段/行）。
  observabilityMaxJsonSize: 5,
  // 请求详情保留天数（0 = 永久保留）。超期记录由启动清理 + 每 6 小时一次的定时任务裁剪。
  observabilityRetentionDays: 7,
  // 请求脱敏（自维护特性，ADR 0005）：转发前检测并改写请求体中的敏感内容。
  // 默认 off——升级不改变流量行为。仅覆盖出站字节；本机 requestDetails 落盘
  // 仍是明文（那是独立的「落盘脱敏」，见 ADR 0005）。
  dlpMode: "off",
  dlpRules: [],
  dlpAllowExemptions: false,
  dlpKnownSecrets: true,
  outboundProxyEnabled: false,
  outboundProxyUrl: "",
  outboundNoProxy: "",
  rtkEnabled: true,
  headroomEnabled: false,
  headroomUrl: DEFAULT_HEADROOM_URL,
  headroomCompressUserMessages: false,
  headroomTimeoutMs: 3000,
  cavemanEnabled: false,
  cavemanLevel: "full",
  ponytailEnabled: false,
  ponytailLevel: "full",
  pxpipeEnabled: false,
  pxpipeAutoInstall: true,
  pxpipeMinChars: 25000,
  pxpipeTimeoutMs: 15000,
  // Per-provider user header overrides applied at dispatch: { [providerId]: { headers: {..} } }
  providerOverrides: {},
};

async function readRaw() {
  const db = await getAdapter();
  const row = db.get(`SELECT data FROM settings WHERE id = 1`);
  return row ? parseJson(row.data, {}) : {};
}

/**
 * Keep only non-empty string ids and drop duplicates, so a hand-edited or
 * legacy value can never widen or corrupt the quick panel watch scope.
 *
 * @param value Stored watchlist value of unknown shape
 * @return Normalized list of starred project ids
 */
export function normalizeQuotaWatchlist(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

// Merge raw settings with defaults; backward-compat for missing keys
export function mergeWithDefaults(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  for (const [key, defVal] of Object.entries(DEFAULT_SETTINGS)) {
    if (merged[key] === undefined) {
      if (
        key === "outboundProxyEnabled" &&
        typeof merged.outboundProxyUrl === "string" &&
        merged.outboundProxyUrl.trim()
      ) {
        merged[key] = true;
      } else {
        merged[key] = defVal;
      }
    }
  }
  if (merged.usageCostCurrency !== "USD" && merged.usageCostCurrency !== "CNY") {
    merged.usageCostCurrency = DEFAULT_SETTINGS.usageCostCurrency;
  }
  if (typeof merged.maskAccountInfo !== "boolean") {
    merged.maskAccountInfo = DEFAULT_SETTINGS.maskAccountInfo;
  }
  merged.quotaWatchlist = normalizeQuotaWatchlist(merged.quotaWatchlist);
  if (merged.capacityAdapter && typeof merged.capacityAdapter === "object") {
    for (const capKey of Object.keys(merged.capacityAdapter)) {
      const entry = merged.capacityAdapter[capKey];
      if (Array.isArray(entry?.models)) {
        entry.models = entry.models.map((m) =>
          m === "oc/mimo-v2.5-free" ? "oc/mimo-v2.6-flash-free" : m
        );
      }
    }
  }
  stripDeprecatedSettings(merged);
  return merged;
}

export async function getSettings() {
  const raw = await readRaw();
  return mergeWithDefaults(raw);
}

// Atomic read-merge-write inside transaction (prevents losing concurrent updates)
export async function updateSettings(updates) {
  const db = await getAdapter();
  let next;
  db.transaction(function () {
    const row = db.get(`SELECT data FROM settings WHERE id = 1`);
    const current = row ? parseJson(row.data, {}) : {};
    next = { ...current, ...updates };
    stripDeprecatedSettings(next);
    db.run(
      `INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
      [stringifyJson(next)],
    );
  });
  return mergeWithDefaults(next);
}

export async function isCloudEnabled() {
  const settings = await getSettings();
  return settings.cloudEnabled === true;
}

export async function getCloudUrl() {
  const settings = await getSettings();
  return (
    settings.cloudUrl ||
    process.env.CLOUD_URL ||
    process.env.ORLAYA_PUBLIC_CLOUD_URL ||
    ""
  );
}

export async function exportSettings() {
  return await readRaw();
}

/**
 * The protected values stored on this machine.
 *
 * Used to keep the local credentials out of an imported configuration: the
 * import restores configuration, not the password of the machine it came from.
 */
export async function getProtectedSettings(): Promise<Record<string, any>> {
  const raw = await readRaw();
  return pickProtectedSettings(raw);
}
