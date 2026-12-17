/**
 * Report how recently all visible summaries were successfully refreshed
 * @param parts Independent sources used by the current page
 * @return The oldest success time and any pending or failed refresh
 */
export function pageFreshness(parts: readonly {
  updatedAt: number | null;
  refreshing: boolean;
  error: boolean;
}[]) {
  return {
    updatedAt: parts.length && parts.every(part => part.updatedAt !== null)
      ? Math.min(...parts.map(part => part.updatedAt!))
      : null,
    refreshing: parts.some(part => part.refreshing),
    error: parts.some(part => part.error),
  };
}
