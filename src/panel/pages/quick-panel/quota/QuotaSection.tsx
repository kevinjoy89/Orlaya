import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { QuickPanelLocale, QuickPanelTarget } from "../strings";
import type { QuickPanelStatus } from "../session";
import { QuotaView } from "./QuotaView";
import { QUICK_PANEL_REFRESH_EVENT } from "./events";
import { createQuotaRuntime, type QuotaRuntime } from "./runtime";

export interface QuotaSectionProps {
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
  locale,
  active,
  visible,
  sessionStatus,
  onOpenMain,
}: QuotaSectionProps) {
  const [runtime] = useState<QuotaRuntime>(() => createQuotaRuntime());
  const state = useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
  const [starError, setStarError] = useState(false);
  const enabled = active && visible && sessionStatus === "ready";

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
      onToggleStar={onToggleStar}
      starError={starError}
      masked={state.maskAccountInfo}
      loading={!state.loaded}
      failed={state.failed}
      throttled={state.throttled}
      updatedAt={state.updatedAt}
      onReauthorize={onReauthorize}
    />
  );
}

export default QuotaSection;
