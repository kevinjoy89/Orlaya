import { describe, it, expect } from "vitest";
import { filterEnabledConnections } from "@/panel/pages/dashboard/speedtest/connectionUtils";

/**
 * Unit tests for the speedtest connection filtering helper
 *
 * @author Orlaya
 * @since 2026-12-16
 */
describe("speedtest connection utils", () => {
  it("过滤掉显式停用的凭证", () => {
    const result = filterEnabledConnections([
      { id: "a", isActive: true },
      { id: "b", isActive: false },
      { id: "c" },
    ]);

    expect(result.map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("未声明 isActive 的凭证视为启用，避免历史数据被误隐藏", () => {
    const result = filterEnabledConnections([{ id: "legacy" }]);

    expect(result).toHaveLength(1);
  });

  it("对空值与非数组输入返回空数组", () => {
    expect(filterEnabledConnections([])).toEqual([]);
    expect(filterEnabledConnections(null)).toEqual([]);
    expect(filterEnabledConnections(undefined)).toEqual([]);
  });

  it("全部停用时返回空数组", () => {
    const result = filterEnabledConnections([
      { id: "b", isActive: false },
      { id: "d", isActive: false },
    ]);

    expect(result).toEqual([]);
  });
});
