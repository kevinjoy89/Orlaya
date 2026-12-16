/**
 * 用量统计的周期口径换算
 *
 * 两套口径：
 * - 自然周期（calendar）：今日 / 本周一至今 / 本月 1 日至今 / 今年 1 月 1 日至今
 * - 滑动窗口（rolling）：过去 24 小时 / 过去 7 天 / 过去 30 天 / 过去 365 天
 *
 * 「全部」不受口径影响，由调用方按全量处理；统计口径参数存在网关 settings 表，
 * 面板与托盘共用同一份换算结果，避免前后端两套逻辑漂移
 */
import { getSettings } from "./db/repos/settingsRepo.js";

/** 周期口径：自然周期 / 滑动窗口 */
export type PeriodMode = "calendar" | "rolling";

/** 统计周期名 */
export type UsagePeriod = "day" | "week" | "month" | "year" | "all";

/** 一个周期的换算结果 */
export interface PeriodRange {
  /** 起始时间戳（毫秒，本地时区） */
  startMs: number;
  /** 结束时间戳（毫秒） */
  endMs: number;
  /** 起始本地日期 YYYY-MM-DD（用于 usageDaily 的 dateKey 比较） */
  startDateKey: string;
  /** 图表分桶粒度：日内按小时，跨天按天 */
  bucketKind: "hour" | "day";
  /** 图表桶数量（跨天时同时是天数，含今天） */
  bucketCount: number;
}

const DAY_MS = 86400000;

// 合法周期名，API 路由与前端常量共用这一份
export const USAGE_PERIODS: UsagePeriod[] = ["day", "week", "month", "year", "all"];

/**
 * 规范化周期名：非法值（含已下线的 today/24h/7d/30d/60d）按「全部」处理
 *
 * API 层已拒绝非法周期，这里防御内部直接调用（测试/脚本）传入旧值
 *
 * @param period 任意周期名
 * @returns 合法的周期名
 */
export function normalizeUsagePeriod(period: string): UsagePeriod {
  return USAGE_PERIODS.includes(period as UsagePeriod) ? (period as UsagePeriod) : "all";
}

/** 取某时刻的本地 0 点时间戳 */
function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 按本地日历加减天数
 *
 * DST 切换日的本地日长是 23/25 小时，用毫秒加减会落到 23:00 或 01:00，
 * 分桶与 dateKey 随之偏一天；setDate 走日历语义，不受此影响。
 * @param ts 基准时间戳
 * @param days 天数（可为负）
 * @returns 结果时间戳
 */
function addDaysLocal(ts: number, days: number): number {
  const d = new Date(ts);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

/** 取某时刻的本地日期键 YYYY-MM-DD */
function dateKeyOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 读取当前配置的周期口径（非法值回落自然周期）
 *
 * @returns 当前口径
 */
export async function getPeriodMode(): Promise<PeriodMode> {
  try {
    const settings = await getSettings();
    return settings?.usagePeriodMode === "rolling" ? "rolling" : "calendar";
  } catch {
    return "calendar";
  }
}

/**
 * 把一个周期名换算成起止时间与图表分桶参数
 *
 * @param period 周期名
 * @param mode 周期口径
 * @param now 当前时间戳（毫秒，测试可注入）
 * @returns 周期换算结果；period 为 all 时返回 null（由调用方按全量处理）
 */
export function resolvePeriod(
  period: UsagePeriod | string,
  mode: PeriodMode,
  now: number = Date.now(),
): PeriodRange | null {
  if (period === "all") return null;

  const endMs = now;
  const dayStart = startOfDay(now);

  // 「日」：自然周期为今日 0 点起，滑动窗口为过去 24 小时
  if (period === "day") {
    const startMs = mode === "rolling" ? now - DAY_MS : dayStart;
    return { startMs, endMs, startDateKey: dateKeyOf(startMs), bucketKind: "hour", bucketCount: 24 };
  }

  // 滑动窗口：最近 N 个日历天（含今天）
  if (mode === "rolling") {
    const days = period === "week" ? 7 : period === "month" ? 30 : 365;
    const startMs = addDaysLocal(dayStart, -(days - 1));
    return { startMs, endMs, startDateKey: dateKeyOf(startMs), bucketKind: "day", bucketCount: days };
  }

  const d = new Date(now);

  // 自然周期：本周一至今（周一为一周起点）
  if (period === "week") {
    const mondayOffset = (d.getDay() + 6) % 7;
    const startMs = addDaysLocal(dayStart, -mondayOffset);
    return { startMs, endMs, startDateKey: dateKeyOf(startMs), bucketKind: "day", bucketCount: mondayOffset + 1 };
  }

  // 自然周期：本月 1 日至今
  if (period === "month") {
    const startMs = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    return { startMs, endMs, startDateKey: dateKeyOf(startMs), bucketKind: "day", bucketCount: d.getDate() };
  }

  // 自然周期：今年 1 月 1 日至今
  const startMs = new Date(d.getFullYear(), 0, 1).getTime();
  // round 吸收 DST 那天 ±1 小时的偏差（floor 在 23 小时的日子会少算一天）
  const days = Math.round((dayStart - startMs) / DAY_MS) + 1;
  return { startMs, endMs, startDateKey: dateKeyOf(startMs), bucketKind: "day", bucketCount: days };
}

/**
 * 把请求查询参数换算成查询时间窗
 *
 * 显式 startDate/endDate 优先；否则按 period 与当前口径换算。每个 route 都照抄
 * 一份会在两处口径漂移，所以统一放在这里。
 * @param searchParams 请求查询参数
 * @returns 时间窗与图表分桶口径（「全部」无固定窗口，只给按日分桶）
 */
export async function resolveWindowFromParams(searchParams: URLSearchParams): Promise<{
  startDate?: string;
  endDate?: string;
  bucketKind?: "hour" | "day";
  bucketCount?: number;
}> {
  const startDate = searchParams.get("startDate") || undefined;
  const endDate = searchParams.get("endDate") || undefined;
  const period = searchParams.get("period") || undefined;
  if (startDate || endDate || !period) return { startDate, endDate };
  const range = resolvePeriod(period, await getPeriodMode());
  if (!range) return { bucketKind: "day" };
  return {
    startDate: new Date(range.startMs).toISOString(),
    endDate: new Date(range.endMs).toISOString(),
    bucketKind: range.bucketKind,
    bucketCount: range.bucketCount,
  };
}
