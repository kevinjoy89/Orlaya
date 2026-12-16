import { describe, it, expect } from "vitest";
import {
  CACHE_IDENTITY_ANONYMOUS,
  CACHE_IDENTITY_LOCKED,
  cacheIdentityFromAuthStatus,
  cacheKey,
  createPanelCache,
} from "@/panel/pages/quick-panel/refresh/cache";

describe("quick panel cache identity", () => {
  it("derives one stable identity per signed-in account", () => {
    const first = cacheIdentityFromAuthStatus({
      authenticated: true,
      requireLogin: true,
      displayName: "Wei",
      loginMethod: "Password",
    });
    const same = cacheIdentityFromAuthStatus({
      authenticated: true,
      requireLogin: true,
      displayName: "Wei",
      loginMethod: "Password",
    });
    const other = cacheIdentityFromAuthStatus({
      authenticated: true,
      requireLogin: true,
      displayName: "Someone else",
      loginMethod: "Password",
    });
    expect(first).toBe(same);
    expect(first).not.toBe(other);
    expect(first.startsWith("user:")).toBe(true);
  });

  it("never embeds the account name or email in the identity", () => {
    const identity = cacheIdentityFromAuthStatus({
      authenticated: true,
      displayName: "wei@example.com",
      oidcEmail: "wei@example.com",
      loginMethod: "OIDC",
    });
    expect(identity).not.toContain("wei@example.com");
    expect(identity).not.toContain("Wei");
  });

  it("separates the signed-out and locked identities from any account", () => {
    expect(
      cacheIdentityFromAuthStatus({ authenticated: false, requireLogin: false }),
    ).toBe(CACHE_IDENTITY_ANONYMOUS);
    expect(
      cacheIdentityFromAuthStatus({ authenticated: false, requireLogin: true }),
    ).toBe(CACHE_IDENTITY_LOCKED);
    expect(cacheIdentityFromAuthStatus(null)).toBe(CACHE_IDENTITY_LOCKED);
    expect(
      cacheIdentityFromAuthStatus({ authenticated: false, requireLogin: false }),
    ).not.toBe(
      cacheIdentityFromAuthStatus({ authenticated: false, requireLogin: true }),
    );
  });
});

describe("quick panel cache keys", () => {
  it("reuses one key for the same identity and the same filters", () => {
    const a = cacheKey({ scope: "overview", identity: "user:1", filters: { source: "gateway", period: "day" } });
    const b = cacheKey({ scope: "overview", identity: "user:1", filters: { period: "day", source: "gateway" } });
    expect(a).toBe(b);
  });

  it("separates keys per identity, per scope and per filter value", () => {
    const base = { scope: "overview", identity: "user:1", filters: { source: "gateway" } };
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, identity: "user:2" }));
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, scope: "quota" }));
    expect(cacheKey(base)).not.toBe(
      cacheKey({ ...base, filters: { source: "local" } }),
    );
  });

  it("escapes separators so filter values cannot forge another key", () => {
    const crafted = cacheKey({
      scope: "overview",
      identity: "user:1",
      filters: { source: "gateway|identity=user:2" },
    });
    const victim = cacheKey({ scope: "overview", identity: "user:2", filters: { source: "gateway" } });
    expect(crafted).not.toBe(victim);
  });
});

describe("quick panel panel cache", () => {
  it("stores and reads a value for one key only", () => {
    const cache = createPanelCache<{ tokens: number }>();
    expect(cache.read({ scope: "overview", identity: "user:1", filters: { source: "gateway" } })).toBeNull();
    cache.write({ scope: "overview", identity: "user:1", filters: { source: "gateway" } }, { tokens: 10 }, 1000);
    expect(
      cache.read({ scope: "overview", identity: "user:1", filters: { source: "gateway" } }),
    ).toEqual({ data: { tokens: 10 }, updatedAt: 1000 });
    expect(
      cache.read({ scope: "overview", identity: "user:1", filters: { source: "local" } }),
    ).toBeNull();
  });

  it("keeps the newest value when the same key is written again", () => {
    const cache = createPanelCache<number>();
    const parts = { scope: "overview", identity: "user:1" };
    cache.write(parts, 1, 1000);
    cache.write(parts, 2, 2000);
    expect(cache.read(parts)).toEqual({ data: 2, updatedAt: 2000 });
    expect(cache.size()).toBe(1);
  });

  it("drops every entry of one identity without touching the others", () => {
    const cache = createPanelCache<number>();
    cache.write({ scope: "overview", identity: "user:1", filters: { p: "day" } }, 1, 1000);
    cache.write({ scope: "overview", identity: "user:1", filters: { p: "week" } }, 2, 1000);
    cache.write({ scope: "overview", identity: "user:2", filters: { p: "day" } }, 3, 1000);
    cache.dropIdentity("user:1");
    expect(cache.read({ scope: "overview", identity: "user:1", filters: { p: "day" } })).toBeNull();
    expect(cache.read({ scope: "overview", identity: "user:2", filters: { p: "day" } })).toEqual({
      data: 3,
      updatedAt: 1000,
    });
    expect(cache.size()).toBe(1);
  });

  it("evicts the oldest entry once the limit is exceeded", () => {
    const cache = createPanelCache<number>({ limit: 2 });
    cache.write({ scope: "overview", identity: "user:1", filters: { p: "day" } }, 1, 1000);
    cache.write({ scope: "overview", identity: "user:1", filters: { p: "week" } }, 2, 2000);
    cache.write({ scope: "overview", identity: "user:1", filters: { p: "month" } }, 3, 3000);
    expect(cache.size()).toBe(2);
    expect(cache.read({ scope: "overview", identity: "user:1", filters: { p: "day" } })).toBeNull();
    expect(cache.read({ scope: "overview", identity: "user:1", filters: { p: "month" } })).toEqual({
      data: 3,
      updatedAt: 3000,
    });
  });

  it("clears everything on sign-out", () => {
    const cache = createPanelCache<number>();
    cache.write({ scope: "overview", identity: "user:1" }, 1, 1000);
    cache.clear();
    expect(cache.size()).toBe(0);
    expect(cache.read({ scope: "overview", identity: "user:1" })).toBeNull();
  });
});
