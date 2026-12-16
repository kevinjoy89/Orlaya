// Localized copy for the expanded per-request routing trace.
//
// Kept next to the routing strings so the trace block does not widen the shared
// foundation dictionary; all three locales stay in sync and are unit tested.
import type { QuickPanelLocale } from "./strings";
import type { RoutingAttemptOutcome } from "@/shared/quickPanel/routing";

type Entry = { en: string; "zh-CN": string; "zh-TW": string };

export const ROUTING_TRACE_STRINGS = {
  title: { en: "Routing process", "zh-CN": "路由过程", "zh-TW": "路由過程" },
  finalSuccess: { en: "Success", "zh-CN": "成功", "zh-TW": "成功" },
  finalError: { en: "Failed", "zh-CN": "失败", "zh-TW": "失敗" },
  fallbackCount: { en: "{count} fallbacks", "zh-CN": "回退 {count} 次", "zh-TW": "回退 {count} 次" },
  noFallback: { en: "No fallback", "zh-CN": "无回退", "zh-TW": "無回退" },
  totalDuration: { en: "Total", "zh-CN": "总耗时", "zh-TW": "總耗時" },
  availableTokens: { en: "Available Token", "zh-CN": "可用 Token", "zh-TW": "可用 Token" },
  attemptsLabel: { en: "Attempts", "zh-CN": "尝试", "zh-TW": "嘗試" },
  outcomeSuccess: { en: "Success", "zh-CN": "成功", "zh-TW": "成功" },
  outcomeRateLimited: { en: "Rate limited", "zh-CN": "限流", "zh-TW": "限流" },
  outcomeUnavailable: { en: "Unavailable", "zh-CN": "不可用", "zh-TW": "不可用" },
  outcomeError: { en: "Failed", "zh-CN": "失败", "zh-TW": "失敗" },
  outcomeAborted: { en: "Interrupted", "zh-CN": "已中断", "zh-TW": "已中斷" },
  attemptRowLabel: {
    en: "Attempt {index}",
    "zh-CN": "第 {index} 次尝试",
    "zh-TW": "第 {index} 次嘗試",
  },
} satisfies Record<string, Entry>;

export type RoutingTraceStringKey = keyof typeof ROUTING_TRACE_STRINGS;

function localeOf(locale: string): QuickPanelLocale {
  if (locale === "zh-CN" || locale === "zh-TW") return locale;
  return "en";
}

/**
 * Look up a trace string and fill its named placeholders.
 *
 * @param locale Active UI locale; unsupported values fall back to English
 * @param key String key from ROUTING_TRACE_STRINGS
 * @param vars Optional placeholder values keyed by name
 * @return The localized text
 */
export function routingTraceText(
  locale: string,
  key: RoutingTraceStringKey,
  vars?: Record<string, string | number>,
): string {
  const entry: Entry = ROUTING_TRACE_STRINGS[key];
  let text = entry[localeOf(locale)] || entry.en;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

const OUTCOME_KEYS: Record<RoutingAttemptOutcome, RoutingTraceStringKey> = {
  success: "outcomeSuccess",
  rate_limited: "outcomeRateLimited",
  unavailable: "outcomeUnavailable",
  error: "outcomeError",
  aborted: "outcomeAborted",
};

/**
 * Human label for one normalized attempt outcome.
 *
 * @param locale Active UI locale
 * @param outcome Normalized attempt outcome
 * @return The localized outcome label
 */
export function routingAttemptOutcomeLabel(locale: string, outcome: RoutingAttemptOutcome): string {
  return routingTraceText(locale, OUTCOME_KEYS[outcome] ?? "outcomeError");
}
