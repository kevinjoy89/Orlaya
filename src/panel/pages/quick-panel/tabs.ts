import { QUICK_PANEL_TABS, type QuickPanelTab } from "./strings";

export interface QuickPanelTabKeyResult {
  handled: boolean;
  tab?: QuickPanelTab;
  focus?: "tab";
}

/**
 * Reduce a key press on a quick panel tab
 *
 * @param tab The tab that owns the key event
 * @param key KeyboardEvent key value
 * @return The tab to activate and focus, when the key is handled
 */
export function quickPanelTabKeyDown(
  tab: QuickPanelTab,
  key: string,
): QuickPanelTabKeyResult {
  const index = QUICK_PANEL_TABS.indexOf(tab);
  if (index < 0) return { handled: false };

  let nextIndex: number;
  switch (key) {
    case "ArrowLeft":
      nextIndex = (index - 1 + QUICK_PANEL_TABS.length) % QUICK_PANEL_TABS.length;
      break;
    case "ArrowRight":
      nextIndex = (index + 1) % QUICK_PANEL_TABS.length;
      break;
    case "Home":
      nextIndex = 0;
      break;
    case "End":
      nextIndex = QUICK_PANEL_TABS.length - 1;
      break;
    case "Enter":
      nextIndex = index;
      break;
    default:
      return { handled: false };
  }

  return { handled: true, tab: QUICK_PANEL_TABS[nextIndex], focus: "tab" };
}
