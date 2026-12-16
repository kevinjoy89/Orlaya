// Cost display model for the quick panel.
//
// The quick panel reads the same cost summary as the main window and derives
// only display-ready states from it. Nothing here recalculates a price: the
// reference and channel amounts, the discount and the comparable request count
// all come from the shared cost repository so both windows always agree.
import type {
  UsageCostSummary,
  UsageCurrency,
  UsageMoney,
  UsageRecordedMoney,
} from "@/shared/utils/usageMoney";
import type { OverviewPeriod, OverviewSource } from "../overview";

/** How one cost figure of a summary should be presented */
export type CostAmountState = "known" | "free" | "unknown" | "empty";

export interface QuickPanelCostMetrics {
  /** Reference cost amounts as displayed, in the global display currency first */
  reference: UsageRecordedMoney[];
  /** Channel cost amounts as displayed, in the global display currency first */
  channel: UsageRecordedMoney[];
  /** Savings of the comparable records, or null when nothing is comparable */
  savings: UsageMoney | null;
  /** Discount of the comparable records, or null when it cannot be shown */
  discount: number | null;
  /** Whether the discount covers a positive paired reference cost */
  hasDiscount: boolean;
  /** Records where both costs are available and comparable */
  comparableRequests: number;
  /** Every record in the window, including unpriced and legacy ones */
  totalRequests: number;
  /** Records whose stored amount predates reference pricing */
  legacyRequests: number;
  referenceState: CostAmountState;
  channelState: CostAmountState;
  /** Display currency of the summary */
  currency: UsageCurrency;
  /** Publication dates of the rates that converted the displayed amounts */
  exchangeDates: string[];
}

const COST_PATH = "/api/usage/costs";

/**
 * @param source Selected usage domain
 * @param period Selected period
 * @return The cost summary request for exactly one source and period
 */
export function costEndpoint(source: OverviewSource, period: OverviewPeriod): string {
  return `${COST_PATH}?source=${source}&period=${period}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function amount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function currency(value: unknown): UsageCurrency | null {
  return value === "USD" || value === "CNY" ? value : null;
}

function parseMoney(raw: unknown): UsageRecordedMoney | null {
  if (!isRecord(raw)) return null;
  const unit = currency(raw.currency);
  if (typeof raw.amount !== "number" || !Number.isFinite(raw.amount)) return null;
  return { amount: raw.amount, currency: unit };
}

function parseMoneyList(raw: unknown): UsageRecordedMoney[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parseMoney).filter((money): money is UsageRecordedMoney => money !== null);
}

function parseTotals(raw: unknown): UsageCostSummary["total"] | null {
  if (!isRecord(raw)) return null;
  const savings = parseMoney(raw.savings);
  return {
    requests: amount(raw.requests),
    reference: parseMoneyList(raw.reference),
    channel: parseMoneyList(raw.channel),
    legacy: parseMoneyList(raw.legacy),
    savings: savings && savings.currency ? { amount: savings.amount, currency: savings.currency } : null,
    discount: typeof raw.discount === "number" && Number.isFinite(raw.discount) ? raw.discount : null,
    comparableRequests: amount(raw.comparableRequests),
    legacyRequests: amount(raw.legacyRequests),
  };
}

/**
 * Validate and normalize a cost summary payload.
 *
 * Amount lists keep their original currencies so a missing exchange rate can
 * still show the recorded currency instead of a converted guess. Only the
 * totals are parsed: the quick panel never reads per-model or per-provider
 * breakdowns, so they are not validated here.
 *
 * @param raw Parsed JSON answer from the cost endpoint
 * @return The normalized summary, or null when the payload carries no totals
 */
export function parseUsageCostSummary(raw: unknown): UsageCostSummary | null {
  if (!isRecord(raw)) return null;
  const total = parseTotals(raw.total);
  if (!total) return null;
  return {
    currency: currency(raw.currency) ?? "USD",
    rateDates: Array.isArray(raw.rateDates)
      ? raw.rateDates.filter((date): date is string => typeof date === "string")
      : [],
    total,
    byModel: [],
    byProvider: [],
    buckets: [],
  };
}

function stateOf(
  amounts: UsageRecordedMoney[],
  totalRequests: number,
): CostAmountState {
  if (amounts.length > 0) return amounts.every((money) => money.amount === 0) ? "free" : "known";
  return totalRequests > 0 ? "unknown" : "empty";
}

/**
 * Derive the cost figures the quick panel shows for one summary.
 *
 * The reference total keeps every record with a known price, including the
 * records the discount cannot compare. The discount is only shown when the
 * comparable records carry a positive reference cost, because a zero reference
 * would turn the ratio into a meaningless division. A missing amount is an
 * unknown state, never a zero amount, and a recorded zero is a confirmed free
 * amount instead.
 *
 * @param summary Normalized cost summary, or null while it is unavailable
 * @return Display-ready cost metrics
 */
export function buildQuickPanelCostMetrics(
  summary: UsageCostSummary | null | undefined,
): QuickPanelCostMetrics {
  const totals = summary?.total;
  const currency = summary?.currency ?? "USD";
  const totalRequests = totals?.requests ?? 0;
  const reference = totals?.reference ?? [];
  const channel = totals?.channel ?? [];
  const comparableRequests = totals?.comparableRequests ?? 0;
  const discount = totals?.discount ?? null;
  const savings = totals?.savings ?? null;

  return {
    reference,
    channel,
    savings,
    discount,
    hasDiscount: discount !== null && comparableRequests > 0 && reference.some((money) => money.amount > 0),
    comparableRequests,
    totalRequests,
    legacyRequests: totals?.legacyRequests ?? 0,
    referenceState: stateOf(reference, totalRequests),
    channelState: stateOf(channel, totalRequests),
    currency,
    exchangeDates: summary?.rateDates ?? [],
  };
}
