import { describe, it, expect } from "vitest";

// 这些缓存以 connectionId 为键。连接删除后该 id 不会再被查询，
// 若不清理，每轮「删除+重建」都会在进程内永久留下一份配额与打击历史

const {
  dropAntigravityQuotaState,
  getAntigravityQuotaCache,
  clearAntigravityStrikes,
} = await import("../../src/server/inference/services/antigravityQuota.js");

const CONN = "conn-abc";
const OTHER = "conn-keep";

describe("dropAntigravityQuotaState", () => {
  it("removes the connection's quota entry", () => {
    const cache = getAntigravityQuotaCache();
    cache.set(CONN, { "gemini-2.5-pro": { remainingPercentage: 50 } });

    dropAntigravityQuotaState(CONN);

    expect(cache.has(CONN)).toBe(false);
  });

  it("leaves other connections untouched", () => {
    const cache = getAntigravityQuotaCache();
    cache.set(CONN, { a: { remainingPercentage: 1 } });
    cache.set(OTHER, { b: { remainingPercentage: 2 } });

    dropAntigravityQuotaState(CONN);

    expect(cache.has(OTHER)).toBe(true);
    expect(cache.get(OTHER)).toEqual({ b: { remainingPercentage: 2 } });
    cache.delete(OTHER);
  });

  it("tolerates a missing or empty id", () => {
    expect(() => dropAntigravityQuotaState(undefined)).not.toThrow();
    expect(() => dropAntigravityQuotaState("")).not.toThrow();
  });

  it("is idempotent", () => {
    const cache = getAntigravityQuotaCache();
    cache.set(CONN, { x: { remainingPercentage: 0 } });
    dropAntigravityQuotaState(CONN);
    expect(() => dropAntigravityQuotaState(CONN)).not.toThrow();
    expect(cache.has(CONN)).toBe(false);
  });

  it("does not disturb strike bookkeeping of other connections", () => {
    clearAntigravityStrikes(OTHER, "gemini-2.5-pro");
    const cache = getAntigravityQuotaCache();
    cache.set(OTHER, { "gemini-2.5-pro": { remainingPercentage: 10 } });

    dropAntigravityQuotaState(CONN);

    expect(cache.get(OTHER)).toEqual({ "gemini-2.5-pro": { remainingPercentage: 10 } });
    cache.delete(OTHER);
  });
});
