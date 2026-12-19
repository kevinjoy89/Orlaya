/**
 * Pure quota view model for the quick panel.
 *
 * The model reuses the dashboard quota parser and helpers, but keeps its own
 * classification because the quick panel highlights values by reminder
 * thresholds (0 / 10 / 30 percent) rather than the dashboard's display tiers.
 */
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { agentToolName } from "@/shared/constants/agentTools";
import {
  getConnectionLabel,
  isCreditBalanceQuota,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils";
import { getQuotaSource } from "@/panel/pages/dashboard/usage/components/ProviderLimits/quotaSources";
import type {
  QuotaConnection,
  QuotaData,
  QuotaRow,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";

export type QuotaFilter = "all" | "provider" | "local";

/** Reminder levels ordered by the priority the quick panel displays them in */
export type QuotaLevel =
  | "depleted"
  | "tight"
  | "auth"
  | "attention"
  | "normal"
  | "unknown";

export type QuotaResetKind = "recurring" | "one_time" | "permanent" | "unknown";

export const QUOTA_LEVEL_ORDER: QuotaLevel[] = [
  "depleted",
  "tight",
  "auth",
  "attention",
  "normal",
  "unknown",
];

export const QUOTA_FILTERS: QuotaFilter[] = ["all", "provider", "local"];

export interface QuotaWindowView {
  id: string;
  name: string;
  remainingPercent: number | null;
  level: QuotaLevel;
  kind: QuotaResetKind;
  resetAt: string | null;
}

export interface QuotaItemView {
  id: string;
  source: "provider" | "local";
  provider: string;
  providerLabel: string;
  accountLabel: string | null;
  active: boolean;
  authRequired: boolean;
  level: QuotaLevel;
  worstPercent: number | null;
  windows: QuotaWindowView[];
}

export interface QuotaAccountInput {
  connection: QuotaConnection;
  quota?: QuotaData | null;
  /** Set by the loader for transport-level authorization failures */
  authRequired?: boolean;
}

type QuotaRowFlags = QuotaRow & {
  recurring?: boolean;
  neverExpires?: boolean;
};

/**
 * Map a remaining percentage to its reminder level.
 *
 * @param percent Remaining percentage (0..100), or null when unknown
 * @return The reminder level; unknown values are never treated as zero
 */
export function classifyQuotaPercent(percent: number | null | undefined): QuotaLevel {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return "unknown";
  const value = Math.max(0, Math.min(100, percent));
  if (value <= 0) return "depleted";
  if (value < 10) return "tight";
  if (value <= 30) return "attention";
  return "normal";
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function isFrozenBalance(row: QuotaRow): boolean {
  return isCreditBalanceQuota(row) && /frozen|consumed|spent|recharged/i.test(String(row.name || ""));
}

function creditBalanceValue(row: QuotaRow): number | null {
  return finiteNumber(row.remaining ?? row.total);
}

/**
 * Derive the remaining percentage from a normalized quota row.
 *
 * @param row Normalized quota row
 * @param noteType Optional account-level note type
 * @return Remaining percentage, or null when the row has no comparable ratio
 */
export function getQuotaPercent(row: QuotaRow | null | undefined, noteType?: string | null): number | null {
  if (!row) return null;
  const flags = row as QuotaRowFlags;
  if (flags.unlimited === true || noteType === "unlimited") return null;

  const remainingPercentage = finiteNumber(row.remainingPercentage);
  if (remainingPercentage !== null) return clampPercent(remainingPercentage);

  // Credit balances only have a percentage when the provider explicitly supplies one.
  // Absolute balances are displayed as amounts and remain outside percentage ordering.
  if (isCreditBalanceQuota(row)) return null;

  const remaining = finiteNumber(row.remaining);
  if (remaining !== null) return clampPercent(remaining);

  const used = finiteNumber(row.used);
  const total = finiteNumber(row.total);
  if (used !== null && total !== null && total > 0) {
    return clampPercent(((total - used) / total) * 100);
  }
  return null;
}

/**
 * Classify how a quota window ends or renews.
 *
 * @param row Normalized quota row
 * @param noteType Optional account-level note type
 * @return Recurring reset, one-time expiry, permanent validity, or unknown
 */
export function getQuotaResetKind(row: QuotaRow | null | undefined, noteType?: string | null): QuotaResetKind {
  if (!row) return "unknown";
  const flags = row as QuotaRowFlags;
  if (flags.unlimited === true || flags.neverExpires === true || noteType === "unlimited") {
    return "permanent";
  }
  if (flags.recurring === false) return "one_time";
  const resetMs = typeof row.resetAt === "string" ? Date.parse(row.resetAt) : Number.NaN;
  if (Number.isFinite(resetMs)) return "recurring";
  return "unknown";
}

function normalizedResetAt(row: QuotaRowFlags): string | null {
  const resetMs = typeof row.resetAt === "string" ? Date.parse(row.resetAt) : Number.NaN;
  return Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : null;
}

function buildWindow(row: QuotaRowFlags, index: number, noteType: string | null): QuotaWindowView {
  const kind = getQuotaResetKind(row, noteType);
  const remainingPercent = getQuotaPercent(row, noteType);
  const unlimited = row.unlimited === true || (noteType === "unlimited" && remainingPercent === null);
  const level: QuotaLevel = unlimited ? "normal" : classifyQuotaPercent(remainingPercent);
  const name = typeof row.name === "string" && row.name.trim()
    ? row.name.trim()
    : (typeof row.modelKey === "string" && row.modelKey.trim() ? row.modelKey.trim() : "");
  return {
    id: `${row.modelKey || row.name || "quota"}-${index}`,
    name,
    remainingPercent,
    level,
    kind,
    resetAt: kind === "permanent" ? null : normalizedResetAt(row),
  };
}

function localAgentIdOf(connection: QuotaConnection): string | null {
  if (typeof connection.localAgentId === "string" && connection.localAgentId) {
    return connection.localAgentId;
  }
  const provider = String(connection.provider || "");
  if (provider.startsWith("local-agent-")) return provider.slice("local-agent-".length);
  const id = String(connection.id || "");
  if (id.startsWith("local-agent-")) return id.slice("local-agent-".length);
  return null;
}

function providerLabelOf(connection: QuotaConnection, source: "provider" | "local"): string {
  if (source === "local") {
    const tool = localAgentIdOf(connection);
    return agentToolName(tool);
  }
  const provider = String(connection.provider || "");
  const meta = (AI_PROVIDERS as Record<string, { name?: string } | undefined>)[provider];
  return meta?.name || provider || "Quota";
}

/**
 * Build the view model for one quota account.
 *
 * @param connection Provider connection or local tool descriptor
 * @param quota Quota data keyed to the connection
 * @param options Additional auth-failure signal from the loader
 * @return The normalized account view model
 */
export function buildQuotaItem(
  connection: QuotaConnection,
  quota?: QuotaData | null,
  options: { authRequired?: boolean } = {},
): QuotaItemView {
  const provider = String(connection.provider || "");
  const source: "provider" | "local" =
    getQuotaSource(provider) === "local_agent" || connection.authType === "local_agent"
      ? "local"
      : "provider";
  const noteType = typeof quota?.noteType === "string" ? quota.noteType : null;
  const authRequired = options.authRequired === true || noteType === "auth" || noteType === "credentials";
  const rawRows = Array.isArray(quota?.quotas)
    ? (quota!.quotas as QuotaRowFlags[]).filter((row) => !isFrozenBalance(row))
    : [];
  let windows: QuotaWindowView[] = [];
  if (!authRequired) {
    if (rawRows.length > 0) {
      windows = rawRows.map((row, index) => buildWindow(row, index, noteType));
    } else if (noteType === "unlimited") {
      windows = [{
        id: "unlimited",
        name: "",
        remainingPercent: null,
        level: "normal",
        kind: "permanent",
        resetAt: null,
      }];
    }
  }

  const percentValues = windows
    .map((window) => window.remainingPercent)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const worstPercent = percentValues.length > 0 ? Math.min(...percentValues) : null;

  let level: QuotaLevel = "unknown";
  if (authRequired) {
    level = "auth";
  } else if (windows.length > 0) {
    const balances = rawRows.filter((row) => isCreditBalanceQuota(row));
    const limits = rawRows.filter((row) => !isCreditBalanceQuota(row));
    const knownBalanceValues = balances.map(creditBalanceValue).filter((value): value is number => value !== null);
    const hasPositiveBalance = knownBalanceValues.some((value) => value > 0);
    const allKnownBalancesEmpty = balances.length > 0 && knownBalanceValues.length === balances.length && !hasPositiveBalance;
    const knownWindowLevels = windows.map((window) => window.level).filter((value) => value !== "unknown");
    if (hasPositiveBalance || (balances.length > 0 && !allKnownBalancesEmpty && knownWindowLevels.some((value) => value !== "depleted"))) {
      level = "normal";
    } else if (allKnownBalancesEmpty && limits.every((row) => {
      const value = getQuotaPercent(row, noteType);
      return value !== null && value <= 0;
    })) {
      level = "depleted";
    } else if (knownWindowLevels.length > 0) {
      level = knownWindowLevels.reduce((worst, current) =>
        QUOTA_LEVEL_ORDER.indexOf(current) < QUOTA_LEVEL_ORDER.indexOf(worst) ? current : worst,
      );
    }
  }

  return {
    id: String(connection.id || provider),
    source,
    provider,
    providerLabel: providerLabelOf(connection, source),
    accountLabel: source === "local" ? null : (getConnectionLabel(connection) || connection.name?.trim() || null),
    active: connection.isActive !== false,
    authRequired,
    level,
    worstPercent: authRequired ? null : worstPercent,
    windows,
  };
}

/**
 * Build view models for all quota sources.
 *
 * @param inputs Connections paired with their quota data
 * @return Account view models in input order
 */
export function buildQuotaItems(inputs: QuotaAccountInput[]): QuotaItemView[] {
  return inputs.map((input) =>
    buildQuotaItem(input.connection, input.quota, { authRequired: input.authRequired }),
  );
}

/**
 * Filter accounts by the selected quota source view.
 *
 * @param items Account view models
 * @param filter Selected filter
 * @return Matching accounts; never drops anything for "all"
 */
export function filterQuotaItems(items: QuotaItemView[], filter: QuotaFilter): QuotaItemView[] {
  if (filter === "all") return items;
  return items.filter((item) => item.source === filter);
}

/**
 * Sort accounts by reminder priority, then by tightest remaining percentage.
 *
 * @param items Account view models
 * @return A new array in display order
 */
export function sortQuotaItems(items: QuotaItemView[]): QuotaItemView[] {
  const rank = (level: QuotaLevel) => {
    const index = QUOTA_LEVEL_ORDER.indexOf(level);
    return index === -1 ? QUOTA_LEVEL_ORDER.length : index;
  };
  return [...items].sort((a, b) => {
    const byLevel = rank(a.level) - rank(b.level);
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

export { maskAccountLabel } from "@/shared/quickPanel/accountLabel";

/**
 * Format the time left until a reset or expiry.
 *
 * @param resetAt ISO reset or expiry timestamp
 * @param nowMs Current time in milliseconds
 * @return Compact countdown, or null when unknown or already passed
 */
export function formatQuotaCountdown(
  resetAt: string | null | undefined,
  nowMs: number,
): string | null {
  if (!resetAt) return null;
  const resetMs = Date.parse(resetAt);
  if (!Number.isFinite(resetMs)) return null;
  const diffMs = resetMs - nowMs;
  if (diffMs <= 0) return null;
  const totalMinutes = Math.ceil(diffMs / 60000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;
  if (totalHours < 24) return `${totalHours}h ${remainingMinutes}m`;
  const days = Math.floor(totalHours / 24);
  return `${days}d ${totalHours % 24}h ${remainingMinutes}m`;
}

/**
 * Format a remaining percentage for display without rounding across thresholds.
 *
 * @param percent Remaining percentage
 * @return Display string such as "18%" or "9.6%"
 */
export function formatQuotaPercent(percent: number | null | undefined): string {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return "—";
  const rounded = Math.round(percent * 100) / 100;
  return `${rounded}%`;
}
