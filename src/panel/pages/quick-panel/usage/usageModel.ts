// Panel-side usage page model.
//
// Availability, selection fallback and payload parsing live here so the page,
// the store and the tests share one definition of what each source can show.
import {
  USAGE_DIMENSIONS,
  USAGE_METRICS,
  usageDimensionsFor,
  usageMetricsFor,
  type UsageDimension,
  type UsageMetric,
  type UsageSource,
} from "@/shared/quickPanel/usage";

export { USAGE_DIMENSIONS, USAGE_METRICS, usageDimensionsFor, usageMetricsFor };
export { parseUsageSnapshot } from "@/shared/quickPanel/usage";
export type {
  QuickPanelUsageSnapshot,
  UsageAmount,
  UsageBucket,
  UsageCurrency,
  UsageDimension,
  UsageMetric,
  UsageRankingRow,
  UsageRankings,
  UsageSource,
  UsageTotals,
} from "@/shared/quickPanel/usage";

/** A metric plus ranking dimension pair remembered across panel reopens. */
export interface UsageSelection {
  metric: UsageMetric;
  dimension: UsageDimension;
}

function isMetric(value: unknown): value is UsageMetric {
  return typeof value === "string" && (USAGE_METRICS as string[]).includes(value);
}

function isDimension(value: unknown): value is UsageDimension {
  return typeof value === "string" && (USAGE_DIMENSIONS as string[]).includes(value);
}

/**
 * Resolve a remembered selection against what the selected source can show.
 *
 * An unavailable dimension falls back to the model ranking, which every source
 * supports, and an unknown metric falls back to tokens. This is the single
 * place that decides the fallback, so switching the data source can never leave
 * the page on a dimension the new source does not have.
 *
 * @param source Selected usage domain
 * @param selection Remembered or requested metric and dimension
 * @return A selection that is valid for the source
 */
export function resolveUsageSelection(
  source: UsageSource,
  selection: { metric?: unknown; dimension?: unknown },
): UsageSelection {
  const metrics = usageMetricsFor(source);
  const dimensions = usageDimensionsFor(source);
  const metric = isMetric(selection.metric) && metrics.includes(selection.metric) ? selection.metric : "tokens";
  const dimension =
    isDimension(selection.dimension) && dimensions.includes(selection.dimension) ? selection.dimension : "model";
  return { metric, dimension };
}
