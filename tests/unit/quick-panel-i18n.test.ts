import { describe, it, expect } from "vitest";
import {
  QUICK_PANEL_TABS,
  QUICK_PANEL_STRINGS,
  quickPanelText,
} from "@/panel/pages/quick-panel/strings";

const LOCALES = ["en", "zh-CN", "zh-TW"] as const;

describe("quick panel strings", () => {
  it("has a non-empty translation for every key in all three locales", () => {
    for (const [key, entry] of Object.entries(QUICK_PANEL_STRINGS)) {
      for (const locale of LOCALES) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
  });

  it("renders each tab in Simplified Chinese, Traditional Chinese and English", () => {
    expect(QUICK_PANEL_TABS.map((tab) => quickPanelText("en", `tab_${tab}`))).toEqual([
      "Overview",
      "Quota",
      "Usage",
      "Routing",
    ]);
    expect(QUICK_PANEL_TABS.map((tab) => quickPanelText("zh-CN", `tab_${tab}`))).toEqual([
      "概览",
      "额度",
      "用量",
      "路由",
    ]);
    expect(QUICK_PANEL_TABS.map((tab) => quickPanelText("zh-TW", `tab_${tab}`))).toEqual([
      "概覽",
      "額度",
      "用量",
      "路由",
    ]);
  });

  it("keeps the offline and signed-out guidance localized", () => {
    expect(quickPanelText("en", "offlineTitle")).toBe("Gateway offline");
    expect(quickPanelText("zh-CN", "offlineTitle")).toBe("网关离线");
    expect(quickPanelText("zh-TW", "offlineTitle")).toBe("閘道離線");
    expect(quickPanelText("en", "lockedTitle")).toBe("Session expired");
    expect(quickPanelText("zh-CN", "lockedTitle")).toBe("登录已过期");
    expect(quickPanelText("zh-TW", "lockedTitle")).toBe("登入已過期");
    expect(quickPanelText("zh-CN", "lockedAction")).toContain("主窗口");
    expect(quickPanelText("en", "offlineAction")).toBe("Open Orlaya");
  });

  it("keeps live status announcements localized in all three locales", () => {
    expect(quickPanelText("en", "liveRefreshStatus", { status: "Updating…" })).toBe(
      "Refresh status: Updating…",
    );
    expect(quickPanelText("zh-CN", "liveSessionStatus", { status: "登录已过期" })).toBe(
      "登录状态：登录已过期",
    );
    expect(quickPanelText("zh-TW", "liveUpdatedStatus", { status: "剛剛更新" })).toBe(
      "最近成功更新時間：剛剛更新",
    );
  });

  it("falls back to English for an unknown locale", () => {
    expect(quickPanelText("fr" as any, "statusRunning")).toBe("Running");
  });

  it("interpolates named values without leaving placeholders behind", () => {
    expect(quickPanelText("en", "listeningOn", { port: 20128 })).toBe("Listening on 127.0.0.1:20128");
    expect(quickPanelText("zh-CN", "listeningOn", { port: 20128 })).toContain("127.0.0.1:20128");
  });
});
