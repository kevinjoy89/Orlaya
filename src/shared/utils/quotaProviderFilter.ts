/**
 * URL sync helpers for the quota query provider filter.
 *
 * The filter lives in the `?provider=` query parameter so a filtered view can
 * be bookmarked. These helpers keep the read and write paths testable without
 * mounting the whole dashboard.
 */

/**
 * Reads the active provider filter from a query string.
 *
 * @param search Query string with or without the leading "?"
 * @returns The provider id, or "all" when the parameter is absent
 * @author orlaya
 * @since 2026-11-20
 */
export function readProviderFilter(search: string): string {
  return new URLSearchParams(search).get("provider") || "all";
}

/**
 * Builds the URL for a provider filter change without dropping other params.
 *
 * @param pathname Current pathname
 * @param search Current query string with or without the leading "?"
 * @param value Selected provider id, or "all" to clear the filter
 * @returns Pathname plus the updated query string (omitted when empty)
 * @author orlaya
 * @since 2026-11-20
 */
export function buildProviderFilterUrl(pathname: string, search: string, value: string): string {
  const params = new URLSearchParams(search);
  if (value === "all") {
    params.delete("provider");
  } else {
    params.set("provider", value);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
