// Localized copy for the quick panel quota tab. Kept separate from the shell
// strings so the quota feature stays self-contained while sharing locales.
import type { QuickPanelLocale } from "../strings";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const QUOTA_STRINGS = {
  filterLabel: { en: "Quota source", "zh-CN": "额度来源", "zh-TW": "額度來源" },
  watchlineTitle: {
    en: "Remaining quota · Reset countdown",
    "zh-CN": "剩余额度 · 重置倒计时",
    "zh-TW": "剩餘額度 · 重設倒數計時",
  },
  filterAll: { en: "All", "zh-CN": "全部", "zh-TW": "全部" },
  filterProvider: { en: "Provider accounts", "zh-CN": "供应商账户", "zh-TW": "供應商帳戶" },
  filterLocal: { en: "Local tools", "zh-CN": "本地工具", "zh-TW": "本機工具" },
  statusDepleted: { en: "Depleted", "zh-CN": "耗尽", "zh-TW": "耗盡" },
  statusTight: { en: "Tight", "zh-CN": "紧张", "zh-TW": "緊張" },
  statusAuth: { en: "Needs authorization", "zh-CN": "需授权", "zh-TW": "需授權" },
  statusAttention: { en: "Attention", "zh-CN": "注意", "zh-TW": "注意" },
  statusNormal: { en: "Normal", "zh-CN": "正常", "zh-TW": "正常" },
  statusUnknown: { en: "Unknown", "zh-CN": "未知", "zh-TW": "未知" },
  windowFallback: { en: "Quota", "zh-CN": "额度", "zh-TW": "額度" },
  resetsIn: { en: "Resets in {time}", "zh-CN": "{time} 后重置", "zh-TW": "{time} 後重設" },
  resetsNow: { en: "Resets soon", "zh-CN": "即将重置", "zh-TW": "即將重設" },
  expiresIn: { en: "Expires in {time}", "zh-CN": "{time} 后到期", "zh-TW": "{time} 後到期" },
  expired: { en: "Expired", "zh-CN": "已到期", "zh-TW": "已到期" },
  expiryUnknown: { en: "Expiry time unknown", "zh-CN": "到期时间未知", "zh-TW": "到期時間未知" },
  neverExpires: { en: "Never expires", "zh-CN": "永久有效", "zh-TW": "永久有效" },
  resetTimeUnknown: { en: "Reset time unknown", "zh-CN": "重置时间未知", "zh-TW": "重設時間未知" },
  unlimited: { en: "Unlimited", "zh-CN": "不限量", "zh-TW": "不限量" },
  reauthorize: {
    en: "Re-authorize in the main window",
    "zh-CN": "前往主窗口重新授权",
    "zh-TW": "前往主視窗重新授權",
  },
  authBody: {
    en: "Authorization expired or credentials are missing.",
    "zh-CN": "授权已过期或缺少凭据。",
    "zh-TW": "授權已過期或缺少憑證。",
  },
  emptyTitle: { en: "No quota accounts yet", "zh-CN": "暂无额度项目", "zh-TW": "暫無額度項目" },
  emptyBody: {
    en: "Connected accounts and local tools appear here.",
    "zh-CN": "连接账户和本地工具后会显示在这里。",
    "zh-TW": "連接帳戶和本機工具後會顯示在這裡。",
  },
  emptyFiltered: {
    en: "No matching quota accounts",
    "zh-CN": "没有符合条件的额度项目",
    "zh-TW": "沒有符合條件的額度項目",
  },
  loading: { en: "Loading quotas…", "zh-CN": "正在加载额度…", "zh-TW": "正在載入額度…" },
  refreshFailed: {
    en: "Refresh failed. Showing the last known values.",
    "zh-CN": "刷新失败，显示上次结果。",
    "zh-TW": "重新整理失敗，顯示上次結果。",
  },
  throttled: {
    en: "Provider rate limit reached. Showing cached quotas.",
    "zh-CN": "已达到供应商限频，显示缓存额度。",
    "zh-TW": "已達到供應商限頻，顯示快取額度。",
  },
  updated: { en: "Updated {time}", "zh-CN": "更新于 {time}", "zh-TW": "更新於 {time}" },
  localTag: { en: "Local tool", "zh-CN": "本地工具", "zh-TW": "本機工具" },
} satisfies Record<string, Entry>;

export type QuotaStringKey = keyof typeof QUOTA_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up a quota string and fill its named placeholders.
 *
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from QUOTA_STRINGS
 * @param vars Optional placeholder values keyed by name
 * @return Localized text
 */
export function quotaText(
  locale: string,
  key: QuotaStringKey,
  vars?: Record<string, string | number>,
): string {
  const entry: Entry = QUOTA_STRINGS[key];
  let text = entry[localeOf(locale)] || entry.en;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
