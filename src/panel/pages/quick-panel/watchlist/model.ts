/**
 * Quota watchlist model for the quick panel.
 *
 * The watch scope decides which projects feed the overview reminders and the
 * lowest remaining quota. The quota page itself always keeps every project, so
 * this module only ever narrows the reminder inputs.
 */
import type { QuotaItemView, QuotaLevel, QuotaWindowView } from "../quota/model";

/** One project the watch scope can consider */
export interface WatchlistItem {
  id: string;
  /** Enabled projects are the only ones the scope can watch */
  enabled: boolean;
  /** True when the project can report at least one quota window */
  quotaCapable: boolean;
  source: "provider" | "local";
  /** Tightest known window percentage, or null when unknown */
  worstPercent: number | null;
  level: QuotaLevel;
}

/** Resolved watch scope over the currently known projects */
export interface WatchScope {
  /** Every known project, unfiltered, so the quota page keeps its full list */
  all: WatchlistItem[];
  /** Projects that feed reminders and the lowest remaining quota */
  watched: WatchlistItem[];
  /** Starred projects that cannot be watched, plus disabled stars */
  excluded: WatchlistItem[];
  /** Stars that match no known project */
  unknownStars: string[];
  /** True when at least one star exists, so stars override the default scope */
  starredActive: boolean;
}

/** Result of reducing the watched projects to one percentage */
export interface LowestRemaining {
  status: "known" | "unknown";
  /** Smallest known percentage, or null when nothing is comparable */
  percent: number | null;
  /** Number of watched projects that contributed a percentage */
  sampleSize: number;
  /** Display label for the unknown case */
  label: string;
}

export const LOWEST_REMAINING_UNKNOWN = "—";

/** Window name and reset time of the window that decides a project's worst percentage */
export interface TightestWindow {
  windowName: string | null;
  windowResetAt: string | null;
}

/**
 * Select the window that decides the project's lowest known remaining percentage.
 *
 * Windows without a comparable percentage never win, and ties keep the first
 * window in display order.
 *
 * @param windows Quota windows in display order
 * @return The winning window's name and reset time, with invalid values as null
 */
export function selectTightestWindow(windows: QuotaWindowView[]): TightestWindow {
  let tightest: QuotaWindowView | null = null;
  let lowest: number | null = null;
  for (const window of Array.isArray(windows) ? windows : []) {
    const percent = window?.remainingPercent;
    if (typeof percent !== "number" || !Number.isFinite(percent)) continue;
    if (lowest === null || percent < lowest) {
      tightest = window;
      lowest = percent;
    }
  }
  if (!tightest) return { windowName: null, windowResetAt: null };
  const name = typeof tightest.name === "string" ? tightest.name.trim() : "";
  const resetAt = typeof tightest.resetAt === "string" && Number.isFinite(Date.parse(tightest.resetAt))
    ? tightest.resetAt
    : null;
  return { windowName: name || null, windowResetAt: resetAt };
}

/**
 * Reduce a quick panel quota item to its watchlist input.
 *
 * @param item Quota item view model built by the quota model
 * @return The project as the watch scope sees it
 */
export function toWatchlistItem(item: QuotaItemView): WatchlistItem {
  return {
    id: item.id,
    enabled: item.active,
    quotaCapable: item.authRequired === false && item.windows.length > 0,
    source: item.source,
    worstPercent: item.worstPercent,
    level: item.level,
  };
}

/**
 * Reduce quota item view models to watchlist inputs.
 *
 * @param items Quota item view models
 * @return Watchlist inputs in input order
 */
export function toWatchlistItems(items: QuotaItemView[]): WatchlistItem[] {
  return items.map(toWatchlistItem);
}

function uniqueIds(ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Resolve which projects the overview should watch.
 *
 * Without stars the scope is every enabled project that can report quota. With
 * stars it is only the enabled starred projects; a disabled star is reported as
 * excluded rather than silently watched. The scope never widens itself.
 *
 * @param items All known projects
 * @param stars Persisted starred project ids
 * @return The resolved watch scope
 */
export function resolveWatchScope(items: WatchlistItem[], stars: string[]): WatchScope {
  const all = [...items];
  const starIds = uniqueIds(Array.isArray(stars) ? stars : []);
  const byId = new Map<string, WatchlistItem>();
  for (const item of all) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }

  if (starIds.length === 0) {
    const watched = all.filter((item) => item.enabled && item.quotaCapable);
    return {
      all,
      watched,
      excluded: all.filter((item) => !item.enabled || !item.quotaCapable),
      unknownStars: [],
      starredActive: false,
    };
  }

  const watched: WatchlistItem[] = [];
  const excluded: WatchlistItem[] = [];
  const unknownStars: string[] = [];
  for (const id of starIds) {
    const item = byId.get(id);
    if (!item) {
      unknownStars.push(id);
      continue;
    }
    if (item.enabled && item.quotaCapable) watched.push(item);
    else excluded.push(item);
  }
  return { all, watched, excluded, unknownStars, starredActive: true };
}

/**
 * Select only the watched projects, in input order.
 *
 * @param items All known projects
 * @param stars Persisted starred project ids
 * @return The watched subset
 */
export function selectWatchedItems(items: WatchlistItem[], stars: string[]): WatchlistItem[] {
  return resolveWatchScope(items, stars).watched;
}

/**
 * Reduce the watched projects to the lowest known remaining percentage.
 *
 * Unknown percentages are skipped rather than counted as zero, and an empty or
 * fully unknown scope yields an explicit unknown result.
 *
 * @param watched Projects inside the watch scope
 * @return The lowest remaining quota
 */
export function computeLowestRemaining(watched: WatchlistItem[]): LowestRemaining {
  let percent: number | null = null;
  let sampleSize = 0;
  for (const item of watched) {
    const value = item.worstPercent;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    sampleSize += 1;
    if (percent === null || value < percent) percent = value;
  }
  if (percent === null) {
    return { status: "unknown", percent: null, sampleSize, label: LOWEST_REMAINING_UNKNOWN };
  }
  return { status: "known", percent, sampleSize, label: `${Math.round(percent * 100) / 100}%` };
}

/**
 * Toggle one star while keeping the remaining order stable.
 *
 * @param stars Current starred ids
 * @param id Project id to toggle
 * @return New star list; an empty array means the default scope applies
 */
export function toggleStar(stars: string[], id: string): string[] {
  const current = uniqueIds(Array.isArray(stars) ? stars : []);
  if (!id) return current;
  return current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id];
}
