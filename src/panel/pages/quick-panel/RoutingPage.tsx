import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { RoutingRecentRequest } from "@/shared/quickPanel/routing";
import type { QuickPanelLocale } from "./strings";
import { RoutingView } from "./RoutingView";
import { useQuickPanelRouting } from "./useQuickPanelRouting";
import { copyRoutingAddress } from "./routingFormat";
import type { RoutingFeedEnvironment } from "./routingFeed";
import "./routing.css";

const COPIED_FEEDBACK_MS = 1800;

export interface RoutingPageProps {
  locale: QuickPanelLocale;
  onOpenDetails?: () => void;
  onUnauthorized?: () => void;
  feedEnv?: RoutingFeedEnvironment;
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

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (state.status === "locked") onUnauthorized?.();
  }, [state.status, onUnauthorized]);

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
      renderRequestDetail={renderRequestDetail}
    />
  );
}

export default RoutingPage;
