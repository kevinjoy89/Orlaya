/**
 * Persisted quota watchlist shared by the main window and the quick panel.
 *
 * Stars live in the gateway settings so they survive a restart and both
 * windows read the same list. An empty list means the default scope: every
 * enabled project that can report quota.
 */
export const WATCHLIST_SETTINGS_KEY = "quotaWatchlist";

/** Outcome of a watchlist write, keeping the attempted list on failure */
export interface WatchlistWriteResult {
  ok: boolean;
  stars: string[];
}

function normalizeStars(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Read the persisted starred project ids.
 *
 * @param fetchImpl Fetch implementation, injectable for tests
 * @return Starred ids; an empty list when the read fails so the default scope applies
 */
export async function readWatchlist(fetchImpl: typeof fetch = fetch): Promise<string[]> {
  try {
    const response = await fetchImpl("/api/quick-panel/quota?preferences=1", {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return [];
    const data = await response.json();
    return normalizeStars((data || {})[WATCHLIST_SETTINGS_KEY]);
  } catch {
    return [];
  }
}

/**
 * Persist the starred project ids.
 *
 * @param stars Starred ids to store
 * @param fetchImpl Fetch implementation, injectable for tests
 * @return Whether the write succeeded and the list it attempted to store
 */
export async function writeWatchlist(
  stars: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<WatchlistWriteResult> {
  const normalized = normalizeStars(stars);
  try {
    const response = await fetchImpl("/api/quick-panel/quota?preferences=1", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", accept: "application/json" },
      body: JSON.stringify({ [WATCHLIST_SETTINGS_KEY]: normalized }),
    });
    return { ok: response.ok, stars: normalized };
  } catch {
    return { ok: false, stars: normalized };
  }
}
