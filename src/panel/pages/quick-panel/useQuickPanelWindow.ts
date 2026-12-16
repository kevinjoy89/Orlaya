// Session pin state, native header dragging and content-height reporting for
// the quick panel window. All of it is runtime-only: nothing is persisted.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { quickPanelBridge } from "./bridge";
import {
  measurePanelHeight,
  shouldReportHeight,
} from "./contentHeight";

/** Event the shell dispatches when the reused window is revealed again. */
const QUICK_PANEL_SHOWN_EVENT = "orlaya:quick-panel-shown";

const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, [role='button']";

export interface QuickPanelWindowState {
  /** Whether the current run has pinned the panel above other windows */
  pinned: boolean;
  /** Toggle the session pin state through the narrow shell command */
  togglePin: () => void;
  /** Header pointer handler that starts a native drag while pinned */
  onHeaderPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
}

/**
 * Wire the pin toggle and pinned header dragging to the shell. The state is
 * re-read whenever the reused window is shown again so shell-initiated pin
 * changes are reflected in the button.
 *
 * @return Pin state and handlers for the header pin control
 */
export function useQuickPanelWindow(): QuickPanelWindowState {
  const [pinned, setPinned] = useState(false);
  const pinnedRef = useRef(false);

  const adopt = useCallback((next: boolean) => {
    pinnedRef.current = next;
    setPinned(next);
  }, []);

  useEffect(() => {
    let active = true;
    const sync = () => {
      quickPanelBridge
        .pinState()
        .then((state) => {
          if (active) adopt(Boolean(state?.pinned));
        })
        .catch(() => {});
    };
    sync();
    window.addEventListener(QUICK_PANEL_SHOWN_EVENT, sync);
    return () => {
      active = false;
      window.removeEventListener(QUICK_PANEL_SHOWN_EVENT, sync);
    };
  }, [adopt]);

  const togglePin = useCallback(() => {
    const next = !pinnedRef.current;
    quickPanelBridge
      .setPinned(next)
      .then((state) => adopt(Boolean(state?.pinned)))
      .catch(() => {});
  }, [adopt]);

  const onHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!pinnedRef.current || event.button !== 0 || event.isPrimary === false) return;
    const target = event.target as HTMLElement | null;
    if (target && typeof target.closest === "function" && target.closest(INTERACTIVE_SELECTOR)) {
      return;
    }
    event.preventDefault();
    quickPanelBridge.startDrag().catch(() => {});
  }, []);

  return { pinned, togglePin, onHeaderPointerDown };
}

/**
 * Report the natural content height to the shell and keep it in sync with
 * content mutations and size changes, skipping duplicate measurements.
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
    // pause animation frames, while the window still needs to resize.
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
