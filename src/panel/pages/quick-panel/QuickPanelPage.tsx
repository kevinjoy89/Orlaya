import { useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { reloadTranslations } from "@/i18n/runtime";
import { CostSection } from "./cost/CostSection";
import { UsageCostPanel } from "./cost/UsageCostPanel";
import { useUsageCost } from "./cost/useUsageCost";
import { OverviewPage } from "./OverviewPage";
import { AlertHints } from "./alerts/AlertHints";
import { createAlertNotifier } from "./alerts/alertNotifier";
import {
  ROUTING_ALERTS_EVENT,
  clearRoutingAlerts,
  readRoutingAlerts,
  type RoutingAlertsSnapshot,
} from "./alerts/routingPublish";
import { QuickPanelView } from "./QuickPanelView";
import { QuotaSection } from "./quota/QuotaSection";
import { QUICK_PANEL_HIDDEN_EVENT, QUICK_PANEL_REFRESH_EVENT } from "./quota/events";
import { clearQuickPanelQuotaCache, createQuotaRuntime } from "./quota/runtime";
import { RoutingPage } from "./RoutingPage";
import { QuotaReminders } from "./watchlist/QuotaReminders";
import { buildOverviewReminders } from "./watchlist/reminders";
import type { WatchSnapshotEntry } from "./watchlist/snapshot";
import { readWatchlist } from "./watchlist/storage";
import { resolveWatchScope, type WatchlistItem } from "./watchlist/model";
import type { QuotaLevel } from "./quota/model";
import { quickPanelBridge } from "./bridge";
import { quickPanelEscapeLayer } from "./escapeLayer";
import type { QuickPanelTab, QuickPanelTarget } from "./strings";
import { useQuickPanelLocale } from "./useQuickPanelLocale";
import { useQuickPanelSession } from "./useQuickPanelSession";
import { pageFreshness } from "./refresh/freshness";
import { useUsageOverview } from "./useUsageOverview";
import { QUICK_PANEL_REFRESH_SETTINGS_EVENT, useQuickPanelRefresh } from "./useQuickPanelRefresh";
import { resolveInitialTab, resolveReopenTab } from "./defaultPage";
import { UsagePage } from "./usage/UsagePage";
import { UsageTopModels } from "./usage/UsageTopModels";
import { createUsageStore, fetchUsageSnapshot } from "./usage/usageStore";
import { useQuickPanelContentHeight, useQuickPanelWindow } from "./useQuickPanelWindow";

/** Event dispatched by the shell whenever the reused window is shown again. */
export const QUICK_PANEL_SHOWN_EVENT = "orlaya:quick-panel-shown";

/**
 * Stateful quick panel root. It wires the session probe, the narrow shell
 * bridge, keyboard dismissal and the scroll reset on every reopen.
 *
 * @return The quick panel connected to the current gateway session
 */
export function QuickPanelPage() {
  const { state, identity, refresh } = useQuickPanelSession();
  useEffect(() => {
    clearQuickPanelQuotaCache();
    return () => clearRoutingAlerts();
  }, [identity]);
  return <SessionPanel key={identity} state={state} identity={identity} refresh={refresh} />;
}

/**
 * Own all mutable view data for exactly one authenticated identity
 * @param props Current session and probe
 * @return Panel whose stores are discarded when the identity changes
 */
function SessionPanel({ state, identity, refresh }: ReturnType<typeof useQuickPanelSession>) {
  const locale = useQuickPanelLocale();
  // The refresh preference lives in the gateway settings row; the menu bar keeps
  // its own tray interval in the desktop shell settings
  const refreshSettings = useQuickPanelRefresh({ enabled: state.status === "ready" });
  const refreshDetails = useRef<() => void>(() => {});
  const overview = useUsageOverview({
    enabled: state.status === "ready",
    sessionStatus: state.status,
    shownEvent: QUICK_PANEL_SHOWN_EVENT,
    intervalMs: refreshSettings.intervalMs,
    onInterval: () => refreshDetails.current(),
    identity,
  });
  // The cost summary follows the overview selection so the reference cost
  // headline always describes the records the token totals describe
  const cost = useUsageCost({
    enabled: state.status === "ready",
    source: overview.state.source,
    period: overview.state.period,
  });
  // The last page the user viewed in this run; remember mode restores it while
  // default mode always returns to the configured page
  const lastTabRef = useRef<QuickPanelTab | null>(null);
  const [activeTab, setActiveTab] = useState<QuickPanelTab>(() =>
    resolveInitialTab({
      defaultPage: refreshSettings.defaultPage,
      rememberPage: refreshSettings.rememberPage,
      lastTab: null,
    }),
  );
  // The overview ranks the same sanitized aggregate the usage page renders, so
  // the top three models always agree with the usage ranking
  const [topModelsStore] = useState(() => createUsageStore({ fetchSummary: fetchUsageSnapshot }));
  const topModelsState = useSyncExternalStore(
    topModelsStore.subscribe,
    topModelsStore.getState,
    topModelsStore.getState,
  );
  const [panelVisible, setPanelVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  // The overview reads the quota snapshot the quota tab publishes, so showing
  // reminders never adds a provider query of its own
  const [watchSnapshot, setWatchSnapshot] = useState<WatchSnapshotEntry[]>([]);
  const [quotaRuntime] = useState(() => createQuotaRuntime({ writeWatchSnapshot: setWatchSnapshot }));
  useEffect(() => () => quotaRuntime.dispose(), [quotaRuntime]);
  const [watchStars, setWatchStars] = useState<string[]>([]);
  // The notifier owns its escalation memory for the lifetime of this window, so
  // a rerender never replays a notification the user already saw
  const [notifier] = useState(() => createAlertNotifier());
  // The routing failure counters are only known once the routing tab has been
  // opened; they stay null until then so the panel never invents a failure
  const [routingAlerts, setRoutingAlerts] = useState<RoutingAlertsSnapshot | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const { pinned, togglePin, onHeaderPointerDown } = useQuickPanelWindow();
  useQuickPanelContentHeight(panelRef);

  const collapse = useCallback(() => {
    quickPanelBridge.hide().catch(() => {});
  }, []);

  const openMain = useCallback((target: QuickPanelTarget) => {
    quickPanelBridge.openMain(target).catch(() => {});
  }, []);

  const changeTab = useCallback((tab: QuickPanelTab) => {
    lastTabRef.current = tab;
    setActiveTab(tab);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, []);

  // The shell preference may arrive after the first paint (the read-only
  // command is async), so adopt it once it is known instead of staying on the
  // overview page. Only an untouched panel follows it; a tab the user already
  // picked stays selected.
  const initialPreferenceApplied = useRef(false);
  useEffect(() => {
    if (initialPreferenceApplied.current) return;
    if (lastTabRef.current !== null) return;
    initialPreferenceApplied.current = true;
    setActiveTab(
      resolveInitialTab({
        defaultPage: refreshSettings.defaultPage,
        rememberPage: refreshSettings.rememberPage,
        lastTab: null,
      }),
    );
  }, [refreshSettings.defaultPage, refreshSettings.rememberPage]);

  useEffect(() => {
    const onShown = () => {
      const main = mainRef.current;
      // Reopening starts at the top of the page the preferences ask for: the
      // remembered page in remember mode, the configured default otherwise
      if (main) main.scrollTop = 0;
      const nextTab = resolveReopenTab({
        defaultPage: refreshSettings.defaultPage,
        rememberPage: refreshSettings.rememberPage,
        currentTab: lastTabRef.current ?? activeTab,
      });
      setActiveTab(nextTab);
      setPanelVisible(true);
      // Pick up a locale changed from the main window while this window was hidden.
      void reloadTranslations();
      void refresh();
    };
    const onHidden = () => setPanelVisible(false);
    const onVisibility = () => setPanelVisible(document.visibilityState === "visible");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      // An open dropdown consumes the first Escape; the next one collapses the panel
      if (quickPanelEscapeLayer.consume()) return;
      collapse();
    };
    window.addEventListener(QUICK_PANEL_SHOWN_EVENT, onShown);
    window.addEventListener(QUICK_PANEL_HIDDEN_EVENT, onHidden);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(QUICK_PANEL_SHOWN_EVENT, onShown);
      window.removeEventListener(QUICK_PANEL_HIDDEN_EVENT, onHidden);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [refresh, collapse, refreshSettings.defaultPage, refreshSettings.rememberPage, activeTab]);

  useEffect(() => {
    if (state.status === "locked") quotaRuntime.clear();
  }, [state.status, quotaRuntime]);

  // The routing tab publishes its counters while it is open; the hints read the
  // last published value so enabling notifications never starts a second
  // routing collection of its own
  useEffect(() => {
    const sync = () => setRoutingAlerts(readRoutingAlerts());
    window.addEventListener(ROUTING_ALERTS_EVENT, sync);
    window.addEventListener(QUICK_PANEL_SHOWN_EVENT, sync);
    return () => {
      window.removeEventListener(ROUTING_ALERTS_EVENT, sync);
      window.removeEventListener(QUICK_PANEL_SHOWN_EVENT, sync);
    };
  }, []);

  // A locked session must not keep showing the failure summary of the previous
  // account, and the hints must not either
  useEffect(() => {
    if (state.status !== "locked") return;
    clearRoutingAlerts();
    setRoutingAlerts(null);
  }, [state.status]);

  useLayoutEffect(() => {
    if (state.status !== "ready") {
      topModelsStore.clear();
      return;
    }
    void topModelsStore.activate({ source: overview.state.source, period: overview.state.period });
  }, [state.status, topModelsStore, overview.state.source, overview.state.period]);

  useEffect(() => () => topModelsStore.dispose(), [topModelsStore]);

  const openUsage = useCallback(() => openMain("usage"), [openMain]);
  const openQuota = useCallback(() => changeTab("quota"), [changeTab]);

  // Reload the shared stars and the published snapshot whenever the panel is
  // shown again, and whenever the quota tab finishes a refresh
  useEffect(() => {
    if (state.status !== "ready") return;
    let alive = true;
    const syncWatchlist = () => {
      void readWatchlist().then((stars) => {
        if (alive) setWatchStars(stars);
      });
      if (quotaRuntime.getState().loaded) setWatchStars(quotaRuntime.getState().stars);
    };
    const unsubscribe = quotaRuntime.subscribe(() => setWatchStars(quotaRuntime.getState().stars));
    syncWatchlist();
    window.addEventListener(QUICK_PANEL_SHOWN_EVENT, syncWatchlist);
    window.addEventListener(QUICK_PANEL_REFRESH_EVENT, syncWatchlist);
    return () => {
      alive = false;
      unsubscribe();
      window.removeEventListener(QUICK_PANEL_SHOWN_EVENT, syncWatchlist);
      window.removeEventListener(QUICK_PANEL_REFRESH_EVENT, syncWatchlist);
    };
  }, [quotaRuntime, state.status]);

  const reminders = useMemo(
    () => buildOverviewReminders(watchSnapshot, watchStars),
    [watchSnapshot, watchStars],
  );

  useLayoutEffect(() => {
    refreshDetails.current = () => {
      if (!panelVisible || state.status !== "ready") return;
      void topModelsStore.refresh();
      void cost.refresh();
    };
  }, [cost, topModelsStore, panelVisible, state.status]);

  // One refresh gesture reloads the session, the overview store and the quota
  // section so the whole panel reflects the same moment. Every tab merges the
  // gesture into its own in-flight request instead of stacking a second one
  const handleRefresh = useCallback(() => {
    void refresh();
    void overview.refresh();
    refreshDetails.current();
    window.dispatchEvent(new Event(QUICK_PANEL_REFRESH_EVENT));
  }, [refresh, overview]);

  // Fold each observation into the notifier once per render of the inputs; the
  // notifier itself is idempotent, so a repeated render cannot repeat a send
  // The quota hint must describe the same scope the reminder block describes, so
  // the worst level is reduced from the watched projects rather than from every
  // known project
  const quotaWorstLevel = useMemo<QuotaLevel>(() => {
    const watched = resolveWatchScope(watchSnapshot as WatchlistItem[], watchStars).watched;
    const order: QuotaLevel[] = ["depleted", "tight", "auth", "attention", "normal"];
    for (const level of order) {
      if (watched.some((item) => item.level === level)) return level;
    }
    return "unknown";
  }, [watchSnapshot, watchStars]);
  const details = [topModelsState, { ...cost.state, refreshing: cost.state.status === "loading" }];
  const freshness = state.status !== "ready" ? overview.state
    : activeTab === "usage" ? pageFreshness(details)
    : activeTab === "overview" ? pageFreshness([overview.state, ...details])
    : overview.state;
  const alertInputs = {
    sessionStatus: state.status,
    refreshError: overview.state.error && overview.state.summary !== null,
    routing: routingAlerts ?? { failureCount: 0, successRate: 1, totalCount: 0 },
    quota: {
      worstLevel: quotaWorstLevel,
      watchedCount: reminders.watchedCount,
    },
  } as const;
  useEffect(() => {
    void notifier.observe(alertInputs);
  }, [notifier, alertInputs.sessionStatus, alertInputs.refreshError, quotaWorstLevel, reminders.watchedCount, routingAlerts]);

  // The switch is written by the main window; this window cannot see that
  // write, so the shared settings event tells it to re-read the preference
  useEffect(() => {
    const reload = () => notifier.reloadPreference();
    window.addEventListener(QUICK_PANEL_REFRESH_SETTINGS_EVENT, reload);
    window.addEventListener(QUICK_PANEL_SHOWN_EVENT, reload);
    return () => {
      window.removeEventListener(QUICK_PANEL_REFRESH_SETTINGS_EVENT, reload);
      window.removeEventListener(QUICK_PANEL_SHOWN_EVENT, reload);
    };
  }, [notifier]);

  const port = typeof window !== "undefined" ? Number(window.location.port) || undefined : undefined;

  return (
    <QuickPanelView
      locale={locale}
      status={state.status}
      activeTab={activeTab}
      port={port}
      onTabChange={changeTab}
      onHide={collapse}
      onRefresh={handleRefresh}
      onOpenMain={openMain}
      mainRef={mainRef}
      pinned={pinned}
      onTogglePin={togglePin}
      onHeaderPointerDown={onHeaderPointerDown}
      panelRef={panelRef}
      updatedAt={freshness.updatedAt}
      refreshing={freshness.refreshing}
      refreshError={freshness.error}
    >
      {/* The anomaly hints sit above the page content so a problem is visible
          without scrolling, and each one carries its own recovery entry */}
      <AlertHints
        locale={locale}
        sessionStatus={state.status}
        refreshError={alertInputs.refreshError}
        routing={alertInputs.routing}
        quota={{
          worstLevel: quotaWorstLevel,
          watchedCount: reminders.watchedCount,
          worstPercent: reminders.lowest.percent,
        }}
        onOpenMain={() => openMain("dashboard")}
        onOpenQuota={openQuota}
        onRefresh={handleRefresh}
      />
      {activeTab === "overview" ? (
        <OverviewPage
          locale={locale}
          state={overview.state}
          onSelectSource={overview.selectSource}
          onSelectPeriod={overview.selectPeriod}
          onRetry={() => void overview.retry()}
          onOpenUsage={openUsage}
          slots={{
            cost: (
              <CostSection locale={locale} variant="overview" state={cost.state} />
            ),
            reminders: (
              <QuotaReminders
                locale={locale}
                items={watchSnapshot}
                stars={watchStars}
                reminders={reminders}
                onOpenQuota={openQuota}
              />
            ),
            ranking: (
              <UsageTopModels
                locale={locale}
                rows={topModelsState.snapshot?.rankings.model ?? []}
                onOpenUsage={openUsage}
              />
            ),
          }}
        />
      ) : activeTab === "usage" ? (
        <>
          <UsagePage
            locale={locale}
            active={activeTab === "usage"}
            visible={panelVisible}
            sessionStatus={state.status}
            store={topModelsStore}
            onSelectSource={overview.selectSource}
            onSelectPeriod={overview.selectPeriod}
            onOpenMain={openMain}
          />
          <UsageCostPanel
            locale={locale}
            source={overview.state.source}
            period={overview.state.period}
            state={cost.state}
          />
        </>
      ) : activeTab === "quota" ? (
        <QuotaSection
          runtime={quotaRuntime}
          locale={locale}
          active={activeTab === "quota"}
          visible={panelVisible}
          sessionStatus={state.status}
          onOpenMain={openMain}
        />
      ) : activeTab === "routing" ? (
        <RoutingPage
          locale={locale}
          onOpenDetails={() => openMain("routing")}
          onUnauthorized={() => void refresh()}
        />
      ) : undefined}
    </QuickPanelView>
  );
}

export default QuickPanelPage;
