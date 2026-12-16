// Localized copy for quick panel anomaly notifications.
//
// A system notification is rendered outside the app - on the lock screen and in
// the notification centre - so its copy is fixed text per kind and level. No
// account name, provider response, request body, credential or raw error ever
// reaches this module: the callers pass a kind and a level, nothing else.
import type { QuickPanelLocale } from "../strings";
import type { AlertKind, AlertLevel } from "./levels";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const NOTIFICATION_STRINGS = {
  title: { en: "Orlaya", "zh-CN": "Orlaya", "zh-TW": "Orlaya" },
  gatewayOffline: {
    en: "The gateway is unreachable. Open Orlaya to check it.",
    "zh-CN": "网关无法访问。打开 Orlaya 检查状态。",
    "zh-TW": "閘道無法存取。開啟 Orlaya 檢查狀態。",
  },
  authExpired: {
    en: "Your session expired. Open Orlaya to sign in again.",
    "zh-CN": "登录已过期。打开 Orlaya 重新登录。",
    "zh-TW": "登入已過期。開啟 Orlaya 重新登入。",
  },
  refreshFailed: {
    en: "Refreshing the quick panel failed. Open Orlaya to retry.",
    "zh-CN": "快捷面板刷新失败。打开 Orlaya 重试。",
    "zh-TW": "快捷面板重新整理失敗。開啟 Orlaya 重試。",
  },
  routingDegraded: {
    en: "Some recent requests failed. Open Orlaya to review the routing.",
    "zh-CN": "最近有请求失败。打开 Orlaya 查看路由。",
    "zh-TW": "最近有請求失敗。開啟 Orlaya 查看路由。",
  },
  routingFailing: {
    en: "Most recent requests failed. Open Orlaya to review the routing.",
    "zh-CN": "最近多数请求失败。打开 Orlaya 查看路由。",
    "zh-TW": "最近多數請求失敗。開啟 Orlaya 查看路由。",
  },
  quotaAttention: {
    en: "A watched quota is running low. Open Orlaya to review it.",
    "zh-CN": "关注项目的额度偏低。打开 Orlaya 查看。",
    "zh-TW": "關注項目的額度偏低。開啟 Orlaya 查看。",
  },
  quotaAuth: {
    en: "A watched account needs authorization. Open Orlaya to reconnect it.",
    "zh-CN": "关注账户需要授权。打开 Orlaya 重新连接。",
    "zh-TW": "關注帳戶需要授權。開啟 Orlaya 重新連線。",
  },
  quotaTight: {
    en: "A watched quota is nearly used up. Open Orlaya to review it.",
    "zh-CN": "关注项目的额度即将耗尽。打开 Orlaya 查看。",
    "zh-TW": "關注項目的額度即將耗盡。開啟 Orlaya 查看。",
  },
  quotaDepleted: {
    en: "A watched quota is used up. Open Orlaya to review it.",
    "zh-CN": "关注项目的额度已耗尽。打开 Orlaya 查看。",
    "zh-TW": "關注項目的額度已耗盡。開啟 Orlaya 查看。",
  },
} satisfies Record<string, Entry>;

export type NotificationStringKey = keyof typeof NOTIFICATION_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up a notification string.
 *
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from NOTIFICATION_STRINGS
 * @return Localized text
 */
export function notificationText(locale: string, key: NotificationStringKey): string {
  const entry: Entry = NOTIFICATION_STRINGS[key];
  return entry[localeOf(locale)] || entry.en;
}

const BODY_KEYS: Record<string, NotificationStringKey> = {
  "gateway:offline": "gatewayOffline",
  "auth:expired": "authExpired",
  "refresh:failed": "refreshFailed",
  "routing:degraded": "routingDegraded",
  "routing:failing": "routingFailing",
  "quota:attention": "quotaAttention",
  "quota:auth": "quotaAuth",
  "quota:tight": "quotaTight",
  "quota:depleted": "quotaDepleted",
};

/**
 * Title of an anomaly notification.
 *
 * @param locale Active UI locale
 * @param appName Product name shown by the OS notification centre
 * @return The notification title
 */
export function alertNotificationTitle(locale: string, appName: string): string {
  return appName || notificationText(locale, "title");
}

/**
 * Body of an anomaly notification for one kind and level.
 *
 * The level has to be an anomalous one: a baseline level has no copy because it
 * is never notified, and an unknown pair falls back to the generic refresh
 * wording instead of surfacing the pair itself.
 *
 * @param locale Active UI locale
 * @param kind Anomaly kind
 * @param level Anomalous level of that kind
 * @return The notification body
 */
export function alertNotificationBody(
  locale: string,
  kind: AlertKind,
  level: AlertLevel,
): string {
  const key = BODY_KEYS[`${kind}:${level}`] ?? "refreshFailed";
  return notificationText(locale, key);
}
