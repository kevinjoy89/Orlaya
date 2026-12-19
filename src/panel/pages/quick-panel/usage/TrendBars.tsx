// Shared trend bar strip for the usage page and the overview first screen.
//
// Both trends differ only in their grid container and in whether a bar carries
// its bucket label, so the bar geometry and markup live here once.
import { formatExact } from "../format";
import type { UsageTrendBar } from "./usageTrend";

export interface TrendBarsProps {
  bars: UsageTrendBar[];
  /** Render the bucket label inside each bar; only the taller usage grid has room */
  showLabels?: boolean;
  /** Bucket key that contains the current instant */
  currentKey?: string | null;
  /** Use an accessible label and CSS hover tip for compact overview bars */
  showTooltip?: boolean;
}

/**
 * Render one bar per trend bucket.
 *
 * A null or zero bucket stays at zero height instead of drawing a baseline
 * bar, and an unpriced bucket keeps an unknown title.
 *
 * @param props Bars in chronological order and whether to show in-bar labels
 * @return The bar strip markup
 */
export function TrendBars({
  bars,
  showLabels = false,
  currentKey = null,
  showTooltip = false,
}: TrendBarsProps) {
  return (
    <>
      {bars.map((bar) => {
        const empty = bar.value === null || bar.value === 0;
        const current = !empty && bar.key === currentKey;
        const tip = `${bar.label} · ${bar.value === null ? "—" : formatExact(bar.value)}`;
        const classes = ["qp-bar"];
        if (empty) classes.push("qp-bar-empty");
        if (current) classes.push("qp-bar-current");
        return (
          <i
            key={bar.key}
            className={classes.join(" ")}
            data-bucket={bar.key}
            data-value={bar.value === null ? "unknown" : bar.value}
            data-empty={empty ? "true" : "false"}
            style={{ height: `${Math.max(empty ? 0 : 4, Math.round(bar.ratio * 100))}%` }}
            title={showTooltip ? undefined : tip}
            data-tip={showTooltip ? tip : undefined}
            role={showTooltip ? "img" : undefined}
            aria-label={showTooltip ? tip : undefined}
          >
            {showLabels ? <span className="qp-bar-label">{bar.label}</span> : null}
          </i>
        );
      })}
    </>
  );
}

export default TrendBars;
