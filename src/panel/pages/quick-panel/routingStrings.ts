// Localized copy for the quick panel routing page.
//
// Kept in its own module so the routing feature does not widen the shared
// foundation dictionary; all three locales stay in sync and are covered by a
// unit test.
import type { QuickPanelLocale } from "./strings";
import type { RoutingPeriodKey, RoutingPeriodMode } from "@/shared/quickPanel/routing";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const ROUTING_STRINGS = {
  copyAddress: { en: "Copy API address", "zh-CN": "复制接入地址", "zh-TW": "複製連線位址" },
  copied: { en: "Copied", "zh-CN": "已复制", "zh-TW": "已複製" },
  copyHint: {
    en: "Copies the address only — never a key",
    "zh-CN": "仅复制地址，不含密钥",
    "zh-TW": "僅複製位址，不含金鑰",
  },
  apiAddressLabel: { en: "API address", "zh-CN": "API 接入地址", "zh-TW": "API 連線位址" },
  inFlight: { en: "In progress", "zh-CN": "处理中", "zh-TW": "處理中" },
  successRate: { en: "Success rate", "zh-CN": "成功率", "zh-TW": "成功率" },
  failures: { en: "{count} failed", "zh-CN": "失败 {count} 次", "zh-TW": "失敗 {count} 次" },
  recentTitle: { en: "Recent requests", "zh-CN": "最近请求", "zh-TW": "最近請求" },
  recentHint: {
    en: "Orlaya gateway · latest 10",
    "zh-CN": "Orlaya 网关 · 最近 10 条",
    "zh-TW": "Orlaya 閘道 · 最近 10 筆",
  },
  openDetails: { en: "Request details", "zh-CN": "请求明细", "zh-TW": "請求明細" },
  activeTitle: { en: "Handling now", "zh-CN": "正在处理", "zh-TW": "正在處理" },
  statusSuccess: { en: "Success", "zh-CN": "成功", "zh-TW": "成功" },
  statusError: { en: "Failed", "zh-CN": "失败", "zh-TW": "失敗" },
  zeroTrafficTitle: { en: "No requests yet", "zh-CN": "暂无请求", "zh-TW": "暫無請求" },
  zeroTrafficBody: {
    en: "Requests routed through Orlaya will appear here",
    "zh-CN": "经过 Orlaya 网关的请求会显示在这里",
    "zh-TW": "經過 Orlaya 閘道的請求會顯示在這裡",
  },
  loading: { en: "Loading routing data…", "zh-CN": "正在载入路由数据…", "zh-TW": "正在載入路由資料…" },
  offlineTitle: { en: "Gateway unreachable", "zh-CN": "网关不可达", "zh-TW": "閘道無法連線" },
  offlineBody: {
    en: "Waiting for the Orlaya gateway to respond",
    "zh-CN": "等待 Orlaya 网关响应",
    "zh-TW": "等待 Orlaya 閘道回應",
  },
  retry: { en: "Retry", "zh-CN": "重试", "zh-TW": "重試" },
  reconnecting: {
    en: "Connection lost · reconnecting…",
    "zh-CN": "连接已断开 · 正在重连…",
    "zh-TW": "連線已中斷 · 正在重新連線…",
  },
  justNow: { en: "just now", "zh-CN": "刚刚", "zh-TW": "剛剛" },
  secondsAgo: { en: "{count}s ago", "zh-CN": "{count} 秒前", "zh-TW": "{count} 秒前" },
  minutesAgo: { en: "{count}m ago", "zh-CN": "{count} 分钟前", "zh-TW": "{count} 分鐘前" },
  hoursAgo: { en: "{count}h ago", "zh-CN": "{count} 小时前", "zh-TW": "{count} 小時前" },
  daysAgo: { en: "{count}d ago", "zh-CN": "{count} 天前", "zh-TW": "{count} 天前" },
  periodDay: { en: "Today", "zh-CN": "今天", "zh-TW": "今天" },
  periodWeek: { en: "This week", "zh-CN": "本周", "zh-TW": "本週" },
  periodMonth: { en: "This month", "zh-CN": "本月", "zh-TW": "本月" },
  periodYear: { en: "This year", "zh-CN": "今年", "zh-TW": "今年" },
  periodAll: { en: "All time", "zh-CN": "全部", "zh-TW": "全部" },
  periodRollingDay: { en: "Last 24 hours", "zh-CN": "过去 24 小时", "zh-TW": "過去 24 小時" },
  periodRollingWeek: { en: "Last 7 days", "zh-CN": "过去 7 天", "zh-TW": "過去 7 天" },
  periodRollingMonth: { en: "Last 30 days", "zh-CN": "过去 30 天", "zh-TW": "過去 30 天" },
  periodRollingYear: { en: "Last 365 days", "zh-CN": "过去 365 天", "zh-TW": "過去 365 天" },
} satisfies Record<string, Entry>;

export type RoutingStringKey = keyof typeof ROUTING_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up a routing string and fill its named placeholders.
 *
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from ROUTING_STRINGS
 * @param vars Optional placeholder values keyed by name
 * @return The localized text
 */
export function routingText(
  locale: string,
  key: RoutingStringKey,
  vars?: Record<string, string | number>,
): string {
  const entry: Entry = ROUTING_STRINGS[key];
  let text = entry[localeOf(locale)] || entry.en;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

const PERIOD_KEYS: Record<RoutingPeriodKey, RoutingStringKey> = {
  day: "periodDay",
  week: "periodWeek",
  month: "periodMonth",
  year: "periodYear",
  all: "periodAll",
};

const ROLLING_PERIOD_KEYS: Record<Exclude<RoutingPeriodKey, "all">, RoutingStringKey> = {
  day: "periodRollingDay",
  week: "periodRollingWeek",
  month: "periodRollingMonth",
  year: "periodRollingYear",
};

/**
 * Human label for the statistics period, distinguishing calendar and rolling
 * modes so the success rate is never shown without its window.
 *
 * @param locale Active UI locale
 * @param period Usage period key
 * @param mode Calendar or rolling period mode
 * @return The localized period label
 */
export function routingPeriodLabel(
  locale: string,
  period: RoutingPeriodKey,
  mode: RoutingPeriodMode,
): string {
  if (mode === "rolling" && period !== "all") {
    return routingText(locale, ROLLING_PERIOD_KEYS[period]);
  }
  return routingText(locale, PERIOD_KEYS[period] ?? PERIOD_KEYS.all);
}
