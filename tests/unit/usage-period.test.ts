import { describe, it, expect } from "vitest";
import { normalizeUsagePeriod, resolvePeriod } from "../../src/lib/usagePeriod";

// 固定时刻：2026-11-08（周日）本地 10:00，便于断言自然周期边界
const NOW = new Date(2026, 10, 8, 10, 0, 0, 0).getTime();

describe("resolvePeriod — 自然周期", () => {
  it("day 从今日 0 点起，按小时分 24 桶", () => {
    const r = resolvePeriod("day", "calendar", NOW);
    expect(r.startMs).toBe(new Date(2026, 10, 8, 0, 0, 0, 0).getTime());
    expect(r.startDateKey).toBe("2026-11-08");
    expect(r.bucketKind).toBe("hour");
    expect(r.bucketCount).toBe(24);
  });

  it("week 从本周一起，按天分桶", () => {
    const r = resolvePeriod("week", "calendar", NOW);
    // 2026-11-08 是周日，本周一为 2026-11-02
    expect(new Date(r.startMs).getDay()).toBe(1);
    expect(r.startDateKey).toBe("2026-11-02");
    expect(r.bucketKind).toBe("day");
    expect(r.bucketCount).toBe(7);
  });

  it("month 从本月 1 日起", () => {
    const r = resolvePeriod("month", "calendar", NOW);
    expect(r.startDateKey).toBe("2026-11-01");
    expect(r.bucketCount).toBe(8);
  });

  it("year 从今年 1 月 1 日起", () => {
    const r = resolvePeriod("year", "calendar", NOW);
    expect(r.startDateKey).toBe("2026-01-01");
    // 2026 年非闰年，11-08 是第 312 天
    expect(r.bucketCount).toBe(312);
  });
});

describe("resolvePeriod — 滑动窗口", () => {
  it("day 为过去 24 小时", () => {
    const r = resolvePeriod("day", "rolling", NOW);
    expect(r.startMs).toBe(NOW - 86400000);
    expect(r.bucketKind).toBe("hour");
    expect(r.bucketCount).toBe(24);
  });

  it("week 为最近 7 个日历天（含今天）", () => {
    const r = resolvePeriod("week", "rolling", NOW);
    expect(r.startDateKey).toBe("2026-11-02");
    expect(r.bucketCount).toBe(7);
  });

  it("month 为最近 30 个日历天", () => {
    const r = resolvePeriod("month", "rolling", NOW);
    expect(r.startDateKey).toBe("2026-10-10");
    expect(r.bucketCount).toBe(30);
  });

  it("year 为最近 365 个日历天", () => {
    const r = resolvePeriod("year", "rolling", NOW);
    expect(r.startDateKey).toBe("2025-11-09");
    expect(r.bucketCount).toBe(365);
  });
});

describe("resolvePeriod — 全部与周期名规范化", () => {
  it("all 返回 null（由调用方按全量处理）", () => {
    expect(resolvePeriod("all", "calendar", NOW)).toBeNull();
    expect(resolvePeriod("all", "rolling", NOW)).toBeNull();
  });

  it("已下线的旧周期名规范化为 all", () => {
    for (const old of ["today", "24h", "7d", "30d", "60d", ""]) {
      expect(normalizeUsagePeriod(old)).toBe("all");
    }
  });

  it("合法周期名原样返回", () => {
    for (const period of ["day", "week", "month", "year", "all"]) {
      expect(normalizeUsagePeriod(period)).toBe(period);
    }
  });
});
