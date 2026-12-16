// Persisted usage page selection for the quick panel.
//
// The metric and ranking dimension are remembered per machine in localStorage:
// they are a view preference of this window, not a gateway setting, and the
// main window's settings must stay untouched. The fallback for a source that
// cannot show the remembered dimension lives in usageModel, so a stale value
// here is never rendered directly.
import {
  USAGE_DIMENSIONS,
  USAGE_METRICS,
  type UsageDimension,
  type UsageMetric,
} from "./usageModel";

/** localStorage key holding the quick panel usage view preference. */
export const USAGE_PREFERENCES_STORAGE_KEY = "orlaya.quickPanel.usageView.v1";

export interface UsagePreferences {
  metric: UsageMetric;
  dimension: UsageDimension;
}

export const DEFAULT_USAGE_PREFERENCES: UsagePreferences = { metric: "tokens", dimension: "model" };

/** Minimal storage surface so tests can inject an in-memory store. */
export interface UsageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isMetric(value: unknown): value is UsageMetric {
  return typeof value === "string" && (USAGE_METRICS as string[]).includes(value);
}

function isDimension(value: unknown): value is UsageDimension {
  return typeof value === "string" && (USAGE_DIMENSIONS as string[]).includes(value);
}

/**
 * Resolve the browser storage, tolerating a missing or blocked localStorage.
 *
 * @return The storage, or null when this environment has none
 */
function browserStorage(): UsageStorage | null {
  try {
    const candidate = (globalThis as { localStorage?: UsageStorage }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

/**
 * Read the remembered usage view preference.
 *
 * Unknown metrics and dimensions are dropped independently, and an unreadable
 * payload falls back to the defaults, so a corrupted entry never breaks the
 * page.
 *
 * @param storage Storage to read; defaults to localStorage
 * @return A usable preference
 */
export function readUsagePreferences(storage: UsageStorage | null = browserStorage()): UsagePreferences {
  if (!storage) return { ...DEFAULT_USAGE_PREFERENCES };
  try {
    const raw = storage.getItem(USAGE_PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_USAGE_PREFERENCES };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return { ...DEFAULT_USAGE_PREFERENCES };
    const data = parsed as Record<string, unknown>;
    return {
      metric: isMetric(data.metric) ? data.metric : DEFAULT_USAGE_PREFERENCES.metric,
      dimension: isDimension(data.dimension) ? data.dimension : DEFAULT_USAGE_PREFERENCES.dimension,
    };
  } catch {
    return { ...DEFAULT_USAGE_PREFERENCES };
  }
}

/**
 * Persist the usage view preference.
 *
 * A blocked storage silently keeps the previous value: the page still works,
 * the preference just does not survive the reopen.
 *
 * @param storage Storage to write; defaults to localStorage
 * @param preferences Preference to store
 */
export function writeUsagePreferences(
  storage: UsageStorage | null = browserStorage(),
  preferences: UsagePreferences,
): void {
  if (!storage) return;
  try {
    storage.setItem(
      USAGE_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ metric: preferences.metric, dimension: preferences.dimension }),
    );
  } catch {
    // Storage is best effort: an unwritable preference must not break the page.
  }
}
