import { describe, expect, it, vi } from "vitest";
import {
  QUICK_PANEL_QUOTA_CACHE_KEY,
  mergeQuotaCaches,
  readQuotaCache,
  readSharedQuotaCache,
  sanitizeLocalQuota,
  sanitizeProviderQuota,
  sanitizeQuotaConnection,
  writeQuotaCache,
} from "@/panel/pages/quick-panel/quota/sources";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => (data.has(key) ? (data.get(key) as string) : null),
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    _dump: () => [...data.entries()],
  };
}

describe("quick panel quota source sanitization", () => {
  it("reuses the provider parser and keeps only safe quota fields", () => {
    const safe = sanitizeProviderQuota("codex", {
      plan: "plus",
      noteType: "none",
      message: "raw upstream error with Bearer secret-token-123",
      accessToken: "leaked-secret-one",
      updatedCredentials: { accessToken: "leaked-secret-one" },
      raw: { email: "work@example.org", apiKey: "sk-secret" },
      quotas: {
        session: { used: 40, total: 100, remaining: 60, resetAt: "2026-12-17T05:00:00.000Z" },
        weekly: { used: 70, total: 100, remaining: 30, resetAt: "2026-12-20T00:00:00.000Z" },
      },
    });
    expect(safe.quotas.map((row: any) => [row.name, row.remaining, row.total])).toEqual([
      ["5h", 60, 100],
      ["Weekly", 30, 100],
    ]);
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain("leaked-secret-one");
    expect(serialized).not.toContain("work@example.org");
    expect(serialized).not.toContain("raw upstream error");
    expect(serialized).not.toContain("updatedCredentials");
    expect((safe as any).message).toBeUndefined();
    expect((safe as any).raw).toBeUndefined();
  });

  it("normalizes local agent quota data and rejects extra credential fields", () => {
    const safe = sanitizeLocalQuota({
      quotas: [{
        name: "Weekly",
        remainingPercentage: 5,
        resetAt: "2026-12-18T00:00:00.000Z",
        accessToken: "leaked-secret-two",
      }],
      noteType: "none",
      message: "Bearer local-secret-token",
      raw: { email: "local@example.org", workbuddyAuth: { accessToken: "leaked-secret-two" } },
      cachedAt: "2026-12-17T00:00:00.000Z",
      isCachedSnapshot: true,
    });
    expect(safe.quotas).toHaveLength(1);
    expect(safe.quotas[0].remainingPercentage).toBe(5);
    expect(safe.noteType).toBe("none");
    expect(safe.isCachedSnapshot).toBe(true);
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain("leaked-secret-two");
    expect(serialized).not.toContain("local@example.org");
    expect(serialized).not.toContain("workbuddyAuth");
  });

  it("keeps only allow-listed connection fields", () => {
    const safe = sanitizeQuotaConnection({
      id: "conn-1",
      provider: "claude",
      authType: "oauth",
      name: "Work",
      email: "work@example.org",
      displayName: "Work Account",
      isActive: true,
      accessToken: "secret-access-token",
      refreshToken: "secret-refresh-token",
      apiKey: "sk-secret",
      providerSpecificData: {
        username: "work-user",
        connectionProxyUrl: "http://user:password@proxy.example",
        accessToken: "nested-secret",
      },
    });
    expect(safe).toBeTruthy();
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain("secret-access-token");
    expect(serialized).not.toContain("secret-refresh-token");
    expect(serialized).not.toContain("sk-secret");
    expect(serialized).not.toContain("nested-secret");
    expect(serialized).not.toContain("password@proxy");
    expect((safe as any).providerSpecificData.username).toBe("work-user");
    expect(sanitizeQuotaConnection({ provider: "claude" })).toBeNull();
  });

  it("round-trips only safe quota entries through the quick panel cache", () => {
    const storage = memoryStorage();
    const entries = {
      "conn-1": {
        data: sanitizeProviderQuota("claude", {
          quotas: { "session (5h)": { used: 82, total: 100, remaining: 18, remainingPercentage: 18, resetAt: "2026-12-17T05:00:00.000Z" } },
          noteType: "none",
        }),
        fetchedAt: 1_800_000_000_000,
        authRequired: false,
      },
    };
    writeQuotaCache(entries, storage as any);
    const raw = storage.getItem(QUICK_PANEL_QUOTA_CACHE_KEY) || "";
    expect(raw).not.toContain("accessToken");
    const restored = readQuotaCache(storage as any);
    expect(restored["conn-1"].fetchedAt).toBe(1_800_000_000_000);
    expect(restored["conn-1"].data.quotas[0].remainingPercentage).toBe(18);
    expect(restored["conn-1"].authRequired).toBe(false);
  });

  it("ignores corrupt cache data and unsafe extra entry fields", () => {
    const storage = memoryStorage();
    storage.setItem(QUICK_PANEL_QUOTA_CACHE_KEY, "{not json");
    expect(readQuotaCache(storage as any)).toEqual({});

    storage.setItem(QUICK_PANEL_QUOTA_CACHE_KEY, JSON.stringify({
      "conn-1": {
        data: {
          quotas: [{ name: "session", remainingPercentage: 50, accessToken: "leak", token: "leak" }],
          noteType: "none",
          raw: { secret: "leak" },
        },
        fetchedAt: 10,
        authRequired: false,
        accessToken: "leak",
      },
      bogus: { nope: true },
    }));
    const restored = readQuotaCache(storage as any);
    expect(Object.keys(restored)).toEqual(["conn-1"]);
    expect(JSON.stringify(restored)).not.toContain("leak");
  });
});

describe("reuse of the main-window quota cache", () => {
  it("sanitizes the shared dashboard quota cache and prefers its own newer record", () => {
    const storage = memoryStorage();
    storage.setItem("quotaCacheData", JSON.stringify({
      "conn-1": {
        quotas: [{ name: "session", remainingPercentage: 42, resetAt: "2026-12-17T05:00:00.000Z" }],
        noteType: "none",
        cachedAt: "2026-12-16T23:59:00.000Z",
        raw: { email: "work@example.org", accessToken: "leaked-shared-value" },
      },
      "conn-2": {
        quotas: [{ name: "weekly", remainingPercentage: 25, resetAt: null }],
        noteType: "none",
        cachedAt: "not-a-date",
        raw: { token: "leaked-shared-value" },
      },
    }));
    const previousWindow = (globalThis as any).window;
    (globalThis as any).window = { localStorage: storage };
    try {
      const shared = readSharedQuotaCache();
      expect(Object.keys(shared).sort()).toEqual(["conn-1", "conn-2"]);
      expect(shared["conn-1"].fetchedAt).toBe(Date.parse("2026-12-16T23:59:00.000Z"));
      expect(shared["conn-1"].data.quotas[0].remainingPercentage).toBe(42);
      expect(shared["conn-2"].fetchedAt).toBe(0);
      const text = JSON.stringify(shared);
      expect(text).not.toContain("work@example.org");
      expect(text).not.toContain("leaked-shared-value");

      const own = {
        "conn-1": {
          data: { quotas: [], noteType: "none", cachedAt: null, isCachedSnapshot: false },
          fetchedAt: 1,
          authRequired: false,
        },
      };
      const merged = mergeQuotaCaches(shared, own);
      expect(merged["conn-1"]).toBe(own["conn-1"]);
      expect(merged["conn-2"]).toBe(shared["conn-2"]);
    } finally {
      if (previousWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = previousWindow;
    }
  });
});

describe("quick panel credential helpers", () => {
  it("does not log raw quota payloads", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    sanitizeProviderQuota("claude", { quotas: { session: { remainingPercentage: 50, accessToken: "secret" } } });
    sanitizeLocalQuota({ quotas: [{ name: "x", remainingPercentage: 50, accessToken: "secret" }] });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
