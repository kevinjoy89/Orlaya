import { getCurrentLocale } from "@/i18n/runtime";

export type UsageCurrency = "USD" | "CNY";

export interface UsageMoney {
  amount: number;
  currency: UsageCurrency;
}

export type UsageRecordedMoney = { amount: number; currency: UsageCurrency | null };

export interface UsageCostTotals {
  requests: number;
  reference: UsageMoney[];
  channel: UsageMoney[];
  legacy: UsageRecordedMoney[];
  estimate?: UsageRecordedMoney[];
  savings: UsageMoney | null;
  discount: number | null;
  comparableRequests: number;
  legacyRequests: number;
}

export interface UsageCostGroup {
  key: string;
  label: string;
  totals: UsageCostTotals;
  providers?: UsageCostGroup[];
  models?: string[];
  items?: UsageCostGroup[];
  model?: string;
  provider?: string;
  providerLabel?: string;
  lastUsed?: string;
}

export interface UsageCostBucket extends UsageCostGroup {}

export interface UsageCostSummary {
  currency: UsageCurrency;
  /** Publication dates of the exchange rates used to convert displayed amounts */
  rateDates?: string[];
  total: UsageCostTotals;
  byModel: UsageCostGroup[];
  byRawModel?: UsageCostGroup[];
  byProvider: UsageCostGroup[];
  byAccount?: UsageCostGroup[];
  byApiKey?: UsageCostGroup[];
  byEndpoint?: UsageCostGroup[];
  buckets: UsageCostBucket[];
}

export interface UsageCostDetail {
  reference: UsageMoney | null;
  channel: UsageMoney | null;
  savings: UsageMoney | null;
  discount: number | null;
  legacy: { amount: number; currency: UsageCurrency | null } | null;
  exchangeRate: { date: string; cnyPerUsd: number } | null;
}

export function usageEstimate(totals?: UsageCostTotals | null): UsageRecordedMoney[] {
  return totals?.estimate ?? (totals?.reference.length ? totals.reference : totals?.legacy ?? []);
}

export function formatUsageMoney(money: UsageRecordedMoney, maximumFractionDigits = 4): string {
  if (!money.currency) return new Intl.NumberFormat(getCurrentLocale(), { maximumFractionDigits }).format(money.amount);
  return new Intl.NumberFormat(getCurrentLocale(), {
    style: "currency",
    currency: money.currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2,
    maximumFractionDigits,
  }).format(money.amount);
}

export function getCompleteUsageDiscount(totals?: UsageCostTotals | null): number | null {
  return totals && totals.requests > 0 && totals.comparableRequests === totals.requests ? totals.discount : null;
}

export function formatUsageCostRatio(discount: number | null | undefined): string {
  if (discount == null) return "—";
  const ratio = 1 - discount;
  const number = new Intl.NumberFormat(getCurrentLocale(), { maximumFractionDigits: 3 });
  if (ratio > 0 && ratio < 0.001) return `<${number.format(0.001)}×`;
  return `${number.format(ratio)}×`;
}

export interface UsageCostChartPoint {
  key: string;
  label: string;
  reference: number | null;
  channel: number | null;
  unknownEstimate: number | null;
  originalReference: number | null;
  originalChannel: number | null;
}

export interface UsageCostChartSeries {
  points: UsageCostChartPoint[];
  currency: UsageCurrency;
  originalCurrency: UsageCurrency;
  isHourly: boolean;
  hasData: boolean;
  hasOriginalCosts: boolean;
  hasUnknownCosts: boolean;
}

/**
 * Shape bucketed usage cost summary data into multi-currency chart series
 *
 * @param {UsageCostSummary | null | undefined} costSummary Cost summary response
 * @returns {UsageCostChartSeries} Chart points, flags and currency metadata
 */
export function buildUsageCostChartSeries(
  costSummary?: UsageCostSummary | null,
): UsageCostChartSeries {
  const currency = costSummary?.currency ?? "USD";
  const originalCurrency: UsageCurrency = currency === "CNY" ? "USD" : "CNY";
  const buckets = costSummary?.buckets ?? [];
  const isHourly = buckets.some((bucket) => bucket.key.includes(" "));
  const days = new Set(
    buckets
      .filter((bucket) => bucket.key.includes(" "))
      .map((bucket) => bucket.key.split(" ")[0]),
  );
  const singleDayHourly = isHourly && days.size <= 1;

  const pick = (amounts: UsageRecordedMoney[], unit: UsageCurrency | null) =>
    amounts.find((amount) => amount.currency === unit)?.amount ?? null;

  const points: UsageCostChartPoint[] = buckets.map(({ key, totals }) => {
    const estimate = usageEstimate(totals);
    let label = key;
    if (isHourly && key.includes(" ")) {
      const [dayPart, timePart] = key.split(" ");
      label = singleDayHourly ? (timePart ?? key) : `${dayPart.slice(5)} ${timePart ?? ""}`.trim();
    }
    return {
      key,
      label,
      reference: pick(estimate, currency),
      channel: pick(totals.channel, currency),
      unknownEstimate: pick(estimate, null),
      originalReference: pick(estimate, originalCurrency),
      originalChannel: pick(totals.channel, originalCurrency),
    };
  });

  const hasUnknownCosts = points.some((point) => point.unknownEstimate != null);
  const hasOriginalCosts = points.some(
    (point) => point.originalReference != null || point.originalChannel != null,
  );
  const hasData = hasUnknownCosts
    || hasOriginalCosts
    || points.some((point) => point.reference != null || point.channel != null);

  return { points, currency, originalCurrency, isHourly, hasData, hasOriginalCosts, hasUnknownCosts };
}
