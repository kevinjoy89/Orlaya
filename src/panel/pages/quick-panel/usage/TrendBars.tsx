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
  /** Key of the bucket that holds the current instant; only that bar gets the current state */
  currentKey?: string | null;
  /** Render the styled hover tip and accessible bar label instead of a native title */
  showTooltip?: boolean;
}

/**
 * Render one bar per trend bucket.
 *
 * A null or zero bucket stays at zero height instead of drawing a baseline
 * bar, and an unpriced bucket keeps an unknown tip. The usage grid keeps its
 * native title; the compact overview grid uses a styled tip and an aria-label.
 *
 * @param props Bars in chronological order, label and tooltip modes and the current bucket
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
