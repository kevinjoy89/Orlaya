// Trend bars for the quick panel usage page.
//
// The gateway already returns fixed buckets (24 local hour buckets for the day
// period, one bucket per local day otherwise) with gaps and future slots zero
// filled, so this module only maps buckets to bar geometry and labels.
import type { QuickPanelUsageSnapshot, UsageBucket, UsageMetric } from "./usageModel";

export interface UsageTrendBar {
  key: string;
  label: string;
  /** Comparable value, or null when the bucket has no known price */
  value: number | null;
  /** Bar height ratio in 0..1; 0 for a null value */
  ratio: number;
}

/**
 * Format a bucket key as a short axis label.
 *
 * @param key `YYYY-MM-DD HH:00` for hours, `YYYY-MM-DD` for days
 * @return `HH:00` for an hour bucket, `MM-DD` for a day bucket
 */
export function formatBucketLabel(key: string): string {
  const [day, hour] = key.split(" ");
  if (hour) return hour.slice(0, 5);
  const parts = day.split("-");
  return parts.length === 3 ? `${parts[1]}-${parts[2]}` : day;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Key of the bucket that contains the given instant.
 *
 * Hour grids use hourly keys in local time and every other grid uses local
 * day keys, matching the labels the gateway builds its buckets from.
 *
 * @param bucketKind Grid granularity of the snapshot
 * @param now Timestamp in milliseconds since the epoch
 * @return Bucket key for the current local hour or local day
 */
export function currentBucketKey(
  bucketKind: QuickPanelUsageSnapshot["bucketKind"],
  now: number,
): string {
  const date = new Date(now);
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return bucketKind === "hour" ? `${day} ${pad2(date.getHours())}:00` : day;
}

function bucketValue(bucket: UsageBucket, metric: UsageMetric): number | null {
  if (metric === "cost") return bucket.cost ? bucket.cost.amount : null;
  if (metric === "requests") return bucket.requests;
  return bucket.tokens;
}

/**
 * Map buckets to bars for one metric, scaling heights to the largest value.
 *
 * An unpriced bucket keeps a null value and a zero ratio so it renders as a
 * gap rather than as a zero-cost bar.
 *
 * @param buckets Buckets in chronological order
 * @param metric Selected metric
 * @return One bar per bucket
 */
export function buildTrendBars(buckets: UsageBucket[], metric: UsageMetric): UsageTrendBar[] {
  const values = buckets.map((bucket) => bucketValue(bucket, metric));
  const max = values.reduce<number>((top, value) => (value === null ? top : Math.max(top, value)), 0);
  return buckets.map((bucket, index) => {
    const value = values[index];
    return {
      key: bucket.key,
      label: formatBucketLabel(bucket.key),
      value,
      ratio: value === null || max <= 0 ? 0 : value / max,
    };
  });
}

/**
 * Whether a usage snapshot carries a trend worth drawing.
 *
 * The server zero-fills every bucket of the selected period, so the bucket
 * count cannot tell an empty period from a populated one. The token total is
 * the signal, and a missing snapshot is the loading state.
 *
 * @param snapshot Snapshot of the current source and period, or null
 * @return True when the snapshot holds at least one token across its buckets
 */
export function hasTrendData(
  snapshot: QuickPanelUsageSnapshot | null | undefined,
): snapshot is QuickPanelUsageSnapshot {
  return Boolean(snapshot && snapshot.buckets.length > 0 && snapshot.totals.tokens > 0);
}
