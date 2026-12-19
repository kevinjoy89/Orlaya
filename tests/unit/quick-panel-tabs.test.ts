import { describe, expect, it } from "vitest";
import {
  quickPanelTabKeyDown,
  type QuickPanelTabKeyResult,
} from "@/panel/pages/quick-panel/tabs";

describe("quick panel tab keyboard model", () => {
  const result = (tab: "overview" | "quota" | "usage" | "routing", key: string) =>
    quickPanelTabKeyDown(tab, key);

  it.each([
    ["overview", "ArrowLeft", "routing"],
    ["routing", "ArrowRight", "overview"],
    ["quota", "ArrowRight", "usage"],
    ["usage", "ArrowLeft", "quota"],
    ["usage", "Home", "overview"],
    ["quota", "End", "routing"],
  ] as const)("moves focus from %s with %s to %s", (tab, key, next) => {
    expect(result(tab, key)).toEqual({ handled: true, tab: next, focus: "tab" });
  });

  it("activates and recovers focus to the current tab on Enter", () => {
    const enter: QuickPanelTabKeyResult = result("quota", "Enter");
    expect(enter).toEqual({ handled: true, tab: "quota", focus: "tab" });
  });

  it("leaves unrelated keys untouched", () => {
    expect(result("overview", "Tab")).toEqual({ handled: false });
  });
});
