import { useCallback, useEffect, useRef, useState } from "react";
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
} {
  const { probe = probeQuickPanel, report = reportQuickPanelState, intervalMs = QUICK_PANEL_REFRESH_MS } = options;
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

  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const start = () => {
      stop();
      const visible = document.visibilityState === "visible";
      if (nextRefreshDelay(visible, intervalMs) === null) return;
      timer = setInterval(() => {
        if (document.visibilityState === "visible") void refresh();
      }, intervalMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refresh();
        start();
      } else {
        stop();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh, intervalMs]);

  return { state, identity, refresh };
}
