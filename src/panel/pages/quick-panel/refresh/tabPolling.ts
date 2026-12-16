// One polling gate shared by every quick panel data tab.
//
// The usage, quota and routing tabs all follow the same rule: poll only while
// the tab is active, the reused window is visible and the gateway session is
// ready. Keeping the predicate here means the three tabs cannot drift apart,
// and collapsing the panel stops every dedicated request in one place.

export interface TabPollingConditions {
  /** True while the tab is the active quick panel page */
  active: boolean;
  /** False while the quick panel window is collapsed or hidden */
  visible: boolean;
  /** Session status reported by the auth probe */
  sessionStatus: "loading" | "ready" | "offline" | "locked";
}

/**
 * @param conditions Tab activity, window visibility and session status
 * @return True when the tab may poll the gateway
 */
export function resolveTabPolling(conditions: TabPollingConditions): boolean {
  return (
    conditions.active && conditions.visible && conditions.sessionStatus === "ready"
  );
}
