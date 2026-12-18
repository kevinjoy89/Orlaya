/**
 * Cached watch snapshot for the overview reminder block.
 *
 * The quota tab owns the quota fetch and its provider rate limits, so the
 * overview never queries providers itself: it reads this snapshot, which the
 * quota tab refreshes while it is visible.
 */
import type { QuotaLevel } from "../quota/model";
import type { ReminderInput } from "./reminders";

export const WATCH_SNAPSHOT_KEY = "orlaya.quickPanel.watchSnapshot.v1";

/** One project as the overview reminder block needs it */
export type WatchSnapshotEntry = ReminderInput;

export interface SnapshotStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const LEVELS = new Set<string>([
  "depleted",
  "tight",
  "auth",
  "attention",
  "normal",
  "unknown",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeEntry(raw: unknown): WatchSnapshotEntry | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  if (typeof record.enabled !== "boolean" || typeof record.quotaCapable !== "boolean") return null;
  const source = record.source === "local" ? "local" : record.source === "provider" ? "provider" : null;
  if (!source) return null;
  // A percentage that is neither a finite number nor null means the stored
  // record was corrupted; dropping it is safer than guessing a value
  const rawPercent = record.worstPercent;
  if (rawPercent !== null && (typeof rawPercent !== "number" || !Number.isFinite(rawPercent))) {
    return null;
  }
  const worstPercent = rawPercent as number | null;
  const level = typeof record.level === "string" && LEVELS.has(record.level)
    ? (record.level as QuotaLevel)
    : "unknown";
  const providerLabel = typeof record.providerLabel === "string" ? record.providerLabel : "";
  const accountLabel = typeof record.accountLabel === "string" ? record.accountLabel : null;
  const trimmedWindowName = typeof record.windowName === "string" ? record.windowName.trim() : "";
  const windowResetAt =
    typeof record.windowResetAt === "string" && Number.isFinite(Date.parse(record.windowResetAt))
      ? record.windowResetAt
      : null;
  return {
    id,
    enabled: record.enabled,
    quotaCapable: record.quotaCapable,
    source,
    worstPercent,
    level,
    providerLabel,
    accountLabel,
    windowName: trimmedWindowName || null,
    windowResetAt,
  };
}

/**
 * Read the cached watch snapshot.
 *
 * @param storage Storage implementation, injectable for tests
 * @return Valid snapshot entries in stored order
 */
export function readWatchSnapshot(
  storage: SnapshotStorage | null = null,
): WatchSnapshotEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(WATCH_SNAPSHOT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: WatchSnapshotEntry[] = [];
    for (const candidate of parsed) {
      const entry = normalizeEntry(candidate);
      if (entry) entries.push(entry);
    }
    return entries;
  } catch {
    return [];
  }
}

/**
 * Persist the watch snapshot for the overview reminder block.
 *
 * @param entries Snapshot entries to store
 * @param storage Storage implementation, injectable for tests
 */
export function writeWatchSnapshot(
  entries: WatchSnapshotEntry[],
  storage: SnapshotStorage | null = null,
): void {
  if (!storage) return;
  try {
    const safe: WatchSnapshotEntry[] = [];
    for (const candidate of Array.isArray(entries) ? entries : []) {
      const entry = normalizeEntry(candidate);
      if (entry) safe.push(entry);
    }
    storage.setItem(WATCH_SNAPSHOT_KEY, JSON.stringify(safe));
  } catch {
    // Storage can be unavailable; the overview then simply shows no reminders
  }
}
