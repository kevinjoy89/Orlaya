// Localized copy for the quick panel.
//
// The quick panel has its own, tiny dictionary so the foundation stays
// independent from the large dashboard translation table while still sharing
// the application locale cookie. All three supported locales must stay in
// sync; a unit test enforces that every key exists in each of them.

export type QuickPanelLocale = "en" | "zh-CN" | "zh-TW";
export type QuickPanelTab = "overview" | "quota" | "usage" | "routing";
export type QuickPanelTarget =
  | "dashboard"
  | "quota"
  | "usage"
  | "routing"
  | "login"
  | "settings";

export const QUICK_PANEL_TABS: QuickPanelTab[] = ["overview", "quota", "usage", "routing"];

/** Main-window page the footer entry opens for each quick panel tab. */
export const TAB_MAIN_TARGETS: Record<QuickPanelTab, QuickPanelTarget> = {
  overview: "dashboard",
  quota: "quota",
  usage: "usage",
  routing: "routing",
};

/**
 * @param tab Active quick panel tab
 * @return The matching main-window entry target
 */
export function tabMainTarget(tab: QuickPanelTab): QuickPanelTarget {
  return TAB_MAIN_TARGETS[tab];
}

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const QUICK_PANEL_STRINGS = {
  statusLoading: { en: "Connecting…", "zh-CN": "正在连接…", "zh-TW": "正在連線…" },
  statusRunning: { en: "Running", "zh-CN": "运行中", "zh-TW": "執行中" },
  statusOffline: { en: "Offline", "zh-CN": "离线", "zh-TW": "離線" },
  statusLocked: { en: "Locked", "zh-CN": "已锁定", "zh-TW": "已鎖定" },
  tab_overview: { en: "Overview", "zh-CN": "概览", "zh-TW": "概覽" },
  tab_quota: { en: "Quota", "zh-CN": "额度", "zh-TW": "額度" },
  tab_usage: { en: "Usage", "zh-CN": "用量", "zh-TW": "用量" },
  tab_routing: { en: "Routing", "zh-CN": "路由", "zh-TW": "路由" },
  tabListLabel: { en: "Quick panel sections", "zh-CN": "快捷面板页面", "zh-TW": "快捷面板頁面" },
  openMain: { en: "Open Orlaya", "zh-CN": "打开 Orlaya", "zh-TW": "開啟 Orlaya" },
  openSettings: {
    en: "Open settings in the main window",
    "zh-CN": "打开主窗口设置",
    "zh-TW": "開啟主視窗設定",
  },
  refresh: { en: "Refresh", "zh-CN": "刷新", "zh-TW": "重新整理" },
  hidePanel: { en: "Hide quick panel", "zh-CN": "收起快捷面板", "zh-TW": "收起快捷面板" },
  emptyTitle: { en: "No data yet", "zh-CN": "暂无数据", "zh-TW": "暫無資料" },
  emptyBody: {
    en: "New records will appear here",
    "zh-CN": "有新记录后会在这里显示",
    "zh-TW": "有新記錄後會在這裡顯示",
  },
  offlineTitle: { en: "Gateway offline", "zh-CN": "网关离线", "zh-TW": "閘道離線" },
  offlineBody: {
    en: "Check that the Orlaya gateway is running",
    "zh-CN": "请检查网关运行状态",
    "zh-TW": "請檢查閘道運作狀態",
  },
  offlineAction: { en: "Open Orlaya", "zh-CN": "打开 Orlaya", "zh-TW": "開啟 Orlaya" },
  lockedTitle: { en: "Session expired", "zh-CN": "登录已过期", "zh-TW": "登入已過期" },
  lockedBody: {
    en: "Sign in again from the main window",
    "zh-CN": "请前往主窗口重新登录",
    "zh-TW": "請前往主視窗重新登入",
  },
  lockedAction: {
    en: "Sign in from the main window",
    "zh-CN": "前往主窗口登录",
    "zh-TW": "前往主視窗登入",
  },
  listeningOn: {
    en: "Listening on 127.0.0.1:{port}",
    "zh-CN": "正在监听 127.0.0.1:{port}",
    "zh-TW": "正在監聽 127.0.0.1:{port}",
  },
  pageLabel: { en: "Quick panel", "zh-CN": "快捷面板", "zh-TW": "快捷面板" },
} satisfies Record<string, Entry>;

export type QuickPanelStringKey = keyof typeof QUICK_PANEL_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up a quick panel string and fill its named placeholders.
 *
 * @param locale The active UI locale; unsupported values fall back to English
 * @param key The string key from QUICK_PANEL_STRINGS
 * @param vars Optional placeholder values keyed by name
 * @return The localized text
 */
export function quickPanelText(
  locale: string,
  key: QuickPanelStringKey,
  vars?: Record<string, string | number>,
): string {
  const entry: Entry = QUICK_PANEL_STRINGS[key];
  let text = entry[localeOf(locale)] || entry.en;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
