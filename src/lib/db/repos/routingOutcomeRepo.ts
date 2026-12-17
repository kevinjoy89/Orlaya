// Finalized request outcome statistics for the quick panel routing page.
//
// Each routed request contributes exactly one success or error row after the
// gateway has chosen its final response, so a request that recovered through
// a fallback is counted once as a success. Only the coarse outcome and a
// timestamp are stored: no account, model, key, body or raw error.
import { getAdapter } from "../driver.js";
import { getPeriodMode, normalizeUsagePeriod, resolvePeriod } from "../../usagePeriod";
import type { RoutingPeriodKey, RoutingPeriodMode, RoutingPeriodStats } from "@/shared/quickPanel/routing";
import { statsEmitter } from "./usageRepo.js";

export type RoutingOutcome = "success" | "error";

/**
 * Normalize an injectable time value to the ISO timestamp stored in SQLite.
 *
 * @param at Timestamp as a Date, epoch milliseconds or parseable string
 * @return The ISO-8601 timestamp to persist
 */
function toIsoTimestamp(at: Date | number | string): string {
  const date = at instanceof Date ? at : new Date(at);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

/**
 * Record one finalized routed request and notify realtime subscribers.
 *
 * @param outcome Final outcome of the gateway request
 * @param at Timestamp of the finalized response, injectable for tests
 * @return Resolves once the outcome row is persisted
 */
export async function recordRoutingOutcome(
  outcome: RoutingOutcome,
  at: Date | number | string = new Date(),
): Promise<void> {
  const db = await getAdapter();
  db.run(`INSERT INTO routingOutcomes(timestamp, ok) VALUES(?, ?)`, [
    toIsoTimestamp(at),
    outcome === "success" ? 1 : 0,
  ]);
  statsEmitter.emit("routing");
}

/**
 * Aggregate finalized request outcomes for one statistics period.
 *
 * @param period Usage period key; invalid values fall back to "all"
 * @param now Window anchor timestamp, injectable for tests
 * @return Success and failure counts plus the derived final success rate
 */
export async function getRoutingOutcomeSummary(
  period: string = "day",
  now: number = Date.now(),
): Promise<RoutingPeriodStats> {
  const key = normalizeUsagePeriod(period) as RoutingPeriodKey;
  const rawMode = await getPeriodMode();
  const mode: RoutingPeriodMode = rawMode === "rolling" ? "rolling" : "calendar";
  const range = resolvePeriod(key, mode, now);
  const db = await getAdapter();

  // Resolve equal timestamps by insertion order and count only errors newer
  // than the last finalized success, independent of the recent request limit
  const filter = range ? "WHERE timestamp >= ? AND timestamp <= ?" : "";
  const bounds = range ? [new Date(range.startMs).toISOString(), new Date(range.endMs).toISOString()] : [];
  const row = db.get(`
    WITH lastSuccess AS (
      SELECT timestamp AS endedAt, id AS endedId FROM routingOutcomes
      ${filter} ${range ? "AND" : "WHERE"} ok = 1
      ORDER BY timestamp DESC, id DESC LIMIT 1
    )
    SELECT COUNT(*) AS total, SUM(ok) AS success,
      SUM(CASE WHEN ok = 0 AND (endedId IS NULL OR (timestamp, id) > (endedAt, endedId))
        THEN 1 ELSE 0 END) AS streak
    FROM routingOutcomes LEFT JOIN lastSuccess ON 1 = 1
    ${filter}
  `, [...bounds, ...bounds]);

  const successCount = Number(row?.success || 0);
  const totalCount = Number(row?.total || 0);
  const failureCount = Math.max(0, totalCount - successCount);

  return {
    period: key,
    mode,
    startMs: range ? range.startMs : null,
    endMs: range ? range.endMs : null,
    successCount,
    failureCount,
    consecutiveFailures: Number(row?.streak || 0),
    totalCount,
    successRate: totalCount > 0 ? successCount / totalCount : null,
  };
}
