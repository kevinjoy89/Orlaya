import { makeKv } from "../helpers/kvStore.js";

export type UsageExchangeRate = { date: string; cnyPerUsd: number };

const kv = makeKv("system.usageExchangeRates.ecb");
const endpoint = "https://api.frankfurter.dev/v2/providers/ecb/rates";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RATE_AGE_DAYS = 7;
const REFRESH_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const EARLIEST_DATE = "2000-01-13";

type Observations = Record<string, number>;
const pending = new Map<string, Promise<Observations>>();
let retryAfter = 0;

function dayString(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && dayString(time) === value;
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function nearestRate(date: string, observations: Record<string, unknown>): UsageExchangeRate | undefined {
  const day = Date.parse(date);
  for (let age = 0; age <= MAX_RATE_AGE_DAYS; age++) {
    const observationDate = dayString(day - age * DAY_MS);
    const cnyPerUsd = observations[observationDate];
    if (isPositive(cnyPerUsd)) return { date: observationDate, cnyPerUsd };
  }
}

async function fetchRange(dates: string[]): Promise<Observations> {
  const from = dayString(Math.max(Date.parse(EARLIEST_DATE), Date.parse(dates[0]) - MAX_RATE_AGE_DAYS * DAY_MS));
  const today = dayString(Date.now());
  const lastDay = dates[dates.length - 1];
  const to = lastDay < today ? lastDay : today;
  const url = new URL(endpoint);
  url.search = new URLSearchParams({ base: "EUR", quotes: "USD,CNY", from, to }).toString();

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: "error" });
    if (!response.ok) throw new Error("ECB exchange rates unavailable");
    const data: unknown = await response.json();
    if (!Array.isArray(data)) throw new Error("Invalid ECB exchange rate response");

    const usdPerEuro: Observations = {};
    const cnyPerEuro: Observations = {};
    for (const row of data) {
      if (row?.base !== "EUR" || !isCalendarDay(row.date) || row.date < from || row.date > to || !isPositive(row.rate)) continue;
      if (row.quote === "USD") usdPerEuro[row.date] = row.rate;
      if (row.quote === "CNY") cnyPerEuro[row.date] = row.rate;
    }
    const observations: Observations = {};
    for (const [date, cny] of Object.entries(cnyPerEuro)) {
      const rate = cny / usdPerEuro[date];
      if (isPositive(rate)) observations[date] = rate;
    }
    const checkedAt = Date.now();
    const checks = Object.fromEntries(dates.map((date) => [`checked:${date}`, checkedAt]));
    await kv.setMany({ ...checks, ...observations }).catch(() => undefined);
    return observations;
  } catch {
    retryAfter = Date.now() + RETRY_MS;
    return {};
  }
}

export async function getUsageExchangeRates(dates: readonly string[]): Promise<Map<string, UsageExchangeRate>> {
  const now = Date.now();
  const latestDate = dayString(now + DAY_MS);
  const days = [...new Set(dates)].filter((date) => isCalendarDay(date) && date >= EARLIEST_DATE && date <= latestDate).sort();
  const result = new Map<string, UsageExchangeRate>();
  if (days.length === 0) return result;

  const observations: Record<string, unknown> = await kv.getAll().catch(() => ({}));
  const missing = days.filter((date) => {
    if (isPositive(observations[date])) return false;
    const checkedAt = observations[`checked:${date}`];
    if (!isPositive(checkedAt)) return true;
    // An older fallback can settle once the provider has had time to publish the day's observation
    const settledAt = Date.parse(date) + MAX_RATE_AGE_DAYS * DAY_MS;
    if (checkedAt >= settledAt && nearestRate(date, observations)) return false;
    return now - checkedAt >= REFRESH_MS;
  });
  const requests = new Set<Promise<Observations>>();
  const unrequested = missing.filter((date) => {
    const request = pending.get(date);
    if (request) requests.add(request);
    return !request;
  });
  if (unrequested.length > 0 && now >= retryAfter) {
    const request = fetchRange(unrequested).finally(() => {
      for (const date of unrequested) pending.delete(date);
    });
    for (const date of unrequested) pending.set(date, request);
    requests.add(request);
  }
  for (const fetched of await Promise.all(requests)) Object.assign(observations, fetched);

  for (const date of days) {
    const rate = nearestRate(date, observations);
    if (rate) result.set(date, rate);
  }
  return result;
}
