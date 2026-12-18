/**
 * Overview quota reminders for the quick panel.
 *
 * The overview lists at most three projects that need attention below the
 * trend and above the ranking. A healthy watch scope collapses into one
 * compressed line, and a scope with no comparable data hides the block
 * unless an authorization needs attention
 */
import {
  QUOTA_LEVEL_ORDER,
  type QuotaLevel,
} from "../quota/model";
import {
  computeLowestRemaining,
  resolveWatchScope,
  type LowestRemaining,
  type WatchlistItem,
} from "./model";

/** Hard cap on the reminder list, matching the design */
export const MAX_OVERVIEW_REMINDERS = 3;

/** One project as the overview renders it */
export interface ReminderInput extends WatchlistItem {
  providerLabel: string;
  accountLabel: string | null;
  /** Name of the window that decides worstPercent, or null when unknown */
  windowName: string | null;
  /** Reset time of the window that decides worstPercent, or null when unknown */
  windowResetAt: string | null;
}

/** What the overview should render for the quota reminder block */
export type ReminderMode = "reminders" | "healthy" | "hidden";

/** Compressed healthy line summary */
export interface ReminderSummary {
  count: number;
  lowestPercent: number | null;
}

export interface OverviewReminders {
  mode: ReminderMode;
  /** Projects to list; empty unless mode is "reminders" */
  entries: ReminderInput[];
  /** Single-line summary; null unless mode is "healthy" */
  summary: ReminderSummary | null;
  /** Lowest remaining quota across the whole watch scope */
  lowest: LowestRemaining;
  /** Number of projects inside the watch scope */
  watchedCount: number;
}

/** Levels that need a user-visible reminder */
const REMINDER_LEVELS: QuotaLevel[] = ["depleted", "tight", "auth", "attention"];

function levelRank(level: QuotaLevel): number {
  const index = QUOTA_LEVEL_ORDER.indexOf(level);
  return index === -1 ? QUOTA_LEVEL_ORDER.length : index;
}

/**
 * Order reminders by severity, then by the tightest remaining percentage.
 *
 * @param entries Reminder inputs to order
 * @return A new array in reminder order
 */
export function sortReminders(entries: ReminderInput[]): ReminderInput[] {
  return [...entries].sort((a, b) => {
    const byLevel = levelRank(a.level) - levelRank(b.level);
    if (byLevel !== 0) return byLevel;
    const aPercent = a.worstPercent === null ? Number.POSITIVE_INFINITY : a.worstPercent;
    const bPercent = b.worstPercent === null ? Number.POSITIVE_INFINITY : b.worstPercent;
    if (aPercent !== bPercent) return aPercent - bPercent;
    const byProvider = a.providerLabel.localeCompare(b.providerLabel);
    if (byProvider !== 0) return byProvider;
    const byAccount = (a.accountLabel || "").localeCompare(b.accountLabel || "");
    if (byAccount !== 0) return byAccount;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Build the overview reminder block from the known projects and persisted stars.
 *
 * @param items All known projects, unfiltered
 * @param stars Persisted starred project ids
 * @return The reminder mode, entries, healthy summary and lowest remaining quota
 */
export function buildOverviewReminders(
  items: ReminderInput[],
  stars: string[],
): OverviewReminders {
  const scope = resolveWatchScope(items, stars);
  const watched = scope.watched as ReminderInput[];
  const lowest = computeLowestRemaining(watched);
  const watchedCount = watched.length;
  const base = { lowest, watchedCount };

  // An auth-required project has no window to report, so it never enters the
  // watched set; when the active scope reaches it, the overview still shows a
  // reminder row whose countdown column asks the user to authorize it
  const authPending = (scope.excluded as ReminderInput[]).filter(
    (entry) => entry.enabled && entry.level === "auth",
  );

  // An unknown level inside an otherwise comparable scope is not a reminder of
  // its own; it only matters when nothing at all is comparable and no
  // authorization is pending
  const needingAttention = [
    ...watched.filter((entry) => REMINDER_LEVELS.includes(entry.level)),
    ...authPending,
  ];

  // Nothing comparable inside the scope and no auth reminder: the block stays out
  if (lowest.status === "unknown" && needingAttention.length === 0) {
    return { ...base, mode: "hidden", entries: [], summary: null };
  }

  if (needingAttention.length === 0) {
    return {
      ...base,
      mode: "healthy",
      entries: [],
      summary: { count: watchedCount, lowestPercent: lowest.percent },
    };
  }

  return {
    ...base,
    mode: "reminders",
    entries: sortReminders(needingAttention).slice(0, MAX_OVERVIEW_REMINDERS),
    summary: null,
  };
}
