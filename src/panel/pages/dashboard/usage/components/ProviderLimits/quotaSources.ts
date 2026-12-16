import { getConnectionLabel, getQuotaAccountStatus, isCreditBalanceQuota } from "./utils";
import type { QuotaConnection, QuotaData, QuotaErrors, QuotaRow } from "./types";

/**
 * Quota data source categories used to group the quota query page
 */
export type QuotaSource = "builtin" | "browser" | "local_agent";

/**
 * Left rail source view, the overview or one concrete source
 */
export type QuotaSourceView = "all" | QuotaSource;

/**
 * Left rail status filter
 */
export type QuotaStatusFilter = "all" | "critical" | "balance" | "window" | "query-error";

/**
 * Shape of one provider group in the quota list
 */
export type QuotaGroupKind = "balance" | "window" | "degraded";

/**
 * Provider group, all accounts of one provider merged into one row
 */
export type QuotaGroup = {
  provider: string;
  conns: QuotaConnection[];
};

// Providers whose quota is read with a dashboard session imported from a local browser
export const BROWSER_LINK_PROVIDERS = new Set(["xingchiapi", "openminds", "funtoken-api", "u1s1", "u1s1-cn"]);

// Providers whose dashboard session is an HttpOnly cookie read straight from the
// Chromium cookie store; they share the browser source category but link through
// a cookie read instead of the localStorage scanner
export const SESSION_LINK_PROVIDERS = new Set(["u1s1", "u1s1-cn"]);

// Local quota providers use a namespaced id so they do not collide with gateway accounts.
export const LOCAL_AGENT_PROVIDERS = new Set<string>();

export const QUOTA_VIEW_PAGE_SIZE_OPTIONS = [5, 10, 20];
export const DEFAULT_QUOTA_VIEW_PAGE_SIZE = 5;
export const QUOTA_VIEW_PAGE_SIZE_STORAGE_KEY = "quotaViewPageSize";

// Account tabs shown per page inside a grouped row
export const ACCOUNT_TAB_PAGE_SIZE = 5;
// Above this many accounts a row shows the tab pager and the expand-all entry
export const ACCOUNT_DRILLDOWN_THRESHOLD = 6;

/**
 * Classify a provider into its quota source
 *
 * @param {string | null | undefined} provider Provider id
 * @return {QuotaSource} Source category
 */
export function getQuotaSource(provider?: string | null): QuotaSource {
  const id = String(provider || "");
  if (BROWSER_LINK_PROVIDERS.has(id)) return "browser";
  if (id.startsWith("local-agent-") || LOCAL_AGENT_PROVIDERS.has(id)) return "local_agent";
  return "builtin";
}

/**
 * Normalize a persisted page size, falling back to the default
 *
 * @param {unknown} value Raw stored value
 * @return {number} Supported page size
 */
export function normalizeQuotaViewPageSize(value: unknown): number {
  const parsed = Number(value);
  return QUOTA_VIEW_PAGE_SIZE_OPTIONS.includes(parsed) ? parsed : DEFAULT_QUOTA_VIEW_PAGE_SIZE;
}

export type PageSlice<T> = {
  items: T[];
  page: number;
  totalPages: number;
  total: number;
  start: number;
  end: number;
};

/**
 * Slice a list into one page, clamping the page into the valid range
 *
 * @param {T[]} list Full list
 * @param {number} page Requested 1-based page
 * @param {number} pageSize Items per page
 * @return {PageSlice<T>} Page items plus range information
 */
export function paginateItems<T>(list: T[], page: number, pageSize: number): PageSlice<T> {
  const size = Math.max(1, Math.floor(pageSize) || DEFAULT_QUOTA_VIEW_PAGE_SIZE);
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const safePage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
  const offset = (safePage - 1) * size;
  const items = list.slice(offset, offset + size);
  return {
    items,
    page: safePage,
    totalPages,
    total,
    start: total === 0 ? 0 : offset + 1,
    end: offset + items.length,
  };
}

/**
 * Group connections by provider, keeping first-seen provider order
 *
 * @param {QuotaConnection[]} connections Sorted connections
 * @return {QuotaGroup[]} Provider groups
 */
export function groupConnectionsByProvider(connections: QuotaConnection[]): QuotaGroup[] {
  const groups = new Map<string, QuotaConnection[]>();
  for (const conn of connections) {
    const key = conn.provider || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(conn);
  }
  return Array.from(groups.entries()).map(([provider, conns]) => ({ provider, conns }));
}

/**
 * Filter provider groups by provider or account text while retaining only matching accounts
 * when the query matches an account inside a group
 *
 * @param {QuotaGroup[]} groups Provider groups
 * @param {string} query Search text
 * @param {(provider: string) => string} resolveProviderLabel Provider display-name resolver
 * @return {QuotaGroup[]} Matching provider groups
 */
export function searchQuotaGroups(
  groups: QuotaGroup[],
  query: string,
  resolveProviderLabel: (provider: string) => string,
): QuotaGroup[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return groups;

  return groups.flatMap((group) => {
    if (resolveProviderLabel(group.provider).toLowerCase().includes(keyword)) return [group];

    const matches = group.conns.filter((conn) =>
      [getConnectionLabel(conn), conn.email]
        .some((value) => String(value || "").toLowerCase().includes(keyword)),
    );
    return matches.length > 0 ? [{ ...group, conns: matches }] : [];
  });
}

/**
 * Flatten provider groups into the accounts represented by those groups
 *
 * @param {QuotaGroup[]} groups Provider groups
 * @return {QuotaConnection[]} Accounts in group order
 */
export function flattenQuotaGroups(groups: QuotaGroup[]): QuotaConnection[] {
  return groups.flatMap((group) => group.conns);
}

/**
 * Resolve the account set represented by the current quota summary filters
 *
 * @param {QuotaGroup[]} groups Search-filtered provider groups
 * @param {QuotaSourceView} sourceView Selected source view
 * @param {QuotaStatusFilter} statusFilter Selected status filter
 * @param {Record<string, QuotaData>} quotaData Quota entries by connection id
 * @param {QuotaErrors} errors Errors by connection id
 * @return {QuotaConnection[]} Accounts in the selected summary scope
 */
export function getQuotaSummaryConnections(
  groups: QuotaGroup[],
  sourceView: QuotaSourceView,
  statusFilter: QuotaStatusFilter,
  quotaData: Record<string, QuotaData>,
  errors: QuotaErrors,
): QuotaConnection[] {
  return flattenQuotaGroups(filterQuotaGroupsByStatus(
    groups.filter((group) => sourceView === "all" || getQuotaSource(group.provider) === sourceView),
    statusFilter,
    quotaData,
    errors,
  ));
}

export function filterQuotaGroupsByStatus(
  groups: QuotaGroup[],
  filter: QuotaStatusFilter,
  quotaData: Record<string, QuotaData>,
  errors: QuotaErrors,
): QuotaGroup[] {
  if (filter !== "critical" && filter !== "query-error") {
    return groups.filter((group) => matchesQuotaStatusFilter(filter, group.conns, quotaData, errors));
  }
  return groups.flatMap((group) => {
    const conns = group.conns.filter((conn) =>
      matchesQuotaStatusFilter(filter, [conn], quotaData, errors),
    );
    return conns.length ? [{ ...group, conns }] : [];
  });
}

/**
 * Decide the row shape of a provider group
 *
 * Groups whose every account is disabled, failed or only carries a provider
 * note are degraded, groups made of credit balances are balance type
 *
 * @param {QuotaConnection[]} conns Accounts of one provider
 * @param {Record<string, QuotaData>} quotaData Quota entries by connection id
 * @param {QuotaErrors} errors Errors by connection id
 * @return {QuotaGroupKind} Row shape
 */
export function getQuotaGroupKind(
  conns: QuotaConnection[],
  quotaData: Record<string, QuotaData>,
  errors: QuotaErrors,
): QuotaGroupKind {
  const allMuted = conns.every(
    (conn) => getQuotaAccountStatus(conn, quotaData[conn.id], errors[conn.id]).tone === "muted",
  );
  if (allMuted || !conns.some((conn) => quotaData[conn.id]?.quotas?.length)) return "degraded";

  const hasBalance = conns.some((conn) => {
    const rows: QuotaRow[] = quotaData[conn.id]?.quotas || [];
    return rows.length > 0 && rows.every((row) => isCreditBalanceQuota(row));
  });
  return hasBalance ? "balance" : "window";
}

/**
 * Whether a provider group passes the left rail status filter
 *
 * @param {QuotaStatusFilter} filter Selected status filter
 * @param {QuotaConnection[]} conns Accounts of one provider
 * @param {Record<string, QuotaData>} quotaData Quota entries by connection id
 * @param {QuotaErrors} errors Errors by connection id
 * @return {boolean} True when the group stays visible
 */
export function matchesQuotaStatusFilter(
  filter: QuotaStatusFilter,
  conns: QuotaConnection[],
  quotaData: Record<string, QuotaData>,
  errors: QuotaErrors,
): boolean {
  if (filter === "all") return true;
  if (filter === "query-error") {
    return conns.some((conn) => {
      const quota = quotaData[conn.id];
      return conn.isActive !== false && (Boolean(errors[conn.id]) ||
        (quota?.raw?.clientOffline === true && !quota.quotas?.length) ||
        ["auth", "parse", "credentials", "unavailable"].includes(quota?.noteType || ""));
    });
  }
  if (filter === "critical") {
    return conns.some(
      (conn) => Boolean(quotaData[conn.id]?.quotas?.length) &&
        !matchesQuotaStatusFilter("query-error", [conn], quotaData, errors) &&
        getQuotaAccountStatus(conn, quotaData[conn.id], errors[conn.id]).tone === "err",
    );
  }
  const kind = getQuotaGroupKind(conns, quotaData, errors);
  return kind === filter;
}
