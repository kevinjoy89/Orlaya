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
  exit: { en: "Exit Orlaya", "zh-CN": "退出 Orlaya", "zh-TW": "退出 Orlaya" },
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
  overviewTotalTokens: { en: "Total Tokens", "zh-CN": "总 Token", "zh-TW": "總 Token" },
  overviewInput: { en: "Input", "zh-CN": "输入", "zh-TW": "輸入" },
  overviewOutput: { en: "Output", "zh-CN": "输出", "zh-TW": "輸出" },
  overviewCached: { en: "Cached", "zh-CN": "缓存", "zh-TW": "快取" },
  overviewPeriodLabel: { en: "Period", "zh-CN": "周期", "zh-TW": "週期" },
  overviewPeriod_day: { en: "Today", "zh-CN": "今天", "zh-TW": "今天" },
  overviewPeriod_week: { en: "This week", "zh-CN": "本周", "zh-TW": "本週" },
  overviewPeriod_month: { en: "This month", "zh-CN": "本月", "zh-TW": "本月" },
  overviewPeriod_year: { en: "This year", "zh-CN": "本年", "zh-TW": "本年" },
  overviewPeriod_all: { en: "All time", "zh-CN": "全部", "zh-TW": "全部" },
  overviewSourceLabel: { en: "Data source", "zh-CN": "数据源", "zh-TW": "資料來源" },
  overviewSource_gateway: { en: "Orlaya", "zh-CN": "Orlaya", "zh-TW": "Orlaya" },
  overviewSource_local: { en: "Local sessions", "zh-CN": "本地会话", "zh-TW": "本機工作階段" },
  overviewRequests: { en: "requests", "zh-CN": "次请求", "zh-TW": "次請求" },
  overviewRecords: { en: "records", "zh-CN": "条记录", "zh-TW": "筆記錄" },
  overviewFailed: { en: "failed", "zh-CN": "次失败", "zh-TW": "次失敗" },
  overviewCacheHit: { en: "Cache hit", "zh-CN": "缓存命中", "zh-TW": "快取命中" },
  overviewLoading: { en: "Loading usage…", "zh-CN": "正在加载用量…", "zh-TW": "正在載入用量…" },
  overviewEmptyTitle: { en: "No usage yet", "zh-CN": "暂无用量数据", "zh-TW": "暫無用量資料" },
  overviewEmptyBody: {
    en: "Usage for this source and period will appear here",
    "zh-CN": "该数据源在此周期的用量会显示在这里",
    "zh-TW": "此資料來源在週期的用量會顯示在這裡",
  },
  overviewErrorTitle: { en: "Couldn't load usage", "zh-CN": "用量加载失败", "zh-TW": "用量載入失敗" },
  overviewErrorBody: {
    en: "Check the gateway connection and try again",
    "zh-CN": "请检查网关连接后重试",
    "zh-TW": "請檢查閘道連線後重試",
  },
  overviewRetry: { en: "Retry", "zh-CN": "重试", "zh-TW": "重試" },
  overviewRefreshFailed: { en: "Refresh failed", "zh-CN": "刷新失败", "zh-TW": "重新整理失敗" },
  openUsageAnalytics: { en: "Open Usage Analytics", "zh-CN": "前往用量分析", "zh-TW": "前往用量分析" },
  updatedJustNow: { en: "Updated just now", "zh-CN": "刚刚更新", "zh-TW": "剛剛更新" },
  updatedSecondsAgo: {
    en: "Updated {seconds}s ago",
    "zh-CN": "{seconds} 秒前更新",
    "zh-TW": "{seconds} 秒前更新",
  },
  updatedMinutesAgo: {
    en: "Updated {minutes}m ago",
    "zh-CN": "{minutes} 分钟前更新",
    "zh-TW": "{minutes} 分鐘前更新",
  },
  updatedHoursAgo: {
    en: "Updated {hours}h ago",
    "zh-CN": "{hours} 小时前更新",
    "zh-TW": "{hours} 小時前更新",
  },
  updatedNever: { en: "Not updated yet", "zh-CN": "尚未更新", "zh-TW": "尚未更新" },
  updating: { en: "Updating…", "zh-CN": "正在更新…", "zh-TW": "正在更新…" },
  refreshFailedShort: { en: "Refresh failed", "zh-CN": "刷新失败", "zh-TW": "重新整理失敗" },
  liveRefreshStatus: {
    en: "Refresh status: {status}",
    "zh-CN": "刷新状态：{status}",
    "zh-TW": "重新整理狀態：{status}",
  },
  liveErrorStatus: {
    en: "Error: {status}",
    "zh-CN": "错误：{status}",
    "zh-TW": "錯誤：{status}",
  },
  liveSessionStatus: {
    en: "Session status: {status}",
    "zh-CN": "登录状态：{status}",
    "zh-TW": "登入狀態：{status}",
  },
  liveUpdatedStatus: {
    en: "Last successful update: {status}",
    "zh-CN": "最近成功更新时间：{status}",
    "zh-TW": "最近成功更新時間：{status}",
  },
  showingLastSuccessful: {
    en: "Showing the last successful data",
    "zh-CN": "显示上次成功的数据",
    "zh-TW": "顯示上次成功的資料",
  },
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
