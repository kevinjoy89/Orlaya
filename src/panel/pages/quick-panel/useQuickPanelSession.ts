import { useCallback, useEffect, useRef, useState } from "react";
import { QUICK_PANEL_HIDDEN_EVENT } from "./quota/events";
import { CACHE_IDENTITY_LOCKED } from "./refresh/cache";
import {
  QUICK_PANEL_REFRESH_MS,
  nextRefreshDelay,
  probeQuickPanel,
  reduceQuickPanelState,
  reportQuickPanelState,
  type QuickPanelSessionState,
} from "./session";

interface SessionOptions {
  probe?: typeof probeQuickPanel;
  report?: typeof reportQuickPanelState;
  intervalMs?: number;
  shownEvent?: string;
}

/**
 * Probe the gateway while the quick panel is visible and pause the timer when
 * the window is hidden. A superseded probe is aborted so an older answer can
 * never overwrite a newer one.
 *
 * @param options Injectable probe/report functions and refresh interval
 * @return The current session state and a manual refresh function
 */
export function useQuickPanelSession(options: SessionOptions = {}): {
  state: QuickPanelSessionState;
  /** Cache identity of the account the last successful probe observed */
  identity: string;
  refresh: () => Promise<void>;
  visible: boolean;
  expire: () => void;
} {
  const { probe = probeQuickPanel, report = reportQuickPanelState, intervalMs = QUICK_PANEL_REFRESH_MS } = options;
  const shownEvent = options.shownEvent ?? "orlaya:quick-panel-shown";
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  const [state, setState] = useState<QuickPanelSessionState>({ status: "loading", data: null });
  // Identity of the account the latest successful probe observed; the panel
  // cache key includes it so one account never reuses another account's data
  const [identity, setIdentity] = useState<string>(CACHE_IDENTITY_LOCKED);
  const inFlight = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const result = await probe(globalThis.fetch.bind(globalThis) as typeof fetch, controller.signal);
    if (controller.signal.aborted) return;
    setState((previous) => reduceQuickPanelState(previous, result));
    setIdentity(result.identity ?? CACHE_IDENTITY_LOCKED);
    report(result.status);
  }, [probe, report]);

  const expire = useCallback(() => {
    inFlight.current?.abort();
    setState({ status: "locked", data: null });
    setIdentity(CACHE_IDENTITY_LOCKED);
    report("locked");
  }, [report]);

  useEffect(() => {
    // Keep shell visibility outside the identity-keyed subtree so a new
    // session cannot miss a collapse that happened during an auth probe
    let collapsed = false;
    const onHidden = () => {
      collapsed = true;
      setVisible(false);
    };
    const onShown = () => {
      collapsed = false;
      setVisible(true);
      void refresh();
    };
    const onVisibility = () => {
      const next = !collapsed && document.visibilityState === "visible";
      setVisible(next);
      if (next) void refresh();
    };
    window.addEventListener(shownEvent, onShown);
    window.addEventListener(QUICK_PANEL_HIDDEN_EVENT, onHidden);
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState !== "hidden") void refresh();
    return () => {
      inFlight.current?.abort();
      window.removeEventListener(shownEvent, onShown);
      window.removeEventListener(QUICK_PANEL_HIDDEN_EVENT, onHidden);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh, shownEvent]);

  useEffect(() => {
    const delay = nextRefreshDelay(visible, intervalMs);
    if (delay === null) return;
    const timer = setInterval(() => void refresh(), delay);
    return () => clearInterval(timer);
  }, [visible, intervalMs, refresh]);

  return { state, identity, refresh, visible, expire };
}
