import { describe, it, expect, vi } from "vitest";
import {
  ROUTING_STRINGS,
  routingPeriodLabel,
  routingText,
} from "@/panel/pages/quick-panel/routingStrings";
import {
  copyRoutingAddress,
  formatDuration,
  formatRelativeTime,
  formatSuccessRate,
  formatTokenCount,
} from "@/panel/pages/quick-panel/routingFormat";

const LOCALES = ["en", "zh-CN", "zh-TW"] as const;

describe("routing strings", () => {
  it("has a non-empty translation for every key in all three locales", () => {
    for (const [key, entry] of Object.entries(ROUTING_STRINGS)) {
      for (const locale of LOCALES) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
  });

  it("localizes routing labels and interpolates counts", () => {
    expect(routingText("en", "recentTitle")).toBe("Recent requests");
    expect(routingText("zh-CN", "recentTitle")).toBe("最近请求");
    expect(routingText("zh-TW", "recentTitle")).toBe("最近請求");
    expect(routingText("en", "failures", { count: 3 })).toBe("3 failed");
    expect(routingText("zh-CN", "failures", { count: 3 })).toBe("失败 3 次");
    expect(routingText("zh-TW", "failures", { count: 3 })).toBe("失敗 3 次");
    expect(routingText("fr" as any, "inFlight")).toBe("In progress");
  });

  it("names calendar and rolling statistics periods explicitly", () => {
    expect(routingPeriodLabel("en", "day", "calendar")).toBe("Today");
    expect(routingPeriodLabel("en", "day", "rolling")).toBe("Last 24 hours");
    expect(routingPeriodLabel("en", "week", "calendar")).toBe("This week");
    expect(routingPeriodLabel("en", "week", "rolling")).toBe("Last 7 days");
    expect(routingPeriodLabel("zh-CN", "month", "calendar")).toBe("本月");
    expect(routingPeriodLabel("zh-CN", "month", "rolling")).toBe("过去 30 天");
    expect(routingPeriodLabel("zh-TW", "year", "calendar")).toBe("今年");
    expect(routingPeriodLabel("en", "all", "rolling")).toBe("All time");
  });
});

describe("routing formatting", () => {
  it("formats success rate with an explicit unknown value", () => {
    expect(formatSuccessRate(null)).toBe("—");
    expect(formatSuccessRate(0)).toBe("0%");
    expect(formatSuccessRate(1)).toBe("100%");
    expect(formatSuccessRate(0.9987)).toBe("99.87%");
    expect(formatSuccessRate(2 / 3)).toBe("66.67%");
    expect(formatSuccessRate(Number.NaN)).toBe("—");
  });

  it("formats durations in ms, seconds and minutes", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(320)).toBe("320ms");
    expect(formatDuration(3470)).toBe("3.47s");
    expect(formatDuration(65_000)).toBe("1m 5s");
  });

  it("formats token counts with the shared compact-number rule", () => {
    expect(formatTokenCount(0)).toBe("0 Token");
    expect(formatTokenCount(120)).toBe("120 Token");
    expect(formatTokenCount(8200)).toBe("8.2K Token");
    expect(formatTokenCount(-5)).toBe("0 Token");
  });

  it("formats relative ages in the active locale", () => {
    const now = 1_700_000_000_000;
    const iso = (offsetMs: number) => new Date(now - offsetMs).toISOString();
    expect(formatRelativeTime(iso(1_000), now, "en")).toBe("just now");
    expect(formatRelativeTime(iso(12_000), now, "en")).toBe("12s ago");
    expect(formatRelativeTime(iso(12_000), now, "zh-CN")).toBe("12 秒前");
    expect(formatRelativeTime(iso(12_000), now, "zh-TW")).toBe("12 秒前");
    expect(formatRelativeTime(iso(120_000), now, "en")).toBe("2m ago");
    expect(formatRelativeTime(iso(3 * 3_600_000), now, "en")).toBe("3h ago");
    expect(formatRelativeTime(iso(2 * 86_400_000), now, "en")).toBe("2d ago");
    expect(formatRelativeTime("not-a-date", now, "en")).toBe("");
  });
});

describe("copy routing address", () => {
  it("copies only the sanitized API address, never a key or credentials", async () => {
    const written: string[] = [];
    const ok = await copyRoutingAddress("http://127.0.0.1:20128/v1?key=sk-secret#frag", {
      clipboard: { writeText: async (text: string) => { written.push(text); } },
    } as any);
    expect(ok).toBe(true);
    expect(written).toEqual(["http://127.0.0.1:20128/v1"]);
    expect(written.join("")).not.toContain("sk-secret");
    expect(written.join("")).not.toContain("#frag");
  });

  it("rejects relative URLs and embedded credentials without touching the clipboard", async () => {
    const writeText = vi.fn(async () => {});
    expect(await copyRoutingAddress("/v1", { clipboard: { writeText } } as any)).toBe(false);
    expect(await copyRoutingAddress("javascript:alert(1)", { clipboard: { writeText } } as any)).toBe(false);
    expect(await copyRoutingAddress("http://user:pass@127.0.0.1:20128/v1", { clipboard: { writeText } } as any)).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports failure when the clipboard rejects instead of throwing", async () => {
    const ok = await copyRoutingAddress("http://127.0.0.1:20128/v1", {
      clipboard: { writeText: async () => { throw new Error("denied"); } },
    } as any);
    expect(ok).toBe(false);
  });
});
