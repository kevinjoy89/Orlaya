// Severity ladders for the quick panel anomaly sources.
//
// The panel already observes every anomaly it needs: the session probe reports
// offline / locked, the refresh controller reports a failed refresh, the
// routing feed reports failures and the quota watch scope reports a worst
// level. This module folds those observations into one level per kind and
// answers the single question the notification rule asks: which kinds rose?
//
// Nothing here talks to the network or the shell, so the escalation rule can be
// tested as a pure function.

import type { QuotaLevel } from "../quota/model";
import type { QuickPanelStatus } from "../session";

/** Anomaly kinds the panel tracks, in display order */
export const ALERT_KINDS = ["gateway", "auth", "refresh", "routing", "quota"] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];

export type GatewayLevel = "ok" | "offline";
export type AuthLevel = "ok" | "expired";
export type RefreshLevel = "ok" | "failed";
export type RoutingLevel = "healthy" | "degraded" | "failing";
export type QuotaAlertLevel = "normal" | "attention" | "auth" | "tight" | "depleted";

export type AlertLevel = GatewayLevel | AuthLevel | RefreshLevel | RoutingLevel | QuotaAlertLevel;

/** One level per anomaly kind */
export interface AlertLevels {
  gateway: GatewayLevel;
  auth: AuthLevel;
  refresh: RefreshLevel;
  routing: RoutingLevel;
  quota: QuotaAlertLevel;
}

/** Routing counters the routing feed already publishes */
export interface RoutingAlertInput {
  failureCount: number;
  /** Final success ratio (0..1); null when the period has no requests */
  successRate: number | null;
  totalCount: number;
}

/** Watch scope summary the quota tab already publishes */
export interface QuotaAlertInput {
  worstLevel: QuotaLevel;
  /** Number of projects inside the watch scope */
  watchedCount: number;
}

export interface AlertInputs {
  sessionStatus: QuickPanelStatus;
  /** True when the latest refresh failed while old values are still shown */
  refreshError: boolean;
  routing: RoutingAlertInput;
  quota: QuotaAlertInput;
}

/** Ratio at or above which routing counts as healthy */
export const ROUTING_HEALTHY_RATE = 0.9;

/** Ratio at or above which routing counts as degraded instead of failing */
export const ROUTING_DEGRADED_RATE = 0.5;

// Ascending severity per kind. A kind that is not listed here never escalates,
// which keeps an unknown value from inventing an alarm.
const SEVERITY: Record<AlertKind, readonly string[]> = {
  gateway: ["ok", "offline"],
  auth: ["ok", "expired"],
  refresh: ["ok", "failed"],
  routing: ["healthy", "degraded", "failing"],
  // Matches the quota reminder order: a project that needs authorization is
  // worse than one that merely needs attention but better than a tight window
  quota: ["normal", "attention", "auth", "tight", "depleted"],
};

/**
 * Rank one level inside its kind's ladder.
 *
 * @param kind Anomaly kind
 * @param level Level reported for that kind
 * @return Position in the ladder; an unrecognized level ranks lowest
 */
export function levelRank(kind: AlertKind, level: string): number {
  const index = SEVERITY[kind].indexOf(level);
  return index === -1 ? 0 : index;
}

/**
 * Fold the panel observations into one level per anomaly kind.
 *
 * A locked session is reported as an expired login rather than an offline
 * gateway: the gateway answered, so the recovery path is signing in again.
 * A loading session carries no signal and stays at the healthy level.
 *
 * @param inputs Session status, refresh outcome, routing counters and quota level
 * @return The level of every tracked kind
 */
export function computeAlertLevels(inputs: AlertInputs): AlertLevels {
  const { sessionStatus, refreshError, routing, quota } = inputs;
  return {
    gateway: sessionStatus === "offline" ? "offline" : "ok",
    auth: sessionStatus === "locked" ? "expired" : "ok",
    refresh: refreshError ? "failed" : "ok",
    routing: routingLevel(routing),
    quota: quotaLevel(quota.worstLevel),
  };
}

function routingLevel(routing: RoutingAlertInput): RoutingLevel {
  // An idle gateway and a period without finalized requests are not failures
  if (!Number.isFinite(routing.totalCount) || routing.totalCount <= 0) return "healthy";
  if (routing.failureCount <= 0) return "healthy";
  const rate = routing.successRate;
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "degraded";
  if (rate >= ROUTING_HEALTHY_RATE) return "healthy";
  if (rate >= ROUTING_DEGRADED_RATE) return "degraded";
  return "failing";
}

function quotaLevel(level: QuotaLevel): QuotaAlertLevel {
  switch (level) {
    case "depleted":
    case "tight":
    case "auth":
    case "attention":
      return level;
    default:
      // "normal" and "unknown" both mean "nothing comparable is wrong"
      return "normal";
  }
}

/**
 * Report the kinds whose level rose between two observations.
 *
 * A repeat at the same level is not an escalation, and a recovery is not one
 * either - which is what allows a new anomaly cycle after the panel recovers.
 *
 * @param previous Levels observed before
 * @param next Levels observed now
 * @return Escalated kinds in ALERT_KINDS order
 */
export function escalatedKinds(previous: AlertLevels, next: AlertLevels): AlertKind[] {
  return ALERT_KINDS.filter(
    (kind) => levelRank(kind, next[kind]) > levelRank(kind, previous[kind]),
  );
}

/**
 * The level a kind would have to reach for the panel to stop reporting it as
 * recovered; kept next to the ladder so callers do not re-derive the base.
 *
 * @param kind Anomaly kind
 * @return The lowest level of that kind
 */
export function baselineLevel(kind: AlertKind): string {
  return SEVERITY[kind][0];
}
