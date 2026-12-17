import type { QuickPanelTab } from "../strings";

type RefreshPart = {
  updatedAt: number | null;
  refreshing: boolean;
  error: boolean;
};

/**
 * Report how recently all visible summaries were successfully refreshed
 * @param parts Independent sources used by the current page
 * @return The oldest success time and any pending or failed refresh
 */
export function pageFreshness(parts: readonly RefreshPart[]) {
  return {
    updatedAt: parts.length && parts.every(part => part.updatedAt !== null)
      ? Math.min(...parts.map(part => part.updatedAt!))
      : null,
    refreshing: parts.some(part => part.refreshing),
    error: parts.some(part => part.error),
  };
}

/**
 * Scope the footer and retry notifications to the summaries shown together
 * @param tab Current panel page
 * @param overview Tray summary status
 * @param details Ranking and cost summaries for the active selection
 * @return Footer status and whether a failed refresh left stale data visible
 */
export function visibleUsageFreshness(
  tab: QuickPanelTab,
  overview: RefreshPart,
  details: readonly RefreshPart[],
) {
  const visible = tab === "usage" ? details : tab === "overview" ? [overview, ...details] : [overview];
  return {
    ...pageFreshness(visible),
    retainedError: visible.some(part => part.error && part.updatedAt !== null),
  };
}
