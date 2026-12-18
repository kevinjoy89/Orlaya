// Localized copy for the quick panel usage tab. Kept separate from the shell
// strings so the usage feature stays self-contained while sharing locales.
import type { QuickPanelLocale } from "../strings";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const USAGE_STRINGS = {
  compositionLabel: { en: "Token composition", "zh-CN": "Token 构成", "zh-TW": "Token 組成" },
  input: { en: "Input", "zh-CN": "输入", "zh-TW": "輸入" },
  output: { en: "Output", "zh-CN": "输出", "zh-TW": "輸出" },
  cached: { en: "Cached", "zh-CN": "缓存", "zh-TW": "快取" },
  totalTokens: { en: "Total Tokens", "zh-CN": "总 Token", "zh-TW": "總 Token" },
  referenceCost: { en: "Reference cost", "zh-CN": "参考成本", "zh-TW": "參考成本" },
  costUnknown: { en: "No reference price", "zh-CN": "暂无参考价", "zh-TW": "暫無參考價" },
  requests: { en: "requests", "zh-CN": "次请求", "zh-TW": "次請求" },
  records: { en: "records", "zh-CN": "条记录", "zh-TW": "筆記錄" },
  cacheHit: { en: "Cache hit", "zh-CN": "缓存命中", "zh-TW": "快取命中" },
  metricLabel: { en: "Metric", "zh-CN": "指标", "zh-TW": "指標" },
  metric_tokens: { en: "Token", "zh-CN": "Token", "zh-TW": "Token" },
  metric_cost: { en: "Reference cost", "zh-CN": "参考成本", "zh-TW": "參考成本" },
  metric_requests: { en: "Requests", "zh-CN": "请求", "zh-TW": "請求" },
  metric_records: { en: "Records", "zh-CN": "记录", "zh-TW": "記錄" },
  dimensionLabel: { en: "Ranking", "zh-CN": "排行", "zh-TW": "排行" },
  dimension_model: { en: "Model", "zh-CN": "模型", "zh-TW": "模型" },
  dimension_provider: { en: "Provider", "zh-CN": "供应商", "zh-TW": "供應商" },
  dimension_tool: { en: "Tool", "zh-CN": "工具", "zh-TW": "工具" },
  trendTitle: { en: "Trend", "zh-CN": "趋势", "zh-TW": "趨勢" },
  rankingTitle: { en: "Ranking", "zh-CN": "排行", "zh-TW": "排行" },
  rankingEmpty: { en: "No ranking data", "zh-CN": "暂无排行数据", "zh-TW": "暫無排行資料" },
  loading: { en: "Loading usage…", "zh-CN": "正在加载用量…", "zh-TW": "正在載入用量…" },
  emptyTitle: { en: "No usage yet", "zh-CN": "暂无用量数据", "zh-TW": "暫無用量資料" },
  emptyBody: {
    en: "Usage for this source and period will appear here",
    "zh-CN": "该数据源在此周期的用量会显示在这里",
    "zh-TW": "此資料來源在週期的用量會顯示在這裡",
  },
  errorTitle: { en: "Couldn't load usage", "zh-CN": "用量加载失败", "zh-TW": "用量載入失敗" },
  errorBody: {
    en: "Check the gateway connection and try again",
    "zh-CN": "请检查网关连接后重试",
    "zh-TW": "請檢查閘道連線後重試",
  },
  retry: { en: "Retry", "zh-CN": "重试", "zh-TW": "重試" },
  refreshFailed: {
    en: "Refresh failed. Showing the last successful data.",
    "zh-CN": "刷新失败，显示上次成功数据。",
    "zh-TW": "重新整理失敗，顯示上次成功資料。",
  },
  topModelsTitle: { en: "Model ranking", "zh-CN": "模型排行", "zh-TW": "模型排行" },
  viewAll: { en: "View all", "zh-CN": "查看全部", "zh-TW": "查看全部" },
  openAnalytics: { en: "Open Usage Analytics", "zh-CN": "前往用量分析", "zh-TW": "前往用量分析" },
} satisfies Record<string, Entry>;

export type UsageStringKey = keyof typeof USAGE_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up a usage string and fill its named placeholders.
 *
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from USAGE_STRINGS
 * @param vars Optional placeholder values keyed by name
 * @return Localized text
 */
export function usageText(
  locale: string,
  key: UsageStringKey,
  vars?: Record<string, string | number>,
): string {
  const entry: Entry = USAGE_STRINGS[key];
  let text = entry[localeOf(locale)] || entry.en;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
