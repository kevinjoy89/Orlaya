// Ranking ordering and share math for the quick panel usage page.
//
// Cost rows without a known reference price never rank as free: they sort last
// and report a null share, matching the "unknown is not zero" rule of the
// reference cost basis.
import type { UsageMetric, UsageRankingRow } from "./usageModel";

/**
 * Read the comparable value of a row for one metric.
 *
 * @param row Ranking row
 * @param metric Selected metric
 * @return The numeric value, or null when the row has no comparable value
 */
export function rankingValue(row: UsageRankingRow, metric: UsageMetric): number | null {
  if (metric === "cost") return row.cost ? row.cost.amount : null;
  if (metric === "requests") return row.requests;
  return row.tokens;
}

/**
 * Sort ranking rows for one metric, highest first, ties broken by key.
 *
 * Rows without a comparable value (an unpriced cost) go last so a missing price
 * never looks like the smallest one.
 *
 * @param rows Ranking rows in server order
 * @param metric Selected metric
 * @return A new sorted array
 */
export function sortRankingRows(rows: UsageRankingRow[], metric: UsageMetric): UsageRankingRow[] {
  return [...rows].sort((left, right) => {
    const a = rankingValue(left, metric);
    const b = rankingValue(right, metric);
    if (a === null && b === null) return left.key.localeCompare(right.key);
    if (a === null) return 1;
    if (b === null) return -1;
    if (b !== a) return b - a;
    return left.key.localeCompare(right.key);
  });
}

/**
 * Share of the known total held by each row, in the given row order.
 *
 * @param rows Ranking rows in display order
 * @param metric Selected metric
 * @return One share (0..1) per row, or null when the row or the total is unknown
 */
export function rankingShare(rows: UsageRankingRow[], metric: UsageMetric): Array<number | null> {
  const values = rows.map((row) => rankingValue(row, metric));
  const total = values.reduce<number>((sum, value) => (value === null ? sum : sum + value), 0);
  return values.map((value) => (value === null || total <= 0 ? null : value / total));
}
