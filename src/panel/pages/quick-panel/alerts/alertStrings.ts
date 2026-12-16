// Localized copy for the quick panel anomaly hints.
//
// The hints sit inside the panel, so unlike the OS notification they may carry
// a count ("3 failed") - but never an account name, a request body, a
// credential or a raw error. Every entry is a fixed sentence with at most a
// numeric placeholder.
import type { QuickPanelLocale } from "../strings";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const ALERT_STRINGS = {
  gatewayTitle: { en: "Gateway offline", "zh-CN": "网关离线", "zh-TW": "閘道離線" },
  gatewayBody: {
    en: "The quick panel can't reach the Orlaya gateway.",
    "zh-CN": "快捷面板无法连接 Orlaya 网关。",
    "zh-TW": "快捷面板無法連線 Orlaya 閘道。",
  },
  gatewayAction: { en: "Open Orlaya", "zh-CN": "打开 Orlaya", "zh-TW": "開啟 Orlaya" },
  authTitle: { en: "Session expired", "zh-CN": "登录已过期", "zh-TW": "登入已過期" },
  authBody: {
    en: "Sign in again from the main window to keep watching quotas.",
    "zh-CN": "请前往主窗口重新登录以继续查看额度。",
    "zh-TW": "請前往主視窗重新登入以繼續查看額度。",
  },
  authAction: {
    en: "Sign in from the main window",
    "zh-CN": "前往主窗口登录",
    "zh-TW": "前往主視窗登入",
  },
  refreshTitle: { en: "Refresh failed", "zh-CN": "刷新失败", "zh-TW": "重新整理失敗" },
  refreshBody: {
    en: "Showing the last successful data. Retry to update it.",
    "zh-CN": "当前显示上次成功的数据，可重试更新。",
    "zh-TW": "目前顯示上次成功的資料，可重試更新。",
  },
  refreshAction: { en: "Refresh now", "zh-CN": "立即刷新", "zh-TW": "立即重新整理" },
  routingTitle: {
    en: "{count} recent failures",
    "zh-CN": "最近 {count} 次失败",
    "zh-TW": "最近 {count} 次失敗",
  },
  routingBody: {
    en: "Consecutive request failures were recorded in the routing period.",
    "zh-CN": "本统计周期内记录到连续请求失败。",
    "zh-TW": "本統計週期內記錄到連續請求失敗。",
  },
  routingAction: { en: "Open routing", "zh-CN": "查看路由", "zh-TW": "查看路由" },
  quotaTightTitle: {
    en: "Quota nearly used up",
    "zh-CN": "额度即将耗尽",
    "zh-TW": "額度即將耗盡",
  },
  quotaDepletedTitle: {
    en: "Quota used up",
    "zh-CN": "额度已耗尽",
    "zh-TW": "額度已耗盡",
  },
  quotaAttentionTitle: { en: "Quota running low", "zh-CN": "额度偏低", "zh-TW": "額度偏低" },
  quotaAuthTitle: {
    en: "Account needs authorization",
    "zh-CN": "账户需要授权",
    "zh-TW": "帳戶需要授權",
  },
  quotaBody: {
    en: "Lowest remaining quota in your watch scope: {percent}.",
    "zh-CN": "关注范围内最低剩余额度：{percent}。",
    "zh-TW": "關注範圍內最低剩餘額度：{percent}。",
  },
  quotaBodyUnknown: {
    en: "A watched account has no comparable quota reading.",
    "zh-CN": "关注账户暂无可比对的额度读数。",
    "zh-TW": "關注帳戶暫無可比對的額度讀數。",
  },
  quotaAction: { en: "Open quota", "zh-CN": "前往额度", "zh-TW": "前往額度" },
  quotaAuthAction: {
    en: "Re-authorize in the main window",
    "zh-CN": "前往主窗口重新授权",
    "zh-TW": "前往主視窗重新授權",
  },
} satisfies Record<string, Entry>;

export type AlertStringKey = keyof typeof ALERT_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up an alert hint string and fill its numeric placeholders.
 *
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from ALERT_STRINGS
 * @param vars Optional placeholder values keyed by name
 * @return Localized text
 */
export function alertText(
  locale: string,
  key: AlertStringKey,
  vars?: Record<string, string | number>,
): string {
  const entry: Entry = ALERT_STRINGS[key];
  let text = entry[localeOf(locale)] || entry.en;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
