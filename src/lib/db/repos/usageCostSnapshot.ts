import {
  resolveUsageRates,
  type UsagePricingCatalog,
  type UsageRate,
} from "./pricingRepo.js";

export interface UsageCharge {
  amount: number;
  rate: UsageRate;
  aboveInputTokens?: number;
}

export interface UsageCostSnapshot {
  reference: UsageCharge | null;
  channel: UsageCharge | null;
  day?: string;
  legacy?: true;
}

interface UsageCostTokens {
  prompt_tokens?: number;
  input_tokens?: number;
  completion_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  reasoning_tokens?: number;
  reasoning_tokens_included?: boolean;
}

function count(value: number | undefined): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function usageCostDay(timestamp: string): string | undefined {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return undefined;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function hasTokenCount(tokens: UsageCostTokens): boolean {
  return [tokens.prompt_tokens, tokens.input_tokens, tokens.completion_tokens, tokens.output_tokens,
    tokens.cached_tokens, tokens.cache_read_input_tokens, tokens.cache_creation_input_tokens, tokens.reasoning_tokens]
    .some((value) => Number.isFinite(value) && value >= 0);
}

function calculateCharge(rate: UsageRate | null, tokens: UsageCostTokens): UsageCharge | null {
  if (!rate || !hasTokenCount(tokens)) return null;

  const input = count(tokens.prompt_tokens ?? tokens.input_tokens);
  const cacheRead = Math.min(input, count(tokens.cached_tokens ?? tokens.cache_read_input_tokens));
  const cacheWrite = Math.min(input - cacheRead, count(tokens.cache_creation_input_tokens));
  const completion = count(tokens.completion_tokens ?? tokens.output_tokens);
  const reasoningExcluded = tokens.reasoning_tokens_included === false;
  const thoughtCount = count(tokens.reasoning_tokens);
  const reasoning = reasoningExcluded ? thoughtCount : Math.min(completion, thoughtCount);
  const output = reasoningExcluded ? completion : completion - reasoning;
  const tier = rate.tiers?.findLast(({ aboveInputTokens }) => input > aboveInputTokens);
  const rates = tier?.rates ?? rate.rates;
  const amount = (
    (input - cacheRead - cacheWrite) * rates.input +
    cacheRead * (rates.cached ?? rates.input) +
    cacheWrite * (rates.cache_creation ?? rates.input) +
    output * rates.output +
    reasoning * (rates.reasoning ?? rates.output)
  ) / 1_000_000;

  if (!Number.isFinite(amount) || amount < 0) return null;
  return tier ? { amount, rate, aboveInputTokens: tier.aboveInputTokens } : { amount, rate };
}

export function makeUsageCostSnapshot(
  catalog: UsagePricingCatalog,
  input: Parameters<typeof resolveUsageRates>[1] & { tokens: UsageCostTokens },
): UsageCostSnapshot {
  const { reference, channel } = resolveUsageRates(catalog, input);
  return {
    day: usageCostDay(input.timestamp),
    reference: calculateCharge(reference, input.tokens),
    channel: calculateCharge(channel, input.tokens),
  };
}

export function recalculateUsageCostSnapshot(
  snapshot: UsageCostSnapshot,
  tokens: UsageCostTokens,
): UsageCostSnapshot {
  return {
    ...snapshot,
    reference: calculateCharge(snapshot.reference?.rate ?? null, tokens),
    channel: calculateCharge(snapshot.channel?.rate ?? null, tokens),
  };
}
