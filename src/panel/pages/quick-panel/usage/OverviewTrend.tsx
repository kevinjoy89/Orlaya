// Compact token trend for the overview first screen.
//
// The overview reuses the usage snapshot the top-models store already requests
// for the same source and period, so this component only maps the existing
// buckets to bars and scales the grid down for the headline layout.
import type { QuickPanelLocale } from "../strings";
import { TrendBars } from "./TrendBars";
import { buildTrendBars, currentBucketKey, hasTrendData } from "./usageTrend";
import type { QuickPanelUsageSnapshot } from "./usageModel";
import { usageText } from "./usageStrings";

/** Above this bucket count the compact strip drops its bar gaps to stay in the panel */
const DENSE_BUCKETS = 120;

export interface OverviewTrendProps {
  locale: QuickPanelLocale;
  /** Snapshot of the current source and period, or null while it loads */
  snapshot: QuickPanelUsageSnapshot | null;
  /** Timestamp used to pick the current bucket; defaults to the render time */
  now?: number;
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

/**
 * Overview trend: one token bar per bucket of the selected source and period
 *
 * Renders nothing while the snapshot is missing, has no bucket or carries no
 * token total, so the overview slot never reserves space before there is a
 * trend to draw. The server zero-fills every bucket, so the total rather than
 * the bucket count decides whether the selected period has data.
 *
 * @param props Active locale and the current usage snapshot
 * @return The compact trend block, or null without trend data
 */
export function OverviewTrend({ locale, snapshot, now = Date.now() }: OverviewTrendProps) {
  if (!hasTrendData(snapshot)) return null;
  const bars = buildTrendBars(snapshot.buckets, "tokens");
  const axis = axisIndexes(bars.length).map((index) => bars[index]);
  const hourGrid = snapshot.bucketKind === "hour";
  const currentKey = currentBucketKey(snapshot.bucketKind, now);
  const classes = ["qp-trend", "qp-trend-compact"];
  if (hourGrid) classes.push("qp-trend-hour");
  if (bars.length > DENSE_BUCKETS) classes.push("qp-trend-dense");

  return (
    <div
      className="qp-overview-trend"
      data-testid="qp-overview-trend"
      data-buckets={bars.length}
      aria-label={usageText(locale, "trendTitle")}
      role="group"
    >
      <div className={classes.join(" ")}>
        <TrendBars bars={bars} currentKey={currentKey} showTooltip />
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
