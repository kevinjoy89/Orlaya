// Which quick panel page opens, and which page a reopen restores.
//
// Two shell preferences drive it: `rememberPage` restores the page the user
// last viewed in this run, and `defaultPage` is the fallback used when nothing
// is remembered or remembering is off. Both come from the same read-only tray
// defaults answer that carries the refresh preference, so the panel never
// needs a second shell round trip.

import { QUICK_PANEL_TABS, type QuickPanelTab } from "./strings";

export { QUICK_PANEL_TABS };

export interface InitialTabInput {
  /** Page configured in the settings modal */
  defaultPage: QuickPanelTab;
  /** Whether a reopen restores the last viewed page */
  rememberPage: boolean;
  /** Page the user last viewed in this run, if any */
  lastTab: QuickPanelTab | null;
}

export interface ReopenTabInput {
  /** Page configured in the settings modal */
  defaultPage: QuickPanelTab;
  /** Whether a reopen restores the last viewed page */
  rememberPage: boolean;
  /** Page that is active right before the reopen */
  currentTab: QuickPanelTab;
}

/**
 * @param value Arbitrary value
 * @return Whether the value is a quick panel page
 */
export function isQuickPanelTab(value: unknown): value is QuickPanelTab {
  return typeof value === "string" && (QUICK_PANEL_TABS as string[]).includes(value);
}

function knownOr(value: unknown, fallback: QuickPanelTab): QuickPanelTab {
  return isQuickPanelTab(value) ? value : fallback;
}

/**
 * Resolve the page the panel opens on.
 *
 * @param input Configured default page, the remember switch and the last page
 * @return The page to open; never a page the panel does not have
 */
export function resolveInitialTab(input: InitialTabInput): QuickPanelTab {
  const fallback = knownOr(input.defaultPage, "overview");
  if (input.rememberPage && input.lastTab !== null) {
    return knownOr(input.lastTab, fallback);
  }
  return fallback;
}

/**
 * Resolve the page a reopen restores.
 *
 * The same rule runs again on every reopen, so default mode always returns to
 * the configured page even after the user navigated elsewhere, while remember
 * mode keeps the page the user left.
 *
 * @param input Configured default page, the remember switch and the active page
 * @return The page to show after the reopen
 */
export function resolveReopenTab(input: ReopenTabInput): QuickPanelTab {
  return resolveInitialTab({
    defaultPage: input.defaultPage,
    rememberPage: input.rememberPage,
    lastTab: input.currentTab,
  });
}
