import { useCallback, useEffect, useRef, useState } from "react";
import { reloadTranslations } from "@/i18n/runtime";
import { QuickPanelView } from "./QuickPanelView";
import { RoutingPage } from "./RoutingPage";
import { quickPanelBridge } from "./bridge";
import type { QuickPanelTab, QuickPanelTarget } from "./strings";
import { useQuickPanelLocale } from "./useQuickPanelLocale";
import { useQuickPanelSession } from "./useQuickPanelSession";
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
  const locale = useQuickPanelLocale();
  const { state, refresh } = useQuickPanelSession();
  const [activeTab, setActiveTab] = useState<QuickPanelTab>("overview");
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
    setActiveTab(tab);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, []);

  useEffect(() => {
    const onShown = () => {
      const main = mainRef.current;
      // Reopening always starts at the top of the default page.
      if (main) main.scrollTop = 0;
      setActiveTab("overview");
      // Pick up a locale changed from the main window while this window was hidden.
      void reloadTranslations();
      void refresh();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      collapse();
    };
    window.addEventListener(QUICK_PANEL_SHOWN_EVENT, onShown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(QUICK_PANEL_SHOWN_EVENT, onShown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [refresh, collapse]);

  const port = typeof window !== "undefined" ? Number(window.location.port) || undefined : undefined;

  return (
    <QuickPanelView
      locale={locale}
      status={state.status}
      activeTab={activeTab}
      port={port}
      onTabChange={changeTab}
      onHide={collapse}
      onRefresh={() => void refresh()}
      onOpenMain={openMain}
      mainRef={mainRef}
      pinned={pinned}
      onTogglePin={togglePin}
      onHeaderPointerDown={onHeaderPointerDown}
      panelRef={panelRef}
    >
      {activeTab === "routing" ? (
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
