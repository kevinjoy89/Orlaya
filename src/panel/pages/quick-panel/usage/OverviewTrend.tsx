// Compact token trend for the overview first screen.
//
// The overview reuses the usage snapshot the top-models store already requests
// for the same source and period, so this component only maps the existing
// buckets to bars and scales the grid down for the headline layout.
import type { QuickPanelLocale } from "../strings";
import { buildTrendBars } from "./usageTrend";
import type { QuickPanelUsageSnapshot } from "./usageModel";
import { usageText } from "./usageStrings";

export interface OverviewTrendProps {
  locale: QuickPanelLocale;
  /** Snapshot of the current source and period, or null while it loads */
  snapshot: QuickPanelUsageSnapshot | null;
}

/**
 * Pick the bucket indexes that carry an axis label.
 *
 * A 24-hour grid cannot hold every `HH:00` label, so the compact trend only
 * labels the first, middle and last bucket of the selected period.
 *
 * @param length Number of bars in the grid
 * @return Ascending bucket indexes to label
 */
function axisIndexes(length: number): number[] {
  if (length === 0) return [];
  if (length === 1) return [0];
  if (length === 2) return [0, 1];
  return [0, Math.floor(length / 2), length - 1];
}

function formatExact(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

/**
 * Overview trend: one token bar per bucket of the selected source and period
 *
 * Renders nothing while the snapshot is missing or has no bucket, so the
 * overview slot never reserves space before there is a trend to draw.
 *
 * @param props Active locale and the current usage snapshot
 * @return The compact trend block, or null without buckets
 */
export function OverviewTrend({ locale, snapshot }: OverviewTrendProps) {
  const buckets = snapshot?.buckets ?? [];
  if (buckets.length === 0) return null;
  const bars = buildTrendBars(buckets, "tokens");
  const axis = axisIndexes(bars.length).map((index) => bars[index]);
  const hourGrid = snapshot?.bucketKind === "hour";

  return (
    <div
      className="qp-overview-trend"
      data-testid="qp-overview-trend"
      data-buckets={bars.length}
      aria-label={usageText(locale, "trendTitle")}
      role="group"
    >
      <div className={hourGrid ? "qp-trend qp-trend-compact qp-trend-hour" : "qp-trend qp-trend-compact"}>
        {bars.map((bar) => {
          const empty = bar.value === null || bar.value === 0;
          return (
            <i
              key={bar.key}
              className={empty ? "qp-bar qp-bar-empty" : "qp-bar"}
              data-bucket={bar.key}
              data-value={bar.value === null ? "unknown" : bar.value}
              data-empty={empty ? "true" : "false"}
              style={{ height: `${Math.max(empty ? 0 : 4, Math.round(bar.ratio * 100))}%` }}
              title={`${bar.label} · ${bar.value === null ? "—" : formatExact(bar.value)}`}
            />
          );
        })}
      </div>
      <div className="qp-trend-axis" aria-hidden="true">
        {axis.map((bar) => (
          <span key={bar.key}>{bar.label}</span>
        ))}
      </div>
    </div>
  );
}

export default OverviewTrend;
