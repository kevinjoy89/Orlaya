// Localized copy for the quick panel cost sections.
//
// The quick panel has its own small dictionary so the cost feature stays
// independent from the dashboard translation table while sharing the same
// locales. All three locales must stay in sync.
import type { QuickPanelLocale } from "../strings";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const COST_STRINGS = {
  referenceCost: { en: "Reference Cost", "zh-CN": "参考成本", "zh-TW": "參考成本" },
  channelCost: { en: "Channel Cost", "zh-CN": "渠道成本", "zh-TW": "渠道成本" },
  channelDiscount: { en: "Channel Discount", "zh-CN": "渠道折扣", "zh-TW": "渠道折扣" },
  comparable: { en: "Comparable", "zh-CN": "可比较", "zh-TW": "可比對" },
  noReferencePrice: { en: "No reference price", "zh-CN": "暂无参考价", "zh-TW": "暫無參考價" },
  cannotEstimate: { en: "Cannot estimate", "zh-CN": "无法估算", "zh-TW": "無法估算" },
  confirmedFree: { en: "Confirmed free", "zh-CN": "确认免费", "zh-TW": "確認免費" },
  noCostData: { en: "No cost data", "zh-CN": "暂无成本数据", "zh-TW": "暫無成本資料" },
  loading: { en: "Loading cost…", "zh-CN": "正在加载成本…", "zh-TW": "正在載入成本…" },
  errorTitle: { en: "Couldn't load cost", "zh-CN": "成本加载失败", "zh-TW": "成本載入失敗" },
  legacyHint: {
    en: "Recorded before reference pricing",
    "zh-CN": "早于参考计价的记录",
    "zh-TW": "早於參考計價的記錄",
  },
  exchangeRateDate: {
    en: "Exchange rate date",
    "zh-CN": "汇率日期",
    "zh-TW": "匯率日期",
  },
  originalCurrencyHint: {
    en: "No exchange rate for this date; the recorded currency is kept",
    "zh-CN": "该日期缺少汇率，保留原币金额",
    "zh-TW": "該日期缺少匯率，保留原幣金額",
  },
} satisfies Record<string, Entry>;

export type CostStringKey = keyof typeof COST_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from COST_STRINGS
 * @return The localized text
 */
export function costText(locale: string, key: CostStringKey): string {
  const entry: Entry = COST_STRINGS[key];
  return entry[localeOf(locale)] || entry.en;
}
