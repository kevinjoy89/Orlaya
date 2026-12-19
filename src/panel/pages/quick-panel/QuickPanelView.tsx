import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { BrandMark } from "@/shared/components/BrandMark";
import {
  QUICK_PANEL_TABS,
  quickPanelText,
  tabMainTarget,
  type QuickPanelLocale,
  type QuickPanelStringKey,
  type QuickPanelTarget,
  type QuickPanelTab,
} from "./strings";
import type { QuickPanelStatus } from "./session";
import {
  formatQuickPanelUpdatedAt,
  quickPanelAgeSeconds,
  quickPanelFreshness,
} from "./freshness";
import { quickPanelTabKeyDown } from "./tabs";

export type { QuickPanelLocale, QuickPanelTab, QuickPanelTarget, QuickPanelStatus };

export interface QuickPanelViewProps {
  locale: QuickPanelLocale;
  status: QuickPanelStatus;
  activeTab: QuickPanelTab;
  /** Actual loopback port of the gateway this window is bound to */
  port?: number;
  onTabChange?: (tab: QuickPanelTab) => void;
  onRefresh?: () => void;
  onOpenMain?: (target: QuickPanelTarget) => void;
  /** Scroll container ref owned by the page wrapper */
  mainRef?: RefObject<HTMLElement | null>;
  /** Real page content; when omitted the shared empty state is shown */
  children?: ReactNode;
  /** Ref to the root section for content-height measurement */
  panelRef?: RefObject<HTMLElement | null>;
  /** Timestamp of the last successful data update shown in the footer */
  updatedAt?: number | null;
  /** Injectable clock for deterministic freshness wording in tests */
  now?: number;
  /** True while a data request is in flight */
  refreshing?: boolean;
  /** True when the latest refresh failed but old data is still shown */
  refreshError?: boolean;
}

const TAB_ICONS: Record<QuickPanelTab, string> = {
  overview: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  quota: "M3 6h18v13H3zM3 10h18M6 15h4",
  usage: "M4 20V10m8 10V4m8 16v-7",
  routing: "M5 5h9a4 4 0 1 1 0 8H9a3 3 0 0 0 0 6h10m-3-3 3 3-3 3",
};

const ACTION_ICONS = {
  refresh: "M20 10a8 8 0 1 0 0 5M20 4v6h-6",
  settings:
    "M4 7h4m4 0h8M4 17h8m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  open: "M14 4h6v6M20 4 10 14M10 5H5v14h14v-5",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  offline: "M4 4l16 16M12 19h.01M6 10a9 9 0 0 1 3-2M18 10a9 9 0 0 0-8-2M9 14a5 5 0 0 1 2-1",
};

function Icon({ path, size = 17 }: { path: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

const STATUS_KEY: Record<QuickPanelStatus, QuickPanelStringKey> = {
  loading: "statusLoading",
  ready: "statusRunning",
  offline: "statusOffline",
  locked: "statusLocked",
};

/**
 * Presentational quick panel shell: fixed header and footer, four page tabs, a
 * scrollable middle region and the connected / offline / locked fallbacks.
 *
 * @param props Locale, session status, active tab and action callbacks
 * @return The rendered quick panel markup
 */
export function QuickPanelView({
  locale,
  status,
  activeTab,
  port,
  onTabChange,
  onRefresh,
  onOpenMain,
  mainRef,
  children,
  panelRef,
  updatedAt = null,
  now = Date.now(),
  refreshing = false,
  refreshError = false,
}: QuickPanelViewProps) {
  const t = (key: QuickPanelStringKey, vars?: Record<string, string | number>) =>
    quickPanelText(locale, key, vars);
  const openMain = (target: QuickPanelTarget) => onOpenMain?.(target);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // The footer keeps the last successful timestamp even when the refresh failed
  const stamp = (() => {
    const age = quickPanelAgeSeconds(updatedAt, now);
    if (age === null) return t("updatedNever");
    switch (quickPanelFreshness(updatedAt, now)) {
      case "justNow":
        return t("updatedJustNow");
      case "secondsAgo":
        return t("updatedSecondsAgo", { seconds: age });
      case "minutesAgo":
        return t("updatedMinutesAgo", { minutes: Math.floor(age / 60) });
      case "hoursAgo":
        return t("updatedHoursAgo", { hours: Math.floor(age / 3600) });
      default:
        return t("updatedNever");
    }
  })();
  const sessionStatus = t(STATUS_KEY[status]);
  const refreshStatus = refreshing ? t("updating") : t("statusRunning");
  const refreshErrorStatus = refreshError ? t("refreshFailedShort") : "";

  return (
    <section
      className="quick-panel"
      data-status={status}
      data-active-tab={activeTab}
      aria-label={t("pageLabel")}
      ref={panelRef as RefObject<HTMLElement>}
    >
      <div className="qp-sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="qp-live-status">
        {t("liveRefreshStatus", { status: refreshStatus })}
      </div>
      <div className="qp-sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="qp-live-error">
        {refreshErrorStatus ? t("liveErrorStatus", { status: refreshErrorStatus }) : ""}
      </div>
      <div className="qp-sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="qp-live-session">
        {t("liveSessionStatus", { status: sessionStatus })}
      </div>
      <div className="qp-sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="qp-live-updated">
        {t("liveUpdatedStatus", { status: stamp })}
      </div>
      <header className="qp-header">
        <div className="qp-brand">
          <BrandMark size={22} title="" />
          <span>Orlaya</span>
        </div>
        <span className={`qp-status qp-status-${status}`} data-testid="qp-status">
          {t(STATUS_KEY[status])}
        </span>
        <span className="qp-spacer" />
        <button
          type="button"
          className="qp-icon-button"
          aria-label={t("refresh")}
          title={t("refresh")}
          onClick={() => onRefresh?.()}
        >
          <Icon path={ACTION_ICONS.refresh} />
        </button>
        <button
          type="button"
          className="qp-icon-button"
          aria-label={t("openMain")}
          title={t("openMain")}
          onClick={() => openMain("dashboard")}
        >
          <Icon path={ACTION_ICONS.open} />
        </button>
        <button
          type="button"
          className="qp-icon-button"
          aria-label={t("openSettings")}
          title={t("openSettings")}
          onClick={() => openMain("settings")}
        >
          <Icon path={ACTION_ICONS.settings} />
        </button>
      </header>

      <nav className="qp-nav" role="tablist" aria-label={t("tabListLabel")}>
        {QUICK_PANEL_TABS.map((tab) => {
          const selected = tab === activeTab;
          return (
            <button
              key={tab}
              ref={(node) => {
                tabRefs.current[QUICK_PANEL_TABS.indexOf(tab)] = node;
              }}
              type="button"
              role="tab"
              id={`qp-tab-${tab}`}
              aria-selected={selected}
              aria-controls={selected ? `qp-panel-${tab}` : undefined}
              tabIndex={selected ? 0 : -1}
              className={selected ? "qp-tab qp-tab-selected" : "qp-tab"}
              onClick={() => onTabChange?.(tab)}
              onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
                const result = quickPanelTabKeyDown(tab, event.key);
                if (!result.handled || !result.tab) return;
                event.preventDefault();
                onTabChange?.(result.tab);
                tabRefs.current[QUICK_PANEL_TABS.indexOf(result.tab)]?.focus();
              }}
            >
              <Icon path={TAB_ICONS[tab]} size={15} />
              {t(`tab_${tab}` as QuickPanelStringKey)}
            </button>
          );
        })}
      </nav>

      <main
        className="qp-main"
        id={`qp-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`qp-tab-${activeTab}`}
        ref={mainRef as RefObject<HTMLElement>}
      >
        {status === "locked" ? (
          <div className="qp-notice" data-testid="qp-locked">
            <span className="qp-notice-icon">
              <Icon path={ACTION_ICONS.lock} size={22} />
            </span>
            <h3>{t("lockedTitle")}</h3>
            <p>{t("lockedBody")}</p>
            <button type="button" className="qp-primary" onClick={() => openMain("login")}>
              {t("lockedAction")}
            </button>
          </div>
        ) : status === "offline" ? (
          <div className="qp-notice" data-testid="qp-offline">
            <span className="qp-notice-icon">
              <Icon path={ACTION_ICONS.offline} size={22} />
            </span>
            <h3>{t("offlineTitle")}</h3>
            <p>{t("offlineBody")}</p>
            <button type="button" className="qp-primary" onClick={() => openMain("dashboard")}>
              {t("offlineAction")}
            </button>
          </div>
        ) : status === "loading" ? (
          <div className="qp-notice qp-notice-loading" data-testid="qp-loading">
            <span className="qp-spinner" aria-hidden="true" />
            <p>{t("statusLoading")}</p>
          </div>
        ) : (
          <div className="qp-page" data-tab={activeTab}>
            {children ?? (
              <div className="qp-empty" data-testid="qp-empty">
                <h3>{t("emptyTitle")}</h3>
                <p>{t("emptyBody")}</p>
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="qp-footer" data-refreshing={refreshing ? "true" : "false"}>
        <span
          className="qp-stamp"
          data-testid="qp-updated"
          data-port={port ? String(port) : undefined}
          aria-hidden="true"
          // The exact time and the gateway port stay available on hover so the
          // footer keeps the freshness wording readable at the panel width
          title={[
            formatQuickPanelUpdatedAt(updatedAt, locale),
            port ? t("listeningOn", { port }) : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          {refreshing ? t("updating") : stamp}
        </span>
        {refreshError ? (
          <span
            className="qp-stamp-failure"
            data-testid="qp-refresh-failed"
            role="status"
            aria-hidden="true"
            title={t("showingLastSuccessful")}
          >
            {t("refreshFailedShort")}
          </span>
        ) : null}
        <span className="qp-spacer" />
        <button
          type="button"
          className="qp-link"
          data-open-target={tabMainTarget(activeTab)}
          onClick={() => openMain(tabMainTarget(activeTab))}
        >
          {t("openMain")} ↗
        </button>
      </footer>
    </section>
  );
}

export default QuickPanelView;
