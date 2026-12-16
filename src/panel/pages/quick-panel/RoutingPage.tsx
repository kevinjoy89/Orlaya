import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { RoutingRecentRequest } from "@/shared/quickPanel/routing";
import type { QuickPanelLocale } from "./strings";
import { RoutingView } from "./RoutingView";
import { useQuickPanelRouting } from "./useQuickPanelRouting";
import { copyRoutingAddress } from "./routingFormat";
import { QUICK_PANEL_REFRESH_EVENT } from "./quota/events";
import { publishRoutingAlerts } from "./alerts/routingPublish";
import type { RoutingFeedEnvironment } from "./routingFeed";
import { RoutingTraceDetail } from "./RoutingTraceDetail";
import "./routing.css";

const COPIED_FEEDBACK_MS = 1800;

export interface RoutingPageProps {
  locale: QuickPanelLocale;
  onOpenDetails?: () => void;
  onUnauthorized?: () => void;
  feedEnv?: RoutingFeedEnvironment;
  /** Overrides the default attempt-trace renderer, mainly for tests. */
  renderRequestDetail?: (request: RoutingRecentRequest) => ReactNode;
}

/**
 * Stateful routing page container: owns the sanitized live feed, the copy
 * action and the hand-off to the main window request details.
 */
export function RoutingPage({
  locale,
  onOpenDetails,
  onUnauthorized,
  feedEnv,
  renderRequestDetail,
}: RoutingPageProps) {
  const { state, refresh } = useQuickPanelRouting(feedEnv);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A request without a recorded trace renders nothing here, so the row stays
  // a plain summary instead of opening an empty attempt list.
  const renderDetail = renderRequestDetail
    ?? ((request: RoutingRecentRequest) => (
      <RoutingTraceDetail locale={locale} trace={request.trace ?? null} />
    ));

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (state.status === "locked") onUnauthorized?.();
  }, [state.status, onUnauthorized]);

  // Publish the failure counters the panel hints read. The routing feed is the
  // only place that knows them, and it only exists while this tab is open, so
  // the panel root cannot fetch them itself - and must not, or enabling
  // notifications would add a routing collection of its own
  useEffect(() => {
    if (!state.snapshot) return;
    publishRoutingAlerts(state.snapshot);
  }, [state.snapshot]);

  // One manual refresh gesture reloads every data tab, so the routing tab also
  // re-reads its summary instead of waiting for the next stream message
  useEffect(() => {
    const onRefresh = () => {
      void refresh();
    };
    window.addEventListener(QUICK_PANEL_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(QUICK_PANEL_REFRESH_EVENT, onRefresh);
  }, [refresh]);

  const handleCopy = useCallback(() => {
    const url = state.snapshot?.gateway.apiBaseUrl;
    if (!url) return;
    void copyRoutingAddress(url).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    });
  }, [state.snapshot?.gateway.apiBaseUrl]);

  return (
    <RoutingView
      locale={locale}
      connection={state.status}
      snapshot={state.snapshot}
      copied={copied}
      now={Date.now()}
      onCopy={handleCopy}
      onRetry={() => void refresh()}
      onOpenDetails={onOpenDetails}
      renderRequestDetail={renderDetail}
    />
  );
}

export default RoutingPage;
