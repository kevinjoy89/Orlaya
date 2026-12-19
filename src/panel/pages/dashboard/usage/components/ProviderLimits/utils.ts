import { translate } from "@/i18n/runtime";
import { getModelsByProviderId } from "engine/config/providerModels.js";
import type { QuotaConnection, QuotaData, QuotaRow } from "./types";

// ─── Constants ───────────────────────────────────────────────────────────────
export const QUOTA_CACHE_KEY = "quotaCacheData";
export const QUOTA_CONNECTIONS_SNAPSHOT_KEY = "quotaConnectionsSnapshot";
export const QUOTA_CACHE_FRESH_MS = 60000;
export const REFRESH_INTERVAL_MS = 60000;
// Claude usage/quota endpoint rate-limits; poll it less often than other providers
export const CLAUDE_REFRESH_INTERVAL_MS = 600000;
export const DEPLETED_QUOTA_THRESHOLD = 5;
export const AUTO_REFRESH_STORAGE_KEY = "quotaAutoRefresh";
// Per-provider selected account tab of the grouped quota card: { provider: connectionId }
export const ACTIVE_ACCOUNT_STORAGE_KEY = "quotaActiveAccount";
export const CONNECTIONS_PAGE_SIZE = 20;
export const ACCOUNT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
export const ACCOUNT_PAGE_SIZE_MAX = 500;
export const ACCOUNT_FILTER_OPTIONS = [
  { value: "all", label: "All accounts" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Turned off" },
] as const;

export type QuotaAccountFilter = (typeof ACCOUNT_FILTER_OPTIONS)[number]["value"];

export function matchesQuotaAccountFilter(conn: QuotaConnection, filter: QuotaAccountFilter): boolean {
  return filter === "all" || (conn.isActive === false ? filter === "inactive" : filter === "active");
}

export const QUOTA_SORT_OPTIONS = [
  { value: "default", label: "Default quota order" },
  { value: "remaining-asc", label: "% quota: low to high" },
  { value: "remaining-desc", label: "% quota: high to low" },
];

// ─── Pure helpers ─────────────────────────────────────────────────────────────
const DASHBOARD_USERNAME_FIELD_BY_PROVIDER: Record<string, string> = {
  xingchiapi: "xingchiUsername",
  openminds: "openmindsUsername",
  "funtoken-api": "funtokenUsername",
  u1s1: "u1s1Username",
  "u1s1-cn": "u1s1Username",
};

const FULL_EMAIL_DASHBOARD_PROVIDERS = new Set(["u1s1", "u1s1-cn", "xingchiapi", "openminds"]);

/**
 * Resolve the user-facing account name for dashboard-session providers
 *
 * @param {any} connection Provider connection record
 * @returns {string | null} Full email (for providers that distinguish by domain), username, or local-part
 */
export function getDashboardAccountName(connection: any): string | null {
  if (!connection) return null;
  const rawEmail = typeof connection.email === "string" ? connection.email.trim() : "";
  // Show the full email when accounts on the same provider share a prefix across domains
  if (rawEmail && FULL_EMAIL_DASHBOARD_PROVIDERS.has(connection.provider)) {
    return rawEmail;
  }

  const field = DASHBOARD_USERNAME_FIELD_BY_PROVIDER[connection.provider];
  const rawUsername = field ? connection.providerSpecificData?.[field] : null;
  const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
  if (username) return username;

  if (rawEmail) {
    const localPart = rawEmail.split("@")[0]?.trim();
    if (localPart) return localPart;
  }
  return null;
}

export const getXingchiapiAccountName = getDashboardAccountName;

const DASHBOARD_FALLBACK_LABELS = new Set([
  "星驰账号",
  "OpenMinds账号",
  "FunToken账号",
  "u1s1账号",
  "u1s1 CN账号",
]);

/**
 * Determine whether a browser-link connection card already represents a named account
 * rather than an unbound placeholder slot
 *
 * @param {QuotaConnection | null | undefined} connection Provider connection record
 * @return {boolean} True when the card is bound to an account identity
 */
export function isBoundBrowserCard(connection?: QuotaConnection | null): boolean {
  if (!connection) return false;
  if (typeof connection.email === "string" && connection.email.trim()) return true;
  const psd = (connection.providerSpecificData || {}) as Record<string, unknown>;
  if (psd.xingchiUserId || psd.openmindsUserId || psd.funtokenUserId || psd.u1s1UserId) return true;
  if (psd.xingchiUsername || psd.openmindsUsername || psd.funtokenUsername || psd.u1s1Username) return true;
  const name = typeof connection.name === "string" ? connection.name.trim() : "";
  if (!name || DASHBOARD_FALLBACK_LABELS.has(name)) return false;
  return !/^(?:key|api\s*key|密钥|连接)(?:\s*#?\d+)?$/i.test(name);
}

/**
 * Resolve the user-facing sync outcome message when linking hits or creates a different card
 *
 * @param {string} clickedConnectionId Connection id where sync was triggered
 * @param {string} targetConnectionId Connection id actually linked by the backend
 * @param {QuotaConnection | undefined} clickedConnection Pre-sync connection state
 * @param {QuotaConnection | undefined} targetConnection Refreshed target connection record
 * @return {string | null} Localized guidance message when the clicked card stays unlinked, otherwise null
 */
export function getBrowserLinkRedirectNotice(
  clickedConnectionId: string,
  targetConnectionId: string,
  clickedConnection?: QuotaConnection | null,
  targetConnection?: QuotaConnection | null,
): string | null {
  if (!targetConnectionId || targetConnectionId === clickedConnectionId) return null;
  if (!isBoundBrowserCard(clickedConnection)) return null;
  const targetLabel = getConnectionLabel(targetConnection) || translate("another account");
  return translate(
    `No active browser session found for this account; synced ${targetLabel} instead. Sign in to this account in your browser and try again.`,
  );
}

export function getConnectionLabel(connection: any): string | null {
  if (connection?.provider && DASHBOARD_USERNAME_FIELD_BY_PROVIDER[connection.provider]) {
    return getDashboardAccountName(connection);
  }
  return connection.name?.trim()
    || connection.email?.trim()
    || connection.displayName?.trim()
    || null;
}

/**
 * Exclude reserved credit and cumulative transactions from spendable balances
 * @param row Normalized provider row, often identified only by name
 * @return Whether this balance is informational
 */
export function isFrozenBalanceQuota(row: QuotaRow | null | undefined): boolean {
  if (!isCreditBalanceQuota(row)) return false;
  return [row?.id, row?.name].some((key) =>
    /^(frozen[ _-]?balance|(?:total[ _-]?)?(?:consumed|spent|recharged))$/i.test(key?.trim() ?? ""),
  );
}

export function getConnectionQuotaRemaining(connection: any, quotaData: any): number {
  const quota = quotaData[connection.id]?.quotas?.[0];
  if (!quota) return Number.POSITIVE_INFINITY;
  if (typeof quota.remaining === "number") return quota.remaining;
  return Number.POSITIVE_INFINITY;
}

export function getQuotaAvailabilityRank(connection: Pick<QuotaConnection, "id">, quotaData: Record<string, QuotaData>): number {
  const quota = quotaData[connection.id];
  return quotaAvailability(quota?.quotas ?? [], quota?.noteType);
}

/**
 * Rank spendable capacity without treating missing values as empty balances
 * @param rows Normalized account rows
 * @param noteType Account-level availability note
 * @return Available, depleted or unknown in display order
 */
export function quotaAvailability(rows: QuotaRow[], noteType?: string | null): 0 | 1 | 2 {
  const usable = rows.filter((row) => !isFrozenBalanceQuota(row));
  if (noteType === "unlimited" || usable.some((row) => row.unlimited)) return 0;
  const values = usable.map((row) => {
    const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
    if (isCreditBalanceQuota(row)) {
      if (finite(row.actualRemaining)) return row.actualRemaining;
      if (finite(row.remaining)) return row.remaining;
      if (finite(row.actualTotal) && finite(row.actualUsed)) return row.actualTotal - row.actualUsed;
      if (finite(row.remainingPercentage)) return row.remainingPercentage;
      if (finite(row.total)) return row.total - (row.used ?? 0);
    } else {
      if (finite(row.remainingPercentage)) return row.remainingPercentage;
      if (finite(row.remaining)) return row.remaining;
      if (finite(row.total) && row.total > 0 && finite(row.used)) return row.total - row.used;
    }
    return null;
  });

  if (values.some((value) => value !== null && value > 0)) return 0;
  return values.length && values.every(Number.isFinite) ? 1 : 2;
}

// Stable group-by-provider: first-seen provider order, original order within group.
function groupByProviderStable(connections: any[]): any[] {
  const seen = new Map();
  for (const conn of connections) {
    const key = conn.provider || "";
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push(conn);
  }
  return Array.from(seen.values()).flat();
}

export function sortVisibleConnections(
  connections: any[],
  quotaData: any,
  expiringFirst: boolean,
  providerFilter: string,
  quotaSortMode: string,
): any[] {
  const compareAvailability = (a: any, b: any) =>
    getQuotaAvailabilityRank(a, quotaData) - getQuotaAvailabilityRank(b, quotaData);

  if (providerFilter === "codex" && quotaSortMode !== "default") {
    return [...connections].sort((a, b) => {
      const availabilityDiff = compareAvailability(a, b);
      if (availabilityDiff !== 0) return availabilityDiff;
      const remainingA = getConnectionQuotaRemaining(a, quotaData);
      const remainingB = getConnectionQuotaRemaining(b, quotaData);
      const remainingDiff =
        quotaSortMode === "remaining-asc"
          ? remainingA - remainingB
          : remainingB - remainingA;
      if (remainingDiff !== 0) return remainingDiff;
      return (getConnectionLabel(a) || "").localeCompare(
        getConnectionLabel(b) || "",
      );
    });
  }

  if (!expiringFirst) {
    return groupByProviderStable([...connections].sort(compareAvailability));
  }

  const now = Date.now();
  const earliestReset = new Map(connections.map((connection) => {
    const resetTimes = (quotaData[connection.id]?.quotas || [])
      .map((quota) => new Date(quota.resetAt || "").getTime())
      .filter((time) => time >= now);
    return [connection.id, Math.min(...resetTimes)];
  }));

  return [...connections].sort((a, b) => {
    const aReset = earliestReset.get(a.id);
    const bReset = earliestReset.get(b.id);
    if (aReset !== bReset) return aReset - bReset;
    return compareAvailability(a, b);
  });
}

/**
 * Decide whether a quota refresh should include one connection
 *
 * @param {Pick<QuotaConnection, "id" | "provider">} connection Connection identity
 * @param {ReadonlySet<string>} visibleIds Accounts represented by visible provider cards
 * @param {boolean} force Whether this is an explicit refresh-all request
 * @param {number} tick Current auto-refresh tick
 * @param {number} claudeEvery Auto-refresh interval for Claude, in ticks
 * @return {boolean} True when the connection should be queried
 */
export function shouldFetchQuotaConnection(
  connection: Pick<QuotaConnection, "id" | "provider">,
  visibleIds: ReadonlySet<string>,
  force: boolean,
  tick: number,
  claudeEvery: number,
): boolean {
  if (force) return true;
  if (!visibleIds.has(String(connection.id))) return false;
  return connection.provider !== "claude" || tick % claudeEvery === 0;
}

export function buildLoadingState(connections: any[]): Record<string, boolean> {
  const nextLoadingState = {};
  connections.forEach((connection) => {
    nextLoadingState[connection.id] = true;
  });
  return nextLoadingState;
}

export function filterQuotaStateByConnections(state: any, connections: any[]): any {
  const visibleIds = new Set(connections.map((connection) => connection.id));
  return Object.fromEntries(
    Object.entries(state).filter(([id]) => visibleIds.has(id)),
  );
}

export function getConnectionsPageRange(pagination: any): { start: number; end: number } {
  if (!pagination.total) {
    return { start: 0, end: 0 };
  }
  const start = (pagination.page - 1) * pagination.pageSize + 1;
  const end = Math.min(pagination.page * pagination.pageSize, pagination.total);
  return { start, end };
}

export function getConnectionsEmptyMessage(
  totals: any,
  providerFilter: string,
  accountFilter: string,
): { icon: string; title: string; description: string } {
  if (!totals.eligibleConnections) {
    return {
      icon: "cloud_off",
      title: "No Providers Connected",
      description:
        "Connect to providers with OAuth to track your API quota limits and usage.",
    };
  }
  if (!totals.providerFilteredConnections) {
    return {
      icon: "filter_alt_off",
      title: "No Accounts Match Current Filters",
      description:
        providerFilter === "all"
          ? translate("Try changing the account status filter to see more quota trackers.")
          : `No ${accountFilter === "inactive" ? "turned off" : accountFilter === "active" ? "active" : "matching"} accounts found for ${providerFilter}.`,
    };
  }
  return {
    icon: "filter_alt_off",
    title: "No Accounts On This Page",
    description:
      "Try moving to another page or refreshing the current filters.",
  };
}

export function sortRequestFromExpiringFirst(expiringFirst: boolean): string {
  return expiringFirst ? "expiring" : "priority";
}

export function getPageSizeLabel(pageSize: number, isCustomPageSize: boolean): string {
  return isCustomPageSize ? `Custom: ${pageSize} / page` : `${pageSize} / page`;
}

export function getConnectionsPaginationSummary(pagination: any): string {
  const { start, end } = getConnectionsPageRange(pagination);
  return `Showing ${start}-${end} of ${pagination.total}`;
}

export function getSafePagination(pagination: any, fallbackPageSize: number): any {
  return (
    pagination || {
      page: 1,
      pageSize: fallbackPageSize,
      total: 0,
      totalPages: 1,
    }
  );
}

export function getSafeTotals(totals: any, fallbackTotal: number = 0): any {
  return (
    totals || {
      eligibleConnections: fallbackTotal,
      providerFilteredConnections: fallbackTotal,
    }
  );
}

export function shouldResetPage(previousValue: any, nextValue: any): boolean {
  return previousValue !== nextValue;
}

export function getPaginationPageValue(dataPagination: any, fallbackPage: number): any {
  return dataPagination?.page || fallbackPage;
}

export function getProviderOptions(dataProviderOptions: any): any[] {
  return dataProviderOptions || [];
}

export async function reconcileConnectionsPage(fetchConnections: any, targetPage: any): Promise<any> {
  return await fetchConnections(targetPage);
}

export type QuotaConnectionsSnapshot = {
  connections: QuotaConnection[];
  totals: {
    eligibleConnections: number;
    providerFilteredConnections: number;
    [key: string]: number;
  };
  localAgentProviders?: string[];
  savedAt: number;
};

let memoryConnectionsSnapshot: QuotaConnectionsSnapshot | null = null;
const memoryQuotaFetchTimestamps = new Map<string, number>();

/**
 * Read the cached quota connection list snapshot (memory first, then sessionStorage)
 *
 * @return {QuotaConnectionsSnapshot | null} Cached snapshot when available
 */
export function getQuotaConnectionsSnapshot(): QuotaConnectionsSnapshot | null {
  if (memoryConnectionsSnapshot) return memoryConnectionsSnapshot;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage?.getItem(QUOTA_CONNECTIONS_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.connections)) return null;
    memoryConnectionsSnapshot = parsed;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Persist the latest quota connection list snapshot to memory and sessionStorage
 *
 * @param {Omit<QuotaConnectionsSnapshot, "savedAt">} snapshot Connection list and totals
 */
export function setQuotaConnectionsSnapshot(
  snapshot: Omit<QuotaConnectionsSnapshot, "savedAt">,
): void {
  const next: QuotaConnectionsSnapshot = {
    connections: Array.isArray(snapshot.connections) ? snapshot.connections : [],
    totals: snapshot.totals || { eligibleConnections: 0, providerFilteredConnections: 0 },
    localAgentProviders: Array.isArray(snapshot.localAgentProviders) ? snapshot.localAgentProviders : [],
    savedAt: Date.now(),
  };
  memoryConnectionsSnapshot = next;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.setItem(QUOTA_CONNECTIONS_SNAPSHOT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota failures
  }
}

/**
 * Clear the in-memory and sessionStorage connection snapshot (used by tests)
 */
export function clearQuotaConnectionsSnapshot(): void {
  memoryConnectionsSnapshot = null;
  memoryQuotaFetchTimestamps.clear();
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.removeItem(QUOTA_CONNECTIONS_SNAPSHOT_KEY);
  } catch {
    // Ignore storage access failures
  }
}

/**
 * Record the timestamp of a completed quota fetch for a connection
 *
 * @param {string} connectionId Connection id
 */
export function markQuotaConnectionFetched(connectionId: string): void {
  if (!connectionId) return;
  memoryQuotaFetchTimestamps.set(String(connectionId), Date.now());
}

/**
 * Return whether a connection's cached quota is fresh enough to skip initial mount re-fetch
 *
 * @param {string} connectionId Connection id
 * @param {Record<string, QuotaData>} quotaData Current hydrated quota state
 * @param {number} ttlMs Freshness window in milliseconds
 * @return {boolean} True when cached quota exists and is still fresh
 */
export function isQuotaEntryFresh(
  connectionId: string,
  quotaData: Record<string, QuotaData>,
  ttlMs: number = QUOTA_CACHE_FRESH_MS,
): boolean {
  const id = String(connectionId || "");
  if (!id || !quotaData[id]) return false;
  if ((id === "local-agent-antigravity" || id === "local-agent-antigravity_ide") &&
      (quotaData[id].isCachedSnapshot || !quotaData[id].quotas?.length)) return false;
  const memTs = memoryQuotaFetchTimestamps.get(id);
  if (typeof memTs === "number" && Date.now() - memTs < ttlMs) return true;
  const cachedAt = quotaData[id]?.cachedAt;
  if (typeof cachedAt === "string" && cachedAt) {
    const parsed = Date.parse(cachedAt);
    if (Number.isFinite(parsed) && Date.now() - parsed < ttlMs) return true;
  }
  return false;
}

export function getQuotaCache(): any {
  if (typeof window === "undefined") return {};
  try {
    const cached = window.localStorage.getItem(QUOTA_CACHE_KEY);
    return cached ? JSON.parse(cached) : {};
  } catch (error) {
    console.error("Error reading quota cache:", error);
    return {};
  }
}

export function setQuotaCache(connectionId: any, quotaEntry: any): void {
  if (typeof window === "undefined") return;
  try {
    const cache = getQuotaCache();
    const cachedAt =
      quotaEntry?.isCachedSnapshot === true && quotaEntry?.cachedAt
        ? quotaEntry.cachedAt
        : new Date().toISOString();
    cache[connectionId] = {
      ...quotaEntry,
      cachedAt,
    };
    window.localStorage.setItem(QUOTA_CACHE_KEY, JSON.stringify(cache));
  } catch (error) {
    console.error("Error writing quota cache:", error);
  }
}

/**
 * Format ISO date string to countdown format (inspired by vscode-antigravity-cockpit)
 * @param {string|Date} date - ISO date string or Date object
 * @returns {string} Formatted countdown (e.g., "2d 5h 30m", "4h 40m", "15m") or "-"
 */
export function formatResetTime(date: string | Date | null | undefined): string {
  if (!date) return "-";

  try {
    const resetDate = typeof date === "string" ? new Date(date) : date;
    const now = new Date();
    const diffMs = resetDate.getTime() - now.getTime();

    if (diffMs <= 0) return "-";

    const totalMinutes = Math.ceil(diffMs / (1000 * 60));
    
    // < 60 minutes: show only minutes
    if (totalMinutes < 60) {
      return `${totalMinutes}m`;
    }
    
    const totalHours = Math.floor(totalMinutes / 60);
    const remainingMinutes = totalMinutes % 60;
    
    // < 24 hours: show hours and minutes
    if (totalHours < 24) {
      return `${totalHours}h ${remainingMinutes}m`;
    }
    
    // >= 24 hours: show days, hours, and minutes
    const days = Math.floor(totalHours / 24);
    const remainingHours = totalHours % 24;
    return `${days}d ${remainingHours}h ${remainingMinutes}m`;
  } catch (error) {
    return "-";
  }
}

/**
 * Get Tailwind color class based on percentage
 * @param {number} percentage - Remaining percentage (0-100)
 * @returns {string} Color name: "green" | "yellow" | "red"
 */
export function getStatusColor(percentage: number): string {
  if (percentage > 70) return "green";
  if (percentage >= 30) return "yellow";
  return "red"; // 0-29% including 0% (out of quota) - show red
}

/**
 * Get status emoji based on percentage
 * @param {number} percentage - Remaining percentage (0-100)
 * @returns {string} Emoji: "🟢" | "🟡" | "🔴"
 */
export function getStatusEmoji(percentage: number): string {
  if (percentage > 70) return "🟢";
  if (percentage >= 30) return "🟡";
  return "🔴"; // 0-29% including 0% (out of quota) - show red
}

/**
 * Calculate remaining percentage
 * @param {number} used - Used amount
 * @param {number} total - Total amount
 * @returns {number} Remaining percentage (0-100)
 */
export function calculatePercentage(used: number, total: number): number {
  if (!total || total === 0) return 0;
  if (!used || used < 0) return 100;
  if (used >= total) return 0;

  return Math.round(((total - used) / total) * 100);
}

/**
 * Provider brand colors, used for the accent rail on quota cards
 */
const PROVIDER_BRAND_COLOR: Record<string, string> = {
  github: "#000000",
  antigravity: "#4285F4",
  codex: "#10A37F",
  kiro: "#FF9900",
  qoder: "#EC4899",
  "qoder-cn": "#EC4899",
  claude: "#D97757",
  deepseek: "#4D6BFE",
  ollama: "#111827",
  "opencode-go": "#3B82F6",
  stepfun: "#6366F1",
  "charm-hyper": "#7C3AED",
  "glm-cn": "#3859FF",
  xingchiapi: "#F59E0B",
  openminds: "#0D9488",
  "funtoken-api": "#0969DA",
  u1s1: "#E8590C",
  "u1s1-cn": "#D9480F",
  gemini: "#4285F4",
  openrouter: "#F97316",
  grok: "#000000",
  copilot: "#6E40C9",
  cursor: "#111827",
  opencode: "#E87040",
  cline: "#5B9BD5",
  kilocode: "#FF6B6B",
  roo: "#FF6B6B",
  continue: "#7C3AED",
  jcode: "#FF6B35",
  "deepseek-tui": "#4D6BFE",
  "grok-build": "#111827",
  hermes: "#8B5CF6",
  droid: "#00D4FF",
  xai: "#000000",
  qwen: "#615CED",
  moonshot: "#16C098",
  zhipu: "#3859FF",
  doubao: "#0A7CFF",
};

/**
 * Get the brand color of a provider
 *
 * @param {string} provider Provider id
 * @return {string} Hex color
 */
export function providerBrandColor(provider?: string | null): string {
  return PROVIDER_BRAND_COLOR[String(provider || "").toLowerCase()] || "#64748B";
}

/**
 * Label and tone for a provider note, shared by the status chip and the note
 * title so one meaning is never phrased two ways.
 *
 * @param {string} noteType Semantic note type from the usage API
 * @return {Object} Label and tone
 */
export function getQuotaNoteStatus(noteType: string): {
  label: string;
  tone: "ok" | "warn" | "err" | "muted";
} {
  if (noteType === "unlimited") {
    return { label: translate("Unlimited"), tone: "ok" };
  }
  if (noteType === "notreported") {
    return { label: translate("Cannot get usage limits"), tone: "muted" };
  }
  if (noteType === "noquota") {
    return { label: translate("No quota data"), tone: "muted" };
  }
  if (noteType === "credentials") {
    return { label: translate("Credentials missing"), tone: "warn" };
  }
  if (noteType === "auth") {
    return { label: translate("Auth failed"), tone: "err" };
  }
  if (noteType === "parse") {
    return { label: translate("Bad response"), tone: "err" };
  }
  if (noteType === "perrequest") {
    return { label: translate("Per request"), tone: "muted" };
  }
  if (noteType === "metered") {
    return { label: translate("Metered usage"), tone: "muted" };
  }
  if (noteType === "unavailable") {
    return { label: translate("Query failed"), tone: "err" };
  }
  return { label: translate("Note"), tone: "muted" };
}

export function hasZcodePlanStarted(plan: { startsAt?: string | null }): boolean {
  return Boolean(plan.startsAt && Date.parse(plan.startsAt) <= Date.now());
}

/**
 * Resolve the status chip of a quota account: disabled, failed, or how tight
 * its remaining quota is.
 *
 * @param {Object} conn Connection record
 * @param {Object} quota Quota entry for the connection
 * @param {string} error Error message for the connection
 * @return {Object} Status chip descriptor
 */
export function getQuotaAccountStatus(
  conn: QuotaConnection | null | undefined,
  quota: QuotaData | null | undefined,
  error: string | null | undefined,
): {
  label: string;
  tone: "ok" | "warn" | "err" | "muted";
} {
  if (conn?.isActive === false) {
    return { label: translate("Disabled"), tone: "muted" };
  }
  if (error) {
    return { label: translate("Error"), tone: "err" };
  }

  const rows: QuotaRow[] = quota?.quotas || [];
  if (!rows.length) {
    if (quota?.raw?.pendingPlans?.length) {
      const waitingForBalance = quota.raw.pendingPlans.every((plan) => hasZcodePlanStarted(plan));
      return { label: translate(waitingForBalance ? "Awaiting balance sync" : "Pending activation"), tone: "muted" };
    }
    if (quota?.raw?.clientOffline === true) {
      return { label: translate("Client offline"), tone: "warn" };
    }
    // The provider note carries the real reason — never label it "no limits"
    if (quota?.message) {
      const note = getQuotaNoteStatus(quota.noteType);
      return { label: note.label, tone: note.tone };
    }
    return { label: translate("Normal"), tone: "ok" };
  }

  const balances = rows.filter((row: QuotaRow) => isCreditBalanceQuota(row));
  if (balances.length) {
    const rank = quotaAvailability(rows, quota?.noteType);
    if (rank === 2) return { label: translate("Unknown"), tone: "muted" };
    return rank === 0
      ? { label: translate("Normal"), tone: "ok" }
      : { label: translate("Critical"), tone: "err" };
  }

  const worst = Math.min(...rows.map((row: QuotaRow) => getRemainingPercentage(row)));
  if (worst < 30) return { label: translate("Critical"), tone: "err" };
  if (worst < 70) return { label: translate("Tight"), tone: "warn" };
  return { label: translate("Plenty"), tone: "ok" };
}

/**
 * Detect a credit-balance row: it carries an amount (and currency), not a
 * quota ceiling, so it must be rendered as a balance instead of a progress bar.
 *
 * @param {Object} quota Normalized quota row
 * @returns {boolean} True when the row is a balance
 */
export function isCreditBalanceQuota(quota: QuotaRow | null | undefined): boolean {
  if (!quota) return false;
  if (quota.isCreditBalance === true) return true;
  if (quota.isCreditBalance === false) return false;
  if (quota.modelKey) return false;
  if (/balance|credit|余额|积分/i.test(String(quota.name || ""))) return true;
  // No reset time + a non-zero total usually means "remaining amount".
  return !quota.resetAt && quota.remaining === undefined && (quota.total ?? 0) > 0 && !quota.used;
}

/**
 * Get remaining percentage from a normalized quota row
 * @param {Object} quota - Normalized quota object
 * @returns {number} Remaining percentage (0-100)
 */
export function getRemainingPercentage(quota: any): number {
  if (quota?.remainingPercentage !== undefined) {
    return Math.round(quota.remainingPercentage);
  }

  if (quota?.remaining !== undefined) {
    return Math.max(0, Math.round(quota.remaining));
  }

  return calculatePercentage(quota?.used, quota?.total);
}

export function getQuotaVisibilityKey(quota: any): string {
  if (!quota || typeof quota !== "object") return "";
  return String(quota.modelKey || quota.name || "").trim();
}

/**
 * Trim hidden quota keys to only those matching currently valid quotas.
 * Stale or obsolete model keys are dropped.
 */
export function trimHiddenQuotaKeys(hidden: any[] = [], quotas: any[] = []): any[] {
  if (!Array.isArray(hidden) || hidden.length === 0) return [];
  const validKeys = new Set(quotas.map(getQuotaVisibilityKey).filter(Boolean));
  return [...new Set(hidden.map((k) => String(k).trim()).filter((k) => validKeys.has(k)))];
}

function getProviderHiddenQuotaSet(provider: any, quotaVisibility: any, quotas: any[] = []): Set<string> {
  const hidden = quotaVisibility?.[provider]?.hidden;
  if (!Array.isArray(hidden) || hidden.length === 0) return new Set<string>();
  const trimmed = quotas.length > 0 ? trimHiddenQuotaKeys(hidden, quotas) : hidden;
  return new Set(trimmed.map(String));
}

export function filterQuotasByVisibility(provider: any, quotas: any[] = [], quotaVisibility: any = {}): any[] {
  if (!Array.isArray(quotas) || quotas.length === 0) return [];
  const hidden = getProviderHiddenQuotaSet(provider, quotaVisibility, quotas);
  if (hidden.size === 0) return quotas;
  return quotas.filter((quota) => !hidden.has(getQuotaVisibilityKey(quota)));
}

export function getHiddenQuotaRows(provider: any, quotas: any[] = [], quotaVisibility: any = {}): any[] {
  if (!Array.isArray(quotas) || quotas.length === 0) return [];
  const hidden = getProviderHiddenQuotaSet(provider, quotaVisibility, quotas);
  if (hidden.size === 0) return [];
  return quotas.filter((quota) => hidden.has(getQuotaVisibilityKey(quota)));
}

/**
 * Parse provider-specific quota structures into normalized array
 * @param {string} provider - Provider name (github, antigravity, codex, kiro, claude)
 * @param {Object} data - Raw quota data from provider
 * @returns {Array<Object>} Normalized quota objects with { name, used, total, resetAt }
 */
export function parseQuotaData(provider: string, data: any): any[] {
  if (!data || typeof data !== "object") return [];

  const normalizedQuotas = [];

  try {
    switch (provider.toLowerCase()) {
      case "github":
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "antigravity":
        if (data.quotas) {
          const entries = Object.entries<any>(data.quotas);
          const weeklyKeys = new Set(["gemini_weekly", "claude_gpt_weekly"]);
          const sessionKeys = new Set(["gemini_session", "claude_gpt_session"]);
          const summaryKeys = new Set([...weeklyKeys, ...sessionKeys]);
          const geminiModels = entries.filter(([k]) => k.startsWith("gemini-") && !k.includes("image"));
          const claudeModels = entries.filter(([k]) => k.startsWith("claude-"));
          const imageModels = entries.filter(([k]) => k.includes("image"));
          const summaryModels = entries.filter(([k]) => summaryKeys.has(k));
          const otherModels = entries.filter(([k]) => !k.startsWith("gemini-") && !k.startsWith("claude-") && !k.includes("image") && !summaryKeys.has(k));

          // Summary keys from retrieveUserQuotaSummary
          const hasGeminiWeekly = Boolean(data.quotas.gemini_weekly);
          const hasGeminiSession = Boolean(data.quotas.gemini_session);
          const hasClaudeWeekly = Boolean(data.quotas.claude_gpt_weekly);
          const hasClaudeSession = Boolean(data.quotas.claude_gpt_session);

          // 1. Gemini Family:
          if (hasGeminiSession) {
            summaryModels.filter(([k]) => k === "gemini_session").forEach(([modelKey, quota]) => {
              normalizedQuotas.push({
                name: quota.displayName || modelKey,
                modelKey,
                used: quota.used || 0,
                total: quota.total || 0,
                resetAt: quota.resetAt || null,
                remainingPercentage: quota.remainingPercentage,
              });
            });
          } else if (geminiModels.length > 0) {
            const rep = geminiModels.reduce((min, cur) =>
              (cur[1].remainingPercentage ?? 100) < (min[1].remainingPercentage ?? 100) ? cur : min
            )[1];
            // Only show synthesized Gemini row if its resetAt differs from weekly (i.e. it represents a separate 5h window)
            const weeklyResetAt = data.quotas.gemini_weekly?.resetAt;
            const isDuplicateOfWeekly = hasGeminiWeekly && rep.resetAt === weeklyResetAt && (rep.remainingPercentage ?? 0) === 0;

            if (!isDuplicateOfWeekly) {
              normalizedQuotas.push({
                name: "Gemini (Flash / Pro)",
                modelKey: "gemini",
                used: rep.used || 0,
                total: rep.total || 0,
                resetAt: rep.resetAt || null,
                remainingPercentage: rep.remainingPercentage,
              });
            }
          }

          // Show Gemini weekly row if present
          if (hasGeminiWeekly) {
            summaryModels.filter(([k]) => k === "gemini_weekly").forEach(([modelKey, quota]) => {
              normalizedQuotas.push({
                name: quota.displayName || modelKey,
                modelKey,
                used: quota.used || 0,
                total: quota.total || 0,
                resetAt: quota.resetAt || null,
                remainingPercentage: quota.remainingPercentage,
              });
            });
          }

          // 2. Claude & GPT Family:
          if (hasClaudeSession) {
            summaryModels.filter(([k]) => k === "claude_gpt_session").forEach(([modelKey, quota]) => {
              normalizedQuotas.push({
                name: quota.displayName || modelKey,
                modelKey,
                used: quota.used || 0,
                total: quota.total || 0,
                resetAt: quota.resetAt || null,
                remainingPercentage: quota.remainingPercentage,
              });
            });
          } else if (claudeModels.length > 0) {
            const rep = claudeModels.reduce((min, cur) =>
              (cur[1].remainingPercentage ?? 100) < (min[1].remainingPercentage ?? 100) ? cur : min
            )[1];
            const weeklyResetAt = data.quotas.claude_gpt_weekly?.resetAt;
            const isDuplicateOfWeekly = hasClaudeWeekly && rep.resetAt === weeklyResetAt && (rep.remainingPercentage ?? 0) === 0;

            if (!isDuplicateOfWeekly) {
              normalizedQuotas.push({
                name: "Claude (Sonnet / Opus)",
                modelKey: "claude",
                used: rep.used || 0,
                total: rep.total || 0,
                resetAt: rep.resetAt || null,
                remainingPercentage: rep.remainingPercentage,
              });
            }
          }

          // Show Claude & GPT weekly row if present
          if (hasClaudeWeekly) {
            summaryModels.filter(([k]) => k === "claude_gpt_weekly").forEach(([modelKey, quota]) => {
              normalizedQuotas.push({
                name: quota.displayName || modelKey,
                modelKey,
                used: quota.used || 0,
                total: quota.total || 0,
                resetAt: quota.resetAt || null,
                remainingPercentage: quota.remainingPercentage,
              });
            });
          }

          // 3. Standalone Image Generation Models (unique usage)
          imageModels.forEach(([modelKey, quota]) => {
            normalizedQuotas.push({
              name: quota.displayName || modelKey,
              modelKey,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });

          // 4. Other models:
          // In Antigravity, GPT-OSS is explicitly documented by Google as part of the "Claude and GPT models" group:
          // ("Models within this group: Claude Opus, Claude Sonnet, GPT-OSS").
          // When summary quotas (claude_gpt_session / claude_gpt_weekly) are present, GPT-OSS is already represented
          // by the "Claude & GPT" family rows. We only include otherModels if no summary exists for that pool.
          if (!hasClaudeWeekly && !hasClaudeSession) {
            otherModels.forEach(([modelKey, quota]) => {
              normalizedQuotas.push({
                name: quota.displayName || modelKey,
                modelKey,
                used: quota.used || 0,
                total: quota.total || 0,
                resetAt: quota.resetAt || null,
                remainingPercentage: quota.remainingPercentage,
              });
            });
          }
        }
        break;

      case "codex":
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([quotaType, quota]) => {
            let displayName = quotaType;
            if (quotaType === "spark_session") displayName = "Spark (5h)";
            else if (quotaType === "spark_weekly") displayName = "Spark (Weekly)";
            else if (quotaType === "session") displayName = "5h";
            else if (quotaType === "weekly") displayName = "Weekly";
            else if (quotaType === "review_session") displayName = "Review (5h)";
            else if (quotaType === "review_weekly") displayName = "Review (Weekly)";

            normalizedQuotas.push({
              name: displayName,
              quotaType,
              used: quota.used || 0,
              total: quota.total || 0,
              remaining: quota.remaining,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "kiro":
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([quotaType, quota]) => {
            normalizedQuotas.push({
              name: quotaType,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "qoder":
      case "qoder-cn":
        // Qoder ships a `user` quota, an optional `organization` quota and —
        // when the account has redeemed a free-credit promo — an `addOn`
        // bucket. All share the shape {total, used, remaining, unit, resetAt}.
        // Skip any bucket whose total is 0: `personal_standard` accounts
        // report `user` as 0/0 (their grant lives in `addOn`) and most
        // accounts never have an organization bucket, so rendering "0/0"
        // rows is noise. Buckets holding an actual grant always have
        // total > 0 and are kept.
        // Don't forward Qoder's `remaining` field: it's an absolute credit
        // count, but getRemainingPercentage / QuotaTable interpret
        // `remaining` as a 0-100 percentage and would render 348 credits
        // as "348%". The percentage is computed from used/total instead.
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([quotaType, quota]) => {
            if (!quota || (Number(quota.total) || 0) === 0) {
              return;
            }
            normalizedQuotas.push({
              name:
                quotaType === "user"
                  ? "Personal"
                  : quotaType === "organization"
                    ? "Organization"
                    : quotaType === "addOn"
                      ? "Add-on"
                      : quotaType,
              used: quota.used || 0,
              total: quota.total || 0,
              unit: quota.unit,
              resetAt: quota.resetAt || null,
              // Qoder reports open-ended plans as a 9999 sentinel; the service
              // turns that into neverExpires so the row can read
              // "Never expires" instead of "N/A" or a year-9999 date.
              neverExpires: quota.neverExpires === true,
              // Present on add-on credits: links to Qoder's own usage page.
              detailUrl: quota.detailUrl || null,
            });
          });
        }
        break;

      case "claude":
        if (data.message) {
          // Handle error message case
          normalizedQuotas.push({
            name: "error",
            used: 0,
            total: 0,
            resetAt: null,
            message: data.message,
          });
        } else if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              remaining: quota.remaining !== undefined ? quota.remaining : Math.max(0, (quota.total || 100) - (quota.used || 0)),
              remainingPercentage: quota.remainingPercentage !== undefined ? quota.remainingPercentage : calculatePercentage(quota.used, quota.total),
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "vercel-ai-gateway":
        // Vercel returns currency credit balance, not request quotas.
        // The 'Remaining (USD)' row needs explicit remainingPercentage because
        // its used/total values would otherwise compute the wrong direction
        // (e.g. used=95.5 / total=100 → 4% instead of 96%).
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "codebuddy-cn":
      case "codebuddy-intl":
        // CodeBuddy CN/Intl mix recurring refill packs ("Monthly"/"Weekly"/...)
        // with one-shot bonus packs ("Bonus Pack N"). Forward `recurring`
        // so the UI can show "Expires in" for bonus packs (whose resetAt is
        // a hard expiry, not a refresh) instead of "Reset in".
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              recurring: quota.recurring !== false,
            });
          });
        }
        break;

      case "grok-cli":
        // Grok Build credits (on-demand window + prepaid balance).
        // Do NOT forward absolute `remaining` — getRemainingPercentage treats
        // it as a 0–100 percentage (same as Qoder). Use remainingPercentage.
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "kimi":
        // Weekly / Ratelimit from /v1/usages. Prefer remainingPercentage only.
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "deepseek":
      case "charm-hyper":
      case "stepfun":
        // Credit balance — remainingPercentage only (no absolute remaining).
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
              isCreditBalance: quota.isCreditBalance ?? true,
              currency: quota.currency || (name.includes("(") ? name.slice(name.indexOf("(") + 1, name.indexOf(")")) : "USD"),
            });
          });
        }
        break;

      case "cursor":
        // Plan spend is USD (cents from GetCurrentPeriodUsage). Forward
        // remainingPercentage only — do not pass absolute remaining (UI treats it as %).
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "groq":
        // Requests/Tokens rate-limit windows from response headers — absolute
        // used/total (calculatePercentage derives the bar), like Codex/Kiro.
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
            });
          });
        }
        break;

      case "ollama":
        // Session (5h) / Weekly (7d) / Monthly usage % from ollama.com/api/usage.
        // remainingPercentage only — no absolute remaining (UI treats remaining as %).
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
            });
          });
        }
        break;

      case "zed":
        // Edit predictions + optional hosted model_requests; unlimited uses remainingPercentage.
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
              unlimited: quota.unlimited,
            });
          });
        }
        break;

      case "minimax-code":
      case "minimax-code-global":
        // Service already returns dashboard-shaped rows: a credits balance
        // (isCreditBalance → 💰 with the amount as total) plus M Plan rate
        // windows as 0-100 percent rows. Pass through, preserving extras.
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.total || 0,
              remaining: quota.remaining,
              remainingPercentage: quota.remainingPercentage,
              resetAt: quota.resetAt || null,
              message: quota.message,
              isCreditBalance: quota.isCreditBalance,
              currency: quota.currency,
            });
          });
        }
        break;

      case "commandcode":
        if (data.quotas) {
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            const used = Number(quota.used) || 0;
            const total = Number(quota.total) || 0;
            const remaining =
              quota.remaining !== undefined ? Number(quota.remaining) : Math.max(0, total - used);
            const remainingPercentage =
              quota.remainingPercentage !== undefined
                ? Number(quota.remainingPercentage)
                : calculatePercentage(used, total);
            normalizedQuotas.push({
              name,
              used,
              total,
              remaining,
              remainingPercentage,
              monthlyCredits: quota.monthlyCredits,
              extraBalance: quota.extraBalance,
              resetAt: quota.resetAt || null,
              isCreditBalance: false,
              unlimited: quota.unlimited,
            });
          });
        }
        break;

      default:
        // Generic fallback for unknown providers
        if (data.quotas) {
          const isGlmProvider = provider === "glm" || provider === "glm-cn";
          Object.entries<any>(data.quotas).forEach(([name, quota]) => {
            normalizedQuotas.push({
              name,
              used: quota.used || 0,
              total: quota.isCreditBalance ? quota.total : quota.total || 0,
              remaining: quota.remaining,
              resetAt: quota.resetAt || null,
              remainingPercentage: quota.remainingPercentage,
              actualUsed: quota.actualUsed,
              actualTotal: quota.actualTotal,
              actualRemaining: quota.actualRemaining,
              usageDetails: Array.isArray(quota.usageDetails) ? quota.usageDetails : undefined,
              unlimited: quota.unlimited,
              // Credit balances are an amount, not a quota ceiling — keep the
              // flags so the UI can render them as a balance instead of a bar.
              isCreditBalance: isGlmProvider ? false : quota.isCreditBalance,
              currency: quota.currency,
            });
          });
        }
    }
  } catch (error) {
    console.error(`Error parsing quota data for ${provider}:`, error);
    return [];
  }

  const normalizedProvider = provider?.toLowerCase();
  if (normalizedProvider === "glm" || normalizedProvider === "glm-cn") {
    const glmRank = (name = "") => {
      const lower = name.toLowerCase();
      if (lower.startsWith("session")) return 0;
      if (lower.startsWith("weekly")) return 1;
      if (lower.startsWith("mcp")) return 2;
      return 99;
    };
    normalizedQuotas.sort((a, b) => glmRank(a.name) - glmRank(b.name));
    return normalizedQuotas;
  }

  if (normalizedProvider === "claude") {
    const CLAUDE_QUOTA_ORDER = {
      "session (5h)": 0,
      "weekly (7d)": 1,
      "weekly fable (7d)": 2,
      "weekly opus (7d)": 3,
      "weekly sonnet (7d)": 4,
    };
    normalizedQuotas.sort((a, b) => (CLAUDE_QUOTA_ORDER[a.name] ?? 99) - (CLAUDE_QUOTA_ORDER[b.name] ?? 99));
    return normalizedQuotas;
  }

  // Sort quotas according to PROVIDER_MODELS order
  const modelOrder: any[] = getModelsByProviderId(provider);
  if (modelOrder.length > 0) {
    const orderMap = new Map(modelOrder.map((m, i) => [m.id, i]));
    
    normalizedQuotas.sort((a, b) => {
      // Use modelKey for antigravity (mapped to family anchor), otherwise use name
      let keyA = a.modelKey || a.name;
      let keyB = b.modelKey || b.name;
      if (keyA === "gemini" || keyA === "gemini_session") keyA = "gemini-3.8-flash-high";
      if (keyA === "claude" || keyA === "claude_gpt_session") keyA = "claude-sonnet-4-6";
      if (keyB === "gemini" || keyB === "gemini_session") keyB = "gemini-3.8-flash-high";
      if (keyB === "claude" || keyB === "claude_gpt_session") keyB = "claude-sonnet-4-6";
      const orderA = orderMap.get(keyA) ?? 999;
      const orderB = orderMap.get(keyB) ?? 999;
      return orderA - orderB;
    });
  }

  return normalizedQuotas;
}

// 默认配额表格每页展示条数
export const DEFAULT_QUOTA_TABLE_PAGE_SIZE = 3;

/**
 * 计算配额分页区间与总页数
 *
 * @param {number} totalItems 配额总数量
 * @param {number} [pageSize=DEFAULT_QUOTA_TABLE_PAGE_SIZE] 每页条数
 * @param {number} [currentPage=1] 当前页码
 * @return {{ totalPages: number, pageStart: number, pageEnd: number, effectivePageSize: number }} 分页计算结果
 */
export function calculateQuotaPagination(
  totalItems: number,
  pageSize: number = DEFAULT_QUOTA_TABLE_PAGE_SIZE,
  currentPage: number = 1,
): { totalPages: number; pageStart: number; pageEnd: number; effectivePageSize: number } {
  const effectivePageSize = Math.max(1, Number(pageSize) || DEFAULT_QUOTA_TABLE_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(totalItems / effectivePageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const pageStart = totalItems === 0 ? 0 : (safePage - 1) * effectivePageSize + 1;
  const pageEnd = Math.min(safePage * effectivePageSize, totalItems);
  return {
    totalPages,
    pageStart,
    pageEnd,
    effectivePageSize,
  };
}

export function formatResetTimeDisplay(resetTime: string | null | undefined) {
  if (!resetTime) return null;

  try {
    const date = new Date(resetTime);
    if (Number.isNaN(date.getTime())) return null;
    // Compact fixed-width format so timestamps fit on one line in the card
    // footer without being truncated or wrapped.
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  } catch {
    return null;
  }
}

const GENERIC_CHECKED_IN_MSG_RE =
  /^(?:success|ok|claimed|已领取|已簽到|已签到|今日已签到|今日已簽到|签到成功|簽到成功|already\s+checked\s+in(?:\s+today)?|checked\s+in(?:\s+today)?)\.?$/i;

/**
 * Return local calendar day as YYYY-MM-DD
 *
 * @param {Date} [now=new Date()] Reference date
 * @return {string} Formatted local date key
 */
export function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export type XingchiapiCheckinUiState = {
  canCheckin: boolean;
  checkedInToday: boolean;
  tooltip: string;
  ariaLabel: string;
  footerStatusText: string | null;
};

/**
 * Resolve check-in button state, tooltip, and footer note for XingchiAPI
 *
 * Only enables check-in when the live GET /api/v1/user/checkin status confirms eligibility
 *
 * @param {boolean} checkingIn Whether a check-in request is currently in flight
 * @param {QuotaData | null | undefined} quota Current quota entry for the connection
 * @param {boolean} [isLoading=false] Whether quota data is currently loading
 * @param {string | null | undefined} [error=null] Connection error message if any
 * @return {XingchiapiCheckinUiState} Resolved UI state
 */
export function getXingchiapiCheckinUiState(
  checkingIn: boolean,
  quota: QuotaData | null | undefined,
  isLoading: boolean = false,
  error: string | null | undefined = null,
): XingchiapiCheckinUiState {
  if (checkingIn) {
    const label = translate("Checking in...");
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: label,
      ariaLabel: label,
      footerStatusText: label,
    };
  }

  if (isLoading) {
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: translate("Checking check-in status..."),
      ariaLabel: translate("Check-in unavailable"),
      footerStatusText: null,
    };
  }

  if (quota?.noteType === "credentials") {
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: translate("Link your account token first to check in"),
      ariaLabel: translate("Check-in unavailable"),
      footerStatusText: null,
    };
  }

  if (quota?.noteType === "auth") {
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: translate("Account token expired, please re-link"),
      ariaLabel: translate("Check-in unavailable"),
      footerStatusText: null,
    };
  }

  const rawCandidate: any = quota?.raw;
  const raw =
    rawCandidate &&
    typeof rawCandidate === "object" &&
    !("checkedInToday" in rawCandidate) &&
    rawCandidate.raw &&
    typeof rawCandidate.raw === "object"
      ? rawCandidate.raw
      : rawCandidate;
  const isToday = raw?.lastCheckinDate === getLocalDateKey();
  const checkedInToday =
    raw?.checkedInToday === true ||
    (raw?.canCheckin !== true && isToday && raw?.lastCheckinOk === true);

  if (checkedInToday) {
    const baseText = translate("Checked in today");
    const msg = String(raw?.lastCheckinMessage || "").trim();
    const tooltip =
      msg && !GENERIC_CHECKED_IN_MSG_RE.test(msg)
        ? `${baseText}: ${translate(msg)}`
        : baseText;
    return {
      canCheckin: false,
      checkedInToday: true,
      tooltip,
      ariaLabel: baseText,
      footerStatusText: baseText,
    };
  }

  if (raw?.checkinDisabled === true) {
    const reason =
      typeof raw?.checkinDisabledReason === "string" && raw.checkinDisabledReason.trim()
        ? translate(raw.checkinDisabledReason.trim())
        : translate("Daily check-in is disabled for this account");
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: reason,
      ariaLabel: translate("Check-in unavailable"),
      footerStatusText: null,
    };
  }

  if (raw?.checkinStatusError) {
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: `${translate("Failed to query check-in status")}: ${translate(raw.checkinStatusError)}`,
      ariaLabel: translate("Check-in unavailable"),
      footerStatusText: null,
    };
  }

  const hasBlockingNote = Boolean(quota?.noteType && quota.noteType !== "none");
  if (!quota || hasBlockingNote || error) {
    const unavailable = translate("Check-in unavailable");
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: unavailable,
      ariaLabel: unavailable,
      footerStatusText: null,
    };
  }

  if (raw?.canCheckin === true) {
    return {
      canCheckin: true,
      checkedInToday: false,
      tooltip: translate("Check in now to claim today's quota"),
      ariaLabel: translate("Check in now"),
      footerStatusText: null,
    };
  }

  const unavailableReason =
    typeof raw?.checkinUnavailableReason === "string" ? raw.checkinUnavailableReason.trim() : "";
  if (unavailableReason) {
    const localizedReason = translate(unavailableReason);
    return {
      canCheckin: false,
      checkedInToday: false,
      tooltip: localizedReason,
      ariaLabel: localizedReason,
      footerStatusText: localizedReason,
    };
  }

  const unavailable = translate("Check-in unavailable");
  return {
    canCheckin: false,
    checkedInToday: false,
    tooltip: unavailable,
    ariaLabel: unavailable,
    footerStatusText: null,
  };
}

/**
 * Return the tooltip text when a Kimi Code or Kimi account is on the free tier
 * that does not support Kimi models yet, or null otherwise
 *
 * @param {QuotaConnection | null | undefined} conn Connection record
 * @param {QuotaData | null | undefined} quota Quota entry for the connection
 * @return {string | null} Localized warning tooltip, or null when not on free tier
 */
export function getKimiFreeTierTooltip(
  conn: QuotaConnection | null | undefined,
  quota: QuotaData | null | undefined,
): string | null {
  const provider = String(conn?.localAgentId || conn?.provider || "").toLowerCase();
  if (provider !== "kimicode" && provider !== "local-agent-kimicode" && provider !== "kimi") {
    return null;
  }
  const level = String(quota?.raw?.membershipLevel || "").trim().toUpperCase();
  const plan = String(quota?.plan || "").trim().toLowerCase();
  if (level !== "LEVEL_FREE" && plan !== "free") {
    return null;
  }
  return translate("Current plan does not support Kimi models");
}

function getQuotaCheckinDateKey(quota: QuotaData | null | undefined): string | null {
  if (quota?.raw?.checkinDate) {
    return quota.raw.checkinDate;
  }
  if (!quota?.cachedAt) {
    return null;
  }
  const parsed = new Date(quota.cachedAt);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return getLocalDateKey(parsed);
}

export function mergeAntigravityQuota(previous: QuotaData | undefined, incoming: QuotaData): QuotaData {
  if (incoming.quotas?.length) return incoming;
  if (previous?.quotas?.length) return { ...previous, isCachedSnapshot: true };
  return { ...incoming, message: incoming.message || "The quota query failed", noteType: incoming.noteType || "unavailable" };
}

/**
 * Preserve the last valid quota snapshot when a local desktop client is offline,
 * keeping daily check-in state valid only for the same calendar day
 *
 * @param {QuotaData | null | undefined} previous Previously stored or cached quota entry
 * @param {QuotaData} incoming Newly fetched quota entry
 * @param {string} [todayDateKey] Reference local YYYY-MM-DD date key
 * @return {QuotaData} Merged quota entry safe to display and cache
 */
export function mergeLocalAgentQuotaSnapshot(
  previous: QuotaData | null | undefined,
  incoming: QuotaData,
  todayDateKey: string = getLocalDateKey(),
): QuotaData {
  const prevWbMode = previous?.raw?.workbuddyAuth?.mode;
  const incomingWbMode = incoming?.raw?.workbuddyAuth?.mode;
  const prevMmMode = previous?.raw?.minimaxAuth?.mode;
  const incomingMmMode = incoming?.raw?.minimaxAuth?.mode;
  if (
    (prevWbMode && incomingWbMode && prevWbMode !== incomingWbMode) ||
    (prevMmMode && incomingMmMode && prevMmMode !== incomingMmMode)
  ) {
    // Switching between local client and browser auth modes must never inherit cached quotas or check-in state
    return incoming;
  }
  const incomingRows = Array.isArray(incoming?.quotas) ? incoming.quotas : [];
  const shouldKeepPrevious =
    incomingRows.length === 0 &&
    (incoming?.raw?.clientOffline === true || incoming?.raw?.preserveCached === true);
  if (shouldKeepPrevious) {
    const prevRows = Array.isArray(previous?.quotas) ? previous.quotas : [];
    const prevPending = Array.isArray(previous?.raw?.pendingPlans) ? previous.raw.pendingPlans : [];
    if (prevRows.length > 0 || prevPending.length > 0) {
      const sameDayCheckedIn =
        previous?.raw?.checkin?.done === true && getQuotaCheckinDateKey(previous) === todayDateKey;
      const latestWbAuth =
        incoming?.raw?.workbuddyAuth !== undefined
          ? incoming.raw.workbuddyAuth
          : previous?.raw?.workbuddyAuth;
      const latestMmAuth =
        incoming?.raw?.minimaxAuth !== undefined
          ? incoming.raw.minimaxAuth
          : previous?.raw?.minimaxAuth;
      return {
        ...previous,
        isCachedSnapshot: true,
        raw: {
          ...previous?.raw,
          clientOffline: incoming?.raw?.clientOffline === true,
          checkin: { done: sameDayCheckedIn },
          checkinDate: sameDayCheckedIn ? todayDateKey : null,
          ...(latestWbAuth !== undefined ? { workbuddyAuth: latestWbAuth } : {}),
          ...(latestMmAuth !== undefined ? { minimaxAuth: latestMmAuth } : {}),
        },
      };
    }
    return incoming;
  }

  const incomingAuthFailure =
    incomingRows.length === 0 &&
    (incoming?.noteType === "auth" || incoming?.noteType === "credentials");
  const checkedInToday =
    (incoming?.raw?.checkin?.done === true &&
      (!incoming.raw.checkinDate || incoming.raw.checkinDate === todayDateKey)) ||
    (!incomingAuthFailure &&
      previous?.raw?.checkin?.done === true &&
      getQuotaCheckinDateKey(previous) === todayDateKey);
  if (!incoming?.raw && !incoming?.isCachedSnapshot) {
    return incoming;
  }
  return {
    ...incoming,
    isCachedSnapshot: incoming.isCachedSnapshot === true,
    raw: {
      ...incoming.raw,
      clientOffline: false,
      checkin: { ...incoming.raw?.checkin, done: checkedInToday },
      checkinDate: checkedInToday ? todayDateKey : null,
    },
  };
}

/**
 * Resolve the badge label and tooltip when a card displays cached quota because
 * its local desktop client is not running
 *
 * @param {QuotaData | null | undefined} quota Quota entry for the connection
 * @return {{ label: string; tooltip: string } | null} Badge descriptor or null
 */
export function getClientOfflineBadgeInfo(
  quota: QuotaData | null | undefined,
): { label: string; tooltip: string } | null {
  if (quota?.raw?.clientOffline !== true) {
    return null;
  }
  const hasRows = Array.isArray(quota.quotas) && quota.quotas.length > 0;
  if (!hasRows) {
    return null;
  }
  return {
    label: translate("Cached"),
    tooltip: translate("WorkBuddy is not running, showing last cached quota; open WorkBuddy to refresh or check in"),
  };
}

/**
 * Select the dashboard color for a displayed percentage
 * @param percent Rounded remaining percentage
 * @return Visual tone independent of reminder thresholds
 */
export function quotaTone(percent: number): "ok" | "warn" | "err" {
  return percent > 70 ? "ok" : percent >= 30 ? "warn" : "err";
}

/**
 * Progress bar fill color by remaining ratio
 *
 * @param {"ok" | "warn" | "err"} tone semantic color
 * @return {string} Tailwind background class
 */
export function quotaBarClass(tone: "ok" | "warn" | "err"): string {
  if (tone === "err") return "bg-danger";
  if (tone === "warn") return "bg-warning";
  return "bg-success";
}

/**
 * Format a numeric balance while keeping sub-cent precision when non-zero beyond 2 decimals
 *
 * @param {unknown} amount Raw balance value
 * @return {string} Formatted decimal string
 */
export function formatBalanceAmount(amount: unknown): string {
  const num = Number(amount);
  if (amount == null || !Number.isFinite(num)) return "—";
  if (Math.abs(num) > 0 && Number(num.toFixed(2)) !== Number(num.toFixed(4))) {
    return num.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  }
  return num.toFixed(2);
}

/**
 * Resolve currency unit for a credit-balance row
 *
 * @param {QuotaRow} row Normalized quota row
 * @return {string} Currency label
 */
export function getBalanceCurrency(row: QuotaRow): string {
  const unit = row.currency || (/[(]([^)]+)[)]/.exec(String(row.name || ""))?.[1] ?? "");
  return unit.toLowerCase() === "points" ? translate("points") : unit;
}
