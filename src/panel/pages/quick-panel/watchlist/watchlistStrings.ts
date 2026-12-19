// Localized copy for the quick panel quota watchlist. Kept next to the feature
// so the reminder block and the star toggles stay self-contained while sharing
// the quick panel locales.
import type { QuickPanelLocale } from "../strings";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const WATCHLIST_STRINGS = {
  remindersTitle: { en: "Needs attention", "zh-CN": "需要关注", "zh-TW": "需要關注" },
  remindersLowest: { en: "Lowest remaining", "zh-CN": "最低剩余额度", "zh-TW": "最低剩餘額度" },
  healthyLine: {
    en: "Quota healthy across {count} watched projects",
    "zh-CN": "{count} 个关注项目额度正常",
    "zh-TW": "{count} 個關注項目額度正常",
  },
  healthyLineUnknown: {
    en: "Quota healthy, lowest remaining unknown",
    "zh-CN": "额度正常，最低剩余额度未知",
    "zh-TW": "額度正常，最低剩餘額度未知",
  },
  openQuota: { en: "Open Quota", "zh-CN": "前往额度", "zh-TW": "前往額度" },
  star: { en: "Star this project", "zh-CN": "星标该项目", "zh-TW": "星標該項目" },
  unstar: { en: "Remove star", "zh-CN": "取消星标", "zh-TW": "取消星標" },
  starred: { en: "Starred", "zh-CN": "已星标", "zh-TW": "已星標" },
  watchScopeDefault: {
    en: "Watching all enabled projects",
    "zh-CN": "关注全部已启用项目",
    "zh-TW": "關注全部已啟用項目",
  },
  watchScopeStarred: {
    en: "Watching starred projects only",
    "zh-CN": "仅关注星标项目",
    "zh-TW": "僅關注星標項目",
  },
  starSaveFailed: {
    en: "Couldn't save the star",
    "zh-CN": "星标保存失败",
    "zh-TW": "星標儲存失敗",
  },
  unknownPercent: { en: "Unknown", "zh-CN": "未知", "zh-TW": "未知" },
  watchedCount: { en: "{count} watched", "zh-CN": "{count} 个关注", "zh-TW": "{count} 個關注" },
} satisfies Record<string, Entry>;

export type WatchlistStringKey = keyof typeof WATCHLIST_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up a watchlist string and fill its named placeholders.
 *
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from WATCHLIST_STRINGS
 * @param vars Optional placeholder values keyed by name
 * @return Localized text
 */
export function watchlistText(
  locale: string,
  key: WatchlistStringKey,
  vars?: Record<string, string | number>,
): string {
  const entry: Entry = WATCHLIST_STRINGS[key];
  let text = entry[localeOf(locale)] || entry.en;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
