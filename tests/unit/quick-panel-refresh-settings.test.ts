import { describe, it, expect } from "vitest";
import {
  DEFAULT_QUICK_PANEL_REFRESH,
  QUICK_PANEL_REFRESH_INTERVALS,
  normalizeQuickPanelRefreshInterval,
  parseQuickPanelRefreshSettings,
  quickPanelRefreshIntervalMs,
  readQuickPanelRefreshSettings,
  resolveQuickPanelRefreshSettings,
} from "@/panel/pages/quick-panel/refresh/refreshSettings";

describe("quick panel refresh settings defaults", () => {
  it("enables auto refresh every 30 seconds by default", () => {
    expect(DEFAULT_QUICK_PANEL_REFRESH).toEqual({ autoRefresh: true, intervalSeconds: 30 });
    expect(QUICK_PANEL_REFRESH_INTERVALS).toEqual([15, 30, 60]);
    expect(quickPanelRefreshIntervalMs(DEFAULT_QUICK_PANEL_REFRESH)).toBe(30000);
  });

  it("turns polling off when auto refresh is disabled", () => {
    const settings = parseQuickPanelRefreshSettings({ autoRefresh: false, intervalSeconds: 30 });
    expect(settings.autoRefresh).toBe(false);
    expect(quickPanelRefreshIntervalMs(settings)).toBeNull();
  });

  it("keeps the chosen interval while auto refresh is off so re-enabling restores it", () => {
    const settings = parseQuickPanelRefreshSettings({ autoRefresh: false, intervalSeconds: 60 });
    expect(settings).toEqual({ autoRefresh: false, intervalSeconds: 60 });
    expect(quickPanelRefreshIntervalMs({ autoRefresh: true, intervalSeconds: 60 })).toBe(60000);
  });

  it("only accepts 15, 30 and 60 seconds and falls back to 30", () => {
    for (const value of [15, 30, 60]) {
      expect(parseQuickPanelRefreshSettings({ autoRefresh: true, intervalSeconds: value }))
        .toEqual({ autoRefresh: true, intervalSeconds: value });
    }
    for (const value of [0, 5, 45, 120, -30, 30.5, "30", null, undefined, NaN]) {
      expect(
        parseQuickPanelRefreshSettings({ autoRefresh: true, intervalSeconds: value }),
        String(value),
      ).toEqual({ autoRefresh: true, intervalSeconds: 30 });
    }
  });

  it("requires an explicit false to disable auto refresh", () => {
    for (const value of [undefined, null, "false", 0, 1]) {
      expect(parseQuickPanelRefreshSettings({ autoRefresh: value }).autoRefresh, String(value)).toBe(
        true,
      );
    }
    expect(parseQuickPanelRefreshSettings({ autoRefresh: false }).autoRefresh).toBe(false);
  });
});

describe("quick panel refresh settings interval representations", () => {
  it("accepts the numeric gateway value and the string shell value alike", () => {
    expect(normalizeQuickPanelRefreshInterval(15)).toBe(15);
    expect(normalizeQuickPanelRefreshInterval("15")).toBe(15);
    expect(normalizeQuickPanelRefreshInterval(" 60 ")).toBe(60);
    // The desktop shell settings file stores the interval with a unit suffix
    expect(normalizeQuickPanelRefreshInterval("15s")).toBe(15);
    expect(normalizeQuickPanelRefreshInterval("60s")).toBe(60);
    expect(normalizeQuickPanelRefreshInterval("30S")).toBe(30);
    expect(normalizeQuickPanelRefreshInterval("45s")).toBeNull();
    for (const value of ["45", "", "abc", true, {}, [], null, undefined, 45]) {
      expect(normalizeQuickPanelRefreshInterval(value), String(value)).toBeNull();
    }
  });

  it("parses a string interval written by the desktop shell settings file", () => {
    expect(parseQuickPanelRefreshSettings({ intervalSeconds: "60" })).toEqual({
      autoRefresh: true,
      intervalSeconds: 60,
    });
    expect(parseQuickPanelRefreshSettings({ intervalSeconds: "45" })).toEqual({
      autoRefresh: true,
      intervalSeconds: 30,
    });
  });
});

describe("quick panel refresh settings from a settings payload", () => {
  it("reads the stored panel keys and ignores unrelated settings", () => {
    expect(
      readQuickPanelRefreshSettings({
        quickPanelAutoRefresh: false,
        quickPanelRefreshInterval: 15,
        usagePeriodMode: "rolling",
      }),
    ).toEqual({ autoRefresh: false, intervalSeconds: 15 });
    // The shell settings file stores the same keys with a unit suffix
    expect(
      readQuickPanelRefreshSettings({
        quickPanelAutoRefresh: false,
        quickPanelRefreshInterval: "60s",
      }),
    ).toEqual({ autoRefresh: false, intervalSeconds: 60 });
  });

  it("normalizes an unusable payload back to the defaults", () => {
    for (const payload of [null, undefined, "settings", 42, []]) {
      expect(readQuickPanelRefreshSettings(payload), String(payload)).toEqual(
        DEFAULT_QUICK_PANEL_REFRESH,
      );
    }
  });

  it("resolves a partial preference without dropping the other half", () => {
    expect(resolveQuickPanelRefreshSettings({ autoRefresh: false })).toEqual({
      autoRefresh: false,
      intervalSeconds: 30,
    });
    expect(resolveQuickPanelRefreshSettings({ intervalSeconds: 60 })).toEqual({
      autoRefresh: true,
      intervalSeconds: 60,
    });
    expect(resolveQuickPanelRefreshSettings({})).toEqual(DEFAULT_QUICK_PANEL_REFRESH);
  });
});
