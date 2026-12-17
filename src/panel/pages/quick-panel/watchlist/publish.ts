/**
 * Publish the quota scope percentages for the macOS menu bar.
 *
 * The menu bar can show the lowest remaining quota across the watch scope, but
 * the gateway must never call a provider to get it: the quick panel already
 * computes those percentages while its quota tab is visible. This module sends
 * only the fields the reduction needs, so account labels, provider names and
 * raw quota rows never leave the panel through this path.
 */

/** Gateway endpoint that stores the published scope. */
export const TRAY_SCOPE_PATH = "/api/quick-panel/tray/metric";

/** One project as the gateway stores it. */
export interface TrayScopeEntry {
  id: string;
  enabled: boolean;
  quotaCapable: boolean;
  source: "provider" | "local";
  worstPercent: number | null;
}

/**
 * Reduce one watchlist item to the published shape.
 *
 * @param raw Candidate item, possibly carrying extra display fields
 * @return The safe entry, or null when it cannot describe a quota project
 */
function sanitizeEntry(raw: unknown): TrayScopeEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  if (typeof record.enabled !== "boolean" || typeof record.quotaCapable !== "boolean") return null;
  const source = record.source === "local" ? "local" : record.source === "provider" ? "provider" : null;
  if (!source) return null;
  const worstPercent = record.worstPercent;
  if (worstPercent !== null && (typeof worstPercent !== "number" || !Number.isFinite(worstPercent))) {
    return null;
  }
  return { id, enabled: record.enabled, quotaCapable: record.quotaCapable, source, worstPercent: worstPercent as number | null };
}

/**
 * Publish the watch scope so the menu bar follows it.
 *
 * Failures stay silent: the menu bar then shows no quota, which is better than
 * breaking the panel's own refresh over a display detail.
 *
 * @param items Watchlist items to publish
 * @param fetchImpl Fetch implementation, injectable for tests
 */
export async function publishTrayWatchScope(
  items: unknown[],
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const entries: TrayScopeEntry[] = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const entry = sanitizeEntry(raw);
    if (entry) entries.push(entry);
  }
  try {
    await fetchImpl(TRAY_SCOPE_PATH, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", accept: "application/json" },
      body: JSON.stringify({ entries }),
    });
  } catch {
    // The menu bar simply shows no quota when the publish fails
  }
}
