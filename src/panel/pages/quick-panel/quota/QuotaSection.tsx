import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { QuickPanelLocale, QuickPanelTarget } from "../strings";
import type { QuickPanelStatus } from "../session";
import { QuotaView } from "./QuotaView";
import { QUICK_PANEL_REFRESH_EVENT } from "./events";
import type { QuotaRuntime } from "./runtime";
import { resolveTabPolling } from "../refresh/tabPolling";

/**
 * Decide whether the quota runtime may poll.
 *
 * Dedicated polling is allowed only while the quota tab is active, the reused
 * window is visible and the session is ready; collapsing the panel or leaving
 * the tab stops every quota request.
 *
 * @param props Tab activity, window visibility and session status
 * @return True when the runtime should run
 */
export function resolveQuotaEnabled(props: {
  active: boolean;
  visible: boolean;
  sessionStatus: QuickPanelStatus;
}): boolean {
  return resolveTabPolling(props);
}

export interface QuotaSectionProps {
  runtime: QuotaRuntime;
  locale: QuickPanelLocale;
  /** True while the quota tab is the active quick panel page */
  active: boolean;
  /** False while the quick panel window is collapsed/hidden */
  visible: boolean;
  sessionStatus: QuickPanelStatus;
  onOpenMain: (target: QuickPanelTarget) => void;
}

/**
 * Stateful quota tab. Starts the quota runtime only while the tab is active,
 * the window is visible and the session is ready; stops on collapse or lock.
 *
 * @param props Locale, page visibility, session status and main-window handoff
 * @return The rendered quota tab
 */
export function QuotaSection({
  runtime,
  locale,
  active,
  visible,
  sessionStatus,
  onOpenMain,
}: QuotaSectionProps) {
  const state = useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
  const [starError, setStarError] = useState(false);
  const enabled = resolveQuotaEnabled({ active, visible, sessionStatus });

  useEffect(() => {
    if (!enabled) {
      runtime.stop();
      return;
    }
    runtime.start();
    return () => runtime.stop();
  }, [enabled, runtime]);

  useEffect(() => {
    if (sessionStatus === "locked") runtime.clear();
  }, [sessionStatus, runtime]);

  useEffect(() => {
    if (!enabled) return;
    const onRefresh = () => {
      void runtime.refresh(true);
    };
    window.addEventListener(QUICK_PANEL_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(QUICK_PANEL_REFRESH_EVENT, onRefresh);
  }, [enabled, runtime]);

  const onReauthorize = useCallback(() => {
    onOpenMain("quota");
  }, [onOpenMain]);

  const onToggleStar = useCallback((id: string) => {
    void runtime.toggleStar(id).then((result) => {
      setStarError(!result.ok);
    });
  }, [runtime]);

  return (
    <QuotaView
      locale={locale}
      accounts={state.accounts}
      stars={state.stars}
      watchlistKnown={state.watchlistKnown}
      onToggleStar={state.watchlistKnown ? onToggleStar : undefined}
      starError={starError}
      masked={!enabled || state.maskAccountInfo}
      loading={!state.loaded}
      failed={state.failed}
      throttled={state.throttled}
      updatedAt={state.updatedAt}
      onReauthorize={onReauthorize}
    />
  );
}

export default QuotaSection;
