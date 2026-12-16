/**
 * Sanitized quota data adapters for the quick panel.
 *
 * Provider payloads and local-agent snapshots can contain account identity,
 * raw provider diagnostics and credential fields. The quick panel only keeps
 * the quota fields it renders and the minimal safe connection metadata.
 */
import { parseQuotaData, getQuotaCache } from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils";
import type {
  QuotaConnection,
  QuotaData,
  QuotaRow,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";

export const QUICK_PANEL_QUOTA_CACHE_KEY = "orlaya.quickPanel.quotaCache.v1";

export interface SafeQuotaData {
  quotas: QuotaRow[];
  noteType: string | null;
  cachedAt: string | null;
  isCachedSnapshot: boolean;
}

export interface QuotaCacheEntry {
  data: SafeQuotaData;
  fetchedAt: number;
  authRequired: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const SAFE_NOTE_TYPES = new Set([
  "none",
  "unlimited",
  "notreported",
  "noquota",
  "credentials",
  "auth",
  "parse",
  "perrequest",
  "metered",
  "unavailable",
]);

const STRING_ROW_FIELDS = ["name", "modelKey", "id", "currency"] as const;
const NUMBER_ROW_FIELDS = [
  "used",
  "total",
  "remaining",
  "remainingPercentage",
  "actualUsed",
  "actualTotal",
  "actualRemaining",
  "expiringRemaining",
  "windowMinutes",
  "monthlyCredits",
  "extraBalance",
  "packCount",
] as const;
const BOOLEAN_ROW_FIELDS = [
  "unlimited",
  "isCreditBalance",
  "recurring",
  "neverExpires",
] as const;

const SAFE_USERNAME_FIELDS = [
  "username",
  "githubLogin",
  "githubName",
  "githubEmail",
  "xingchiUsername",
  "openmindsUsername",
  "funtokenUsername",
  "u1s1Username",
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeNoteType(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return SAFE_NOTE_TYPES.has(value) ? value : null;
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? value : null;
}

/**
 * Copy only the allow-listed display fields from normalized quota rows.
 *
 * @param rows Untrusted normalized rows
 * @return Sanitized quota rows
 */
export function sanitizeQuotaRows(rows: unknown): QuotaRow[] {
  if (!Array.isArray(rows)) return [];
  const safeRows: QuotaRow[] = [];
  for (const candidate of rows) {
    const row = asRecord(candidate);
    if (!row) continue;
    const safe: Record<string, unknown> = {};
    for (const field of STRING_ROW_FIELDS) {
      const value = row[field];
      if (typeof value === "string") safe[field] = value.slice(0, 200);
    }
    for (const field of NUMBER_ROW_FIELDS) {
      const value = row[field];
      if (typeof value === "number" && Number.isFinite(value)) safe[field] = value;
    }
    for (const field of BOOLEAN_ROW_FIELDS) {
      const value = row[field];
      if (typeof value === "boolean") safe[field] = value;
    }
    if (typeof row.resetAt === "string") {
      safe.resetAt = normalizeTimestamp(row.resetAt);
    } else if (row.resetAt === null) {
      safe.resetAt = null;
    }
    safeRows.push(safe as QuotaRow);
  }
  return safeRows;
}

function buildSafeQuotaData(input: unknown, rows: unknown): SafeQuotaData {
  const record = asRecord(input);
  return {
    quotas: sanitizeQuotaRows(rows),
    noteType: normalizeNoteType(record?.noteType),
    cachedAt: normalizeTimestamp(record?.cachedAt),
    isCachedSnapshot: record?.isCachedSnapshot === true,
  };
}

/**
 * Normalize a raw provider usage payload into safe quota data.
 *
 * @param provider Provider id used to pick the existing quota parser
 * @param raw Raw provider usage response
 * @return Sanitized quota data without raw diagnostics or credentials
 */
export function sanitizeProviderQuota(provider: string, raw: unknown): SafeQuotaData {
  const record = asRecord(raw);
  if (!record) return { quotas: [], noteType: null, cachedAt: null, isCachedSnapshot: false };
  let parsed: unknown = [];
  try {
    parsed = parseQuotaData(provider, record);
  } catch {
    parsed = [];
  }
  return buildSafeQuotaData(record, parsed);
}

/**
 * Normalize a local-agent quota payload (the Rust snapshot already returns
 * normalized rows) into safe quota data.
 *
 * @param raw Local snapshot QuotaData entry
 * @return Sanitized quota data
 */
export function sanitizeLocalQuota(raw: unknown): SafeQuotaData {
  const record = asRecord(raw);
  if (!record) return { quotas: [], noteType: null, cachedAt: null, isCachedSnapshot: false };
  return buildSafeQuotaData(record, record.quotas);
}

/**
 * Keep only the connection fields needed by the quota view; credentials and
 * proxy URLs are dropped.
 *
 * @param raw Provider connection list item
 * @return Sanitized connection, or null when the item has no id
 */
export function sanitizeQuotaConnection(raw: unknown): QuotaConnection | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  const provider = typeof record.provider === "string" ? record.provider : "";
  const safe: Record<string, unknown> = { id, provider };
  if (typeof record.authType === "string") safe.authType = record.authType;
  if (typeof record.name === "string") safe.name = record.name;
  if (typeof record.email === "string") safe.email = record.email;
  if (typeof record.displayName === "string") safe.displayName = record.displayName;
  if (typeof record.isActive === "boolean") safe.isActive = record.isActive;
  if (typeof record.canCheckin === "boolean") safe.canCheckin = record.canCheckin;
  if (typeof record.localAgentId === "string") safe.localAgentId = record.localAgentId;
  const psd = asRecord(record.providerSpecificData);
  if (psd) {
    const safePsd: Record<string, string> = {};
    for (const field of SAFE_USERNAME_FIELDS) {
      const value = psd[field];
      if (typeof value === "string" && value.trim()) safePsd[field] = value;
    }
    if (Object.keys(safePsd).length > 0) safe.providerSpecificData = safePsd;
  }
  return safe as QuotaConnection;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function sanitizeCacheEntry(raw: unknown): QuotaCacheEntry | null {
  const record = asRecord(raw);
  const dataRecord = asRecord(record?.data);
  if (!record || !dataRecord || !Array.isArray(dataRecord.quotas)) return null;
  const data = sanitizeLocalQuota(dataRecord);
  const fetchedAt =
    typeof record.fetchedAt === "number" && Number.isFinite(record.fetchedAt)
      ? record.fetchedAt
      : 0;
  return { data, fetchedAt, authRequired: record.authRequired === true };
}

/**
 * Read sanitized quota entries from the quick panel cache.
 *
 * @param storage Optional storage implementation for tests
 * @return Valid cache entries keyed by connection id
 */
export function readQuotaCache(storage: StorageLike | null = defaultStorage()): Record<string, QuotaCacheEntry> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(QUICK_PANEL_QUOTA_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const map = asRecord(parsed);
    if (!map) return {};
    const result: Record<string, QuotaCacheEntry> = {};
    for (const [id, value] of Object.entries(map)) {
      if (!id) continue;
      const entry = sanitizeCacheEntry(value);
      if (entry) result[id] = entry;
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Persist sanitized quota entries into the quick panel cache.
 *
 * @param entries Entries to store
 * @param storage Optional storage implementation for tests
 */
export function writeQuotaCache(
  entries: Record<string, QuotaCacheEntry>,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const safe: Record<string, QuotaCacheEntry> = {};
    for (const [id, entry] of Object.entries(entries || {})) {
      if (!id) continue;
      const candidate = sanitizeCacheEntry(entry);
      if (candidate) safe[id] = candidate;
    }
    storage.setItem(QUICK_PANEL_QUOTA_CACHE_KEY, JSON.stringify(safe));
  } catch {
    // Storage can be unavailable or full; the panel still works from memory
  }
}

/**
 * Convert the dashboard cache written by the main window into sanitized
 * quick-panel cache entries so a fresh main-window snapshot is reused.
 *
 * @return Sanitized entries keyed by connection id
 */
export function readSharedQuotaCache(): Record<string, QuotaCacheEntry> {
  let shared: Record<string, unknown> = {};
  try {
    shared = getQuotaCache() || {};
  } catch {
    return {};
  }
  const result: Record<string, QuotaCacheEntry> = {};
  for (const [id, rawEntry] of Object.entries(shared)) {
    const record = asRecord(rawEntry);
    if (!record) continue;
    const data = sanitizeLocalQuota(record);
    const cachedMs = typeof record.cachedAt === "string" ? Date.parse(record.cachedAt) : Number.NaN;
    result[id] = {
      data,
      fetchedAt: Number.isFinite(cachedMs) ? cachedMs : 0,
      authRequired: data.noteType === "auth" || data.noteType === "credentials",
    };
  }
  return result;
}

/**
 * Merge shared main-window cache with the quick panel's own cache.
 *
 * @param shared Sanitized shared entries
 * @param own Sanitized quick-panel entries
 * @return Combined entries preferring the quick panel's own record
 */
export function mergeQuotaCaches(
  shared: Record<string, QuotaCacheEntry>,
  own: Record<string, QuotaCacheEntry>,
): Record<string, QuotaCacheEntry> {
  return { ...shared, ...own };
}
