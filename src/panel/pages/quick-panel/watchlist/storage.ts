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
  unauthorized?: boolean;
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
 * @param signal Cancels a superseded read
 * @return Normalized starred ids, including an explicitly empty selection
 * @throws When the gateway cannot confirm the saved scope
 */
export async function readWatchlist(fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string[]> {
  const response = await fetchImpl("/api/quick-panel/quota?preferences=1", {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) throw Object.assign(new Error("Watchlist unavailable"), { status: response.status });
  const stars = (await response.json())?.[WATCHLIST_SETTINGS_KEY];
  if (!Array.isArray(stars)) throw new Error("Invalid watchlist");
  return normalizeStars(stars);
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
    if (response.status === 401) return { ok: false, stars: normalized, unauthorized: true };
    return { ok: response.ok, stars: normalized };
  } catch {
    return { ok: false, stars: normalized };
  }
}
