import { describe, expect, it } from "vitest";
import {
  LOWEST_REMAINING_UNKNOWN,
  computeLowestRemaining,
  resolveWatchScope,
  selectWatchedItems,
  type WatchlistItem,
} from "@/panel/pages/quick-panel/watchlist/model";

function item(
  id: string,
  options: {
    enabled?: boolean;
    percent?: number | null;
    source?: "provider" | "local";
    level?: WatchlistItem["level"];
  } = {},
): WatchlistItem {
  const enabled = options.enabled !== false;
  const percent = options.percent === undefined ? 50 : options.percent;
  return {
    id,
    enabled,
    quotaCapable: true,
    source: options.source || "provider",
    worstPercent: percent,
    level: options.level || (percent === null ? "unknown" : "normal"),
  };
}

describe("quota watch scope", () => {
  it("watches every enabled quota-capable project when nothing is starred", () => {
    const scope = resolveWatchScope([
      item("a"),
      item("b", { enabled: false }),
      item("c", { percent: null, level: "unknown" }),
    ], []);
    expect(scope.starredActive).toBe(false);
    expect(scope.watched.map((entry) => entry.id)).toEqual(["a", "c"]);
    expect(scope.excluded.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("watches only enabled starred projects when stars exist", () => {
    const items = [
      item("a"),
      item("b"),
      item("c", { enabled: false }),
      item("d"),
    ];
    const scope = resolveWatchScope(items, ["b", "c", "missing"]);
    expect(scope.starredActive).toBe(true);
    expect(scope.watched.map((entry) => entry.id)).toEqual(["b"]);
    // A disabled star is excluded but still reported, so the panel can explain it
    expect(scope.excluded.map((entry) => entry.id)).toEqual(["c"]);
    expect(scope.unknownStars).toEqual(["missing"]);
  });

  it("falls back to the default scope when every star is cleared", () => {
    const items = [item("a"), item("b", { enabled: false })];
    const scope = resolveWatchScope(items, []);
    expect(scope.starredActive).toBe(false);
    expect(scope.watched.map((entry) => entry.id)).toEqual(["a"]);
  });

  it("ignores stars that point at a project which cannot report quota", () => {
    const scope = resolveWatchScope([
      item("a"),
      { ...item("b"), quotaCapable: false },
    ], ["b"]);
    expect(scope.starredActive).toBe(true);
    expect(scope.watched).toEqual([]);
    expect(scope.excluded.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("keeps the quota page showing every project regardless of the watch scope", () => {
    const items = [item("a"), item("b", { enabled: false }), item("c")];
    const scope = resolveWatchScope(items, ["a"]);
    expect(scope.all).toHaveLength(3);
    expect(scope.watched.map((entry) => entry.id)).toEqual(["a"]);
    expect(selectWatchedItems(items, ["a"]).map((entry) => entry.id)).toEqual(["a"]);
  });
});

describe("lowest remaining quota", () => {
  it("takes the smallest known percentage inside the watch scope", () => {
    const lowest = computeLowestRemaining([
      item("a", { percent: 42 }),
      item("b", { percent: 7 }),
      item("c", { percent: null, level: "unknown" }),
    ]);
    expect(lowest.status).toBe("known");
    expect(lowest.percent).toBe(7);
  });

  it("reports unknown instead of zero when no percentage is known", () => {
    const lowest = computeLowestRemaining([
      item("a", { percent: null, level: "unknown" }),
      item("b", { percent: null, level: "unknown" }),
    ]);
    expect(lowest.status).toBe("unknown");
    expect(lowest.percent).toBeNull();
    expect(lowest.percent).not.toBe(0);
    expect(lowest.label).toBe(LOWEST_REMAINING_UNKNOWN);
  });

  it("never widens the scope to find a comparable percentage", () => {
    // Only the unknown star is watched, while other projects have known values
    const items = [
      item("starred", { percent: null, level: "unknown" }),
      item("other", { percent: 3 }),
    ];
    const scope = resolveWatchScope(items, ["starred"]);
    const lowest = computeLowestRemaining(scope.watched);
    expect(lowest.status).toBe("unknown");
    expect(lowest.percent).toBeNull();
    expect(lowest.percent).not.toBe(3);
  });

  it("is unknown for an empty watch scope", () => {
    const lowest = computeLowestRemaining([]);
    expect(lowest.status).toBe("unknown");
    expect(lowest.percent).toBeNull();
    expect(lowest.sampleSize).toBe(0);
  });

  it("counts only comparable projects in the sample size", () => {
    const lowest = computeLowestRemaining([
      item("a", { percent: 0 }),
      item("b", { percent: null, level: "unknown" }),
      item("c", { percent: 100 }),
    ]);
    expect(lowest.status).toBe("known");
    expect(lowest.percent).toBe(0);
    expect(lowest.sampleSize).toBe(2);
  });

  it("treats the tightest window of a multi-window project as its percentage", () => {
    // The caller passes the already-reduced per-project percentage
    const lowest = computeLowestRemaining([
      item("multi", { percent: 12 }),
      item("single", { percent: 40 }),
    ]);
    expect(lowest.percent).toBe(12);
  });
});
