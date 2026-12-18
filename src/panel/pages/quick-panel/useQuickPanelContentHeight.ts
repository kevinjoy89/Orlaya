// Content-height reporting for the quick panel window. All of it is
// runtime-only: nothing is persisted

import { useEffect } from "react";
import type { RefObject } from "react";
import { quickPanelBridge } from "./bridge";
import {
  measurePanelHeight,
  shouldReportHeight,
} from "./contentHeight";

/** Event the shell dispatches when the reused window is revealed again. */
const QUICK_PANEL_SHOWN_EVENT = "orlaya:quick-panel-shown";

/**
 * Report the natural content height to the shell and keep it in sync with
 * content mutations and size changes, skipping duplicate measurements
 *
 * @param panelRef Ref to the quick panel root section
 */
export function useQuickPanelContentHeight(panelRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const main = panel.querySelector<HTMLElement>(".qp-main");
    let reported: number | null = null;
    let timer: number | null = null;
    const measure = () => {
      timer = null;
      const next = measurePanelHeight(panel);
      if (!shouldReportHeight(reported, next)) return;
      reported = next;
      quickPanelBridge.setContentHeight(next).catch(() => {});
    };
    // A timer, not requestAnimationFrame: an occluded background window may
    // pause animation frames, while the window still needs to resize
    const schedule = () => {
      if (timer !== null) return;
      timer = window.setTimeout(measure, 16);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(panel);
    const observedChildren = new Set<Element>();
    const observeChildren = () => {
      if (!main) return;
      for (const child of Array.from(main.children)) {
        if (!observedChildren.has(child)) {
          observer.observe(child);
          observedChildren.add(child);
        }
      }
    };
    let mutation: MutationObserver | null = null;
    if (main) {
      observer.observe(main);
      observeChildren();
      mutation = new MutationObserver(() => {
        observeChildren();
        schedule();
      });
      mutation.observe(main, { childList: true, subtree: true, characterData: true });
    }
    window.addEventListener(QUICK_PANEL_SHOWN_EVENT, schedule);
    schedule();
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      observer.disconnect();
      mutation?.disconnect();
      window.removeEventListener(QUICK_PANEL_SHOWN_EVENT, schedule);
    };
  }, [panelRef]);
}
