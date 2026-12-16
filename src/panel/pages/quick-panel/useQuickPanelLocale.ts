import { useSyncExternalStore } from "react";
import { getCurrentLocale, onLocaleChange } from "@/i18n/runtime";
import { normalizeLocale } from "@/i18n/config";
import type { QuickPanelLocale } from "./strings";

function subscribe(onChange: () => void): () => void {
  return onLocaleChange(onChange);
}

function snapshot(): QuickPanelLocale {
  const normalized = normalizeLocale(getCurrentLocale());
  return normalized === "zh-CN" || normalized === "zh-TW" ? normalized : "en";
}

/**
 * Subscribe the quick panel to the shared application locale without starting
 * the dashboard-wide DOM translation runtime.
 *
 * @return The active locale among en, zh-CN and zh-TW
 */
export function useQuickPanelLocale(): QuickPanelLocale {
  return useSyncExternalStore(subscribe, snapshot, () => "en");
}
