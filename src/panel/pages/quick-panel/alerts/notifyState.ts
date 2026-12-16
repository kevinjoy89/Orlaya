// Notification deduplication state for the quick panel.
//
// The panel polls while it is visible, so the same anomaly is observed many
// times. The rule that keeps the user from being told about it repeatedly is
// small and pure: notify only when a kind rises above the highest level already
// notified for in the current cycle, and forget a kind once it is back at its
// baseline. Recovery therefore re-arms the kind without notifying about it.

import {
  ALERT_KINDS,
  baselineLevel,
  levelRank,
  type AlertKind,
  type AlertLevels,
} from "./levels";

/** Highest level notified per kind in the current anomaly cycle */
export interface AlertNotifyState {
  notified: Partial<Record<AlertKind, string>>;
}

/** One notification the panel should raise */
export interface AlertNotification {
  kind: AlertKind;
  level: string;
}

/**
 * Create the empty state; nothing has been notified yet.
 *
 * @return State with no notified kinds
 */
export function createAlertNotifyState(): AlertNotifyState {
  return { notified: {} };
}

/**
 * Decide which kinds should raise a notification now.
 *
 * @param state Deduplication state carried between observations
 * @param next Levels observed now
 * @return Notifications to raise, in ALERT_KINDS order
 */
export function planAlertNotifications(
  state: AlertNotifyState,
  next: AlertLevels,
): AlertNotification[] {
  const plan: AlertNotification[] = [];
  for (const kind of ALERT_KINDS) {
    const level = next[kind];
    // "never notified" starts at the baseline, not below it: an untouched kind
    // sitting at its baseline has not escalated, so it must stay silent
    const notified = state.notified[kind] ?? baselineLevel(kind);
    if (levelRank(kind, level) > levelRank(kind, notified)) plan.push({ kind, level });
  }
  return plan;
}

/**
 * Fold one observation into the state: remember the notified levels and clear
 * the kinds that returned to their baseline.
 *
 * @param state Previous state
 * @param plan Notifications decided for this observation
 * @param next Levels observed now
 * @return A new state; the previous one is not mutated
 */
export function recordAlertNotification(
  state: AlertNotifyState,
  plan: AlertNotification[],
  next: AlertLevels,
): AlertNotifyState {
  const notified: Partial<Record<AlertKind, string>> = {};
  // A kind that is back at its baseline drops out of the memory so the next
  // anomaly of the same kind is a new cycle and notifies again
  for (const [kind, level] of Object.entries(state.notified) as [AlertKind, string][]) {
    if (levelRank(kind, next[kind]) > levelRank(kind, baselineLevel(kind))) {
      notified[kind] = level;
    }
  }
  for (const item of plan) notified[item.kind] = item.level;
  return { notified };
}

/**
 * Report whether any kind is currently above its baseline; used to keep the
 * panel-side banner list in sync with the same ladders.
 *
 * @param levels Levels to inspect
 * @return Kinds above their baseline, in ALERT_KINDS order
 */
export function activeAlertKinds(levels: AlertLevels): AlertKind[] {
  return ALERT_KINDS.filter(
    (kind) => levelRank(kind, levels[kind]) > levelRank(kind, baselineLevel(kind)),
  );
}
