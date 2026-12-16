// Localized pin control copy for the quick panel. Kept in its own module so
// the shared panel dictionary only changes for the panel-level strings.

type PinLocale = "en" | "zh-CN" | "zh-TW";

function pinLocale(locale: string): PinLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

const LABELS = {
  pin: { en: "Pin panel", "zh-CN": "固定面板", "zh-TW": "固定面板" },
  unpin: { en: "Unpin panel", "zh-CN": "取消固定", "zh-TW": "取消固定" },
} as const;

const PINNED_TITLES = {
  en: "Unpin panel · Drag the header to move",
  "zh-CN": "取消固定 · 拖动标题栏移动",
  "zh-TW": "取消固定 · 拖曳標題列移動",
} as const;

/**
 * Accessible label of the pin toggle in the active locale.
 *
 * @param locale Active UI locale tag
 * @param pinned Current pin state
 * @return Localized action label
 */
export function pinLabel(locale: string, pinned: boolean): string {
  const entry = pinned ? LABELS.unpin : LABELS.pin;
  return entry[pinLocale(locale)];
}

/**
 * Tooltip for the pin toggle; while pinned it explains that the header drags.
 *
 * @param locale Active UI locale tag
 * @param pinned Current pin state
 * @return Localized tooltip text
 */
export function pinTitle(locale: string, pinned: boolean): string {
  if (!pinned) return pinLabel(locale, false);
  return PINNED_TITLES[pinLocale(locale)];
}
