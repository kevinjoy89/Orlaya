import { makeKv } from "../helpers/kvStore.js";
import { getModelMeta } from "engine/config/providerModels.js";
import { stripThinkingSuffix } from "engine/utils/modelMarkers.js";
import { getProviderAlias, resolveProviderId } from "@/shared/constants/providers";
import {
  MODELS_DEV_URL,
  parseModelsDevData,
  setRuntimePricingCache,
  getRuntimePricingCache,
  getPricingForModel as resolveConstPricing,
  PROVIDER_PRICING,
  parseUsagePricingSnapshot,
  resolveKnownFreeUsageRate as resolveCatalogFreeUsageRate,
  resolveUsageRates as resolveCatalogUsageRates,
  usagePricingDate,
  type UsagePricingCatalog,
  type UsagePricingSnapshot,
  type UsageRateQuery,
} from "engine/providers/pricing.js";

export type { UsagePricingCatalog, UsageRate, UsageTokenRates } from "engine/providers/pricing.js";

const systemKv = makeKv("system");
const PRICING_KV_KEY = "models_dev_pricing";
const USAGE_SNAPSHOT_PREFIX = "models_dev_usage:";
const AUTO_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
const scheduledBackfills = new WeakSet<UsagePricingSnapshot>();

let isSyncing = false;
let isInitialized = false;

function scheduleUsageReferenceBackfill(snapshot: UsagePricingSnapshot) {
  if (scheduledBackfills.has(snapshot)) return;
  scheduledBackfills.add(snapshot);
  void import("./usageCostBackfill.js")
    .then(({ backfillUsageReferenceCosts }) => backfillUsageReferenceCosts(snapshot))
    .catch((error) => {
      scheduledBackfills.delete(snapshot);
      console.warn("[pricing] Failed to backfill usage reference costs:", error.message);
    });
}

/**
 * 从数据库初始化 models.dev 运行时定价缓存
 *
 * @returns {Promise<object|null>} 成功加载的定价缓存或 null
 */
async function ensureInitialized() {
  if (isInitialized) return getRuntimePricingCache();
  try {
    const saved = await systemKv.get(PRICING_KV_KEY);
    if (!isInitialized && saved && typeof saved === "object" && saved.byModel) {
      setRuntimePricingCache(saved);
    }
  } catch (e) {
    console.warn("[pricing] Failed to load cached models.dev pricing from localDb:", e.message);
  } finally {
    isInitialized = true;
  }
  return getRuntimePricingCache();
}

/**
 * 获取当前 models.dev 定价同步元信息
 *
 * @returns {Promise<object>} 包含数据源标识、最后更新时间、已收录模型数和同步状态
 */
export async function getModelsDevPricingMeta() {
  await ensureInitialized();
  const cache = getRuntimePricingCache();
  return {
    source: "models.dev",
    url: "https://models.dev",
    lastUpdated: cache?.lastUpdated || null,
    modelCount: cache?.modelCount || 0,
    isSyncing,
  };
}

/**
 * 从 models.dev 远程 API 同步最新模型定价并持久化到本地
 *
 * @param {boolean} force 是否强制同步（忽略冷却与已有数据）
 * @returns {Promise<object>} 同步结果对象
 */
export async function syncModelsDevPricing(force = false) {
  if (isSyncing) {
    const meta = await getModelsDevPricingMeta();
    return { success: false, message: "Sync already in progress", ...meta };
  }

  isSyncing = true;
  try {
    const response = await fetch(MODELS_DEV_URL, {
      signal: AbortSignal.timeout(15000),
      redirect: "error",
      headers: {
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const rawData = await response.json();
    const slimData = parseModelsDevData(rawData);
    if (!slimData.modelCount) throw new Error("models.dev returned no priced models");
    const usage = parseUsagePricingSnapshot(rawData, slimData.lastUpdated.slice(0, 10));

    // Publish both catalog views only after the latest data and historical snapshot are saved together
    const saved = { ...slimData, usage };
    await systemKv.setMany({ [PRICING_KV_KEY]: saved, [USAGE_SNAPSHOT_PREFIX + usage.date]: usage });
    setRuntimePricingCache(saved);
    isInitialized = true;
    scheduleUsageReferenceBackfill(usage);

    return {
      success: true,
      lastUpdated: slimData.lastUpdated,
      modelCount: slimData.modelCount,
      isSyncing: false,
    };
  } catch (err) {
    console.warn("[pricing] Failed to sync pricing from models.dev:", err.message);
    const meta = await getModelsDevPricingMeta();
    return {
      success: false,
      error: err.message,
      lastUpdated: meta.lastUpdated,
      modelCount: meta.modelCount,
      isSyncing: false,
    };
  } finally {
    isSyncing = false;
  }
}

/**
 * Refresh pricing in the background when missing, expired, or on a new UTC day
 */
export function checkAndAutoSyncPricing() {
  ensureInitialized().then((cache) => {
    const last = cache?.lastUpdated ? new Date(cache.lastUpdated).getTime() : 0;
    const now = Date.now();
    if (cache?.usage) scheduleUsageReferenceBackfill(cache.usage);
    if (!cache?.usage || cache.usage.date < usagePricingDate(new Date(now).toISOString()) || now - last > AUTO_SYNC_INTERVAL_MS) {
      syncModelsDevPricing(false).catch(() => {});
    }
  }).catch(() => {});
}

/**
 * 获取当前定价信息与元数据（向后兼容 UI 与 API）
 *
 * @returns {Promise<object>}
 */
export async function getPricing() {
  await ensureInitialized();
  const meta = await getModelsDevPricingMeta();
  return {
    ...meta,
    providers: PROVIDER_PRICING,
  };
}

/**
 * 解析特定提供商及模型的定价费率
 *
 * @param {string} provider 提供商标识
 * @param {string} model 模型名称
 * @returns {Promise<object|null>} 费率对象或 null
 */
export async function getPricingForModel(provider, model) {
  if (!model) return null;
  await ensureInitialized();
  return resolveConstPricing(provider, model);
}

export async function getUsagePricingCatalog(timestamps: readonly string[] = []): Promise<UsagePricingCatalog> {
  const cache = await ensureInitialized();
  const latest: UsagePricingSnapshot | null = cache?.usage ?? null;
  if (!latest) return { latest, byDate: {} };
  const dates = new Set(timestamps.map(usagePricingDate).filter((date) => date && date <= latest.date));
  const entries = await Promise.all([...dates].map(async (date) => {
    const snapshot: UsagePricingSnapshot | null = date === latest?.date ? latest :
      await systemKv.get(USAGE_SNAPSHOT_PREFIX + date);
    return [date, snapshot] as const;
  }));
  return { latest, byDate: Object.fromEntries(entries) };
}

function pricingProviderId(provider: string | null | undefined) {
  return resolveProviderId(provider?.trim().toLowerCase());
}

/**
 * Resolve reference and channel usage rates with alias, upstream-model and thinking-suffix handling
 *
 * @param {UsagePricingCatalog} catalog Pricing catalog indexed by date
 * @param {UsageRateQuery} query Lookup parameters
 * @returns {{ reference: UsageRate | null; channel: UsageRate | null }} Resolved rate pair
 */
export function resolveUsageRates(catalog: UsagePricingCatalog, query: UsageRateQuery) {
  const provider = pricingProviderId(query.provider);
  const alias = provider && getProviderAlias(provider);
  const cleanModel = stripThinkingSuffix(query.model);
  const rawUpstream = alias
    ? (getModelMeta(alias, query.model) ?? getModelMeta(alias, cleanModel))?.upstreamModelId
    : undefined;
  const upstream = rawUpstream ? stripThinkingSuffix(rawUpstream) : undefined;
  const resolved = resolveCatalogUsageRates(catalog, { ...query, provider, model: upstream ?? cleanModel });
  if (!resolved.reference && upstream && upstream.toLowerCase() !== cleanModel.toLowerCase()) {
    const fallback = resolveCatalogUsageRates(catalog, { ...query, provider, model: cleanModel, allowChannel: false });
    if (fallback.reference) return { ...resolved, reference: fallback.reference };
  }
  return resolved;
}

export function resolveKnownFreeUsageRate(provider: string | null | undefined, model: string) {
  return resolveCatalogFreeUsageRate(pricingProviderId(provider), model);
}

/**
 * 历史手填保存方法兼容存根（已切换为 models.dev 标准源，不再支持手动覆写）
 *
 * @returns {Promise<object>}
 */
export async function updatePricing() {
  return await getPricing();
}

/**
 * 历史手填重置方法兼容存根
 *
 * @returns {Promise<object>}
 */
export async function resetPricing() {
  return await getPricing();
}

/**
 * 历史全量重置方法兼容存根
 *
 * @returns {Promise<object>}
 */
export async function resetAllPricing() {
  return await getPricing();
}
