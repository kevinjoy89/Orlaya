import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  createQuickPanelRoutingFeed,
  type RoutingFeedEnvironment,
  type RoutingFeedState,
} from "./routingFeed";

/**
 * Attach the routing feed controller to the React lifecycle. The controller
 * owns visibility/subscription handling; the hook only forwards state changes.
 *
 * @param env Optional injectable environment for tests
 * @return The current feed state and a manual refresh function
 */
export function useQuickPanelRouting(env?: RoutingFeedEnvironment): {
  state: RoutingFeedState;
  refresh: () => Promise<void>;
} {
  const feed = useMemo(() => createQuickPanelRoutingFeed(env), [env]);
  const state = useSyncExternalStore(feed.subscribe, feed.getState, feed.getState);
  useEffect(() => {
    feed.attach();
    return () => feed.detach();
  }, [feed]);
  return { state, refresh: () => feed.refresh() };
}
