import { describe, expect, it, vi } from "vitest";
import { createQuotaRuntime } from "@/panel/pages/quick-panel/quota/runtime";
import type { QuotaCacheEntry } from "@/panel/pages/quick-panel/quota/sources";
import type { QuotaConnection } from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";

const T0 = Date.parse("2026-12-17T00:00:00.000Z");
const FUTURE = "2026-12-17T05:00:00.000Z";

function connection(id: string, provider = "claude", extra: Record<string, unknown> = {}): QuotaConnection {
  return {
    id,
    provider,
    authType: "oauth",
    name: `Account ${id}`,
    isActive: true,
    ...extra,
  } as QuotaConnection;
}

function payload(percent: number) {
  return {
    noteType: "none",
    quotas: {
      session: { used: 100 - percent, total: 100, remaining: percent, remainingPercentage: percent, resetAt: FUTURE },
    },
  };
}

function cacheEntry(percent: number): QuotaCacheEntry {
  return {
    data: {
      quotas: [{ name: "session", remainingPercentage: percent, remaining: percent, resetAt: FUTURE }],
      noteType: "none",
      cachedAt: null,
      isCachedSnapshot: false,
    },
    fetchedAt: T0,
    authRequired: false,
  };
}

async function flush() {
  for (let i = 0; i < 24; i++) await Promise.resolve();
}

function harness(overrides: Record<string, unknown> = {}) {
  let cache: Record<string, QuotaCacheEntry> = {};
  let stars: string[] = [];
  const deps: Record<string, unknown> = {
    fetchProviderConnections: vi.fn(async () => [connection("a"), connection("b"), connection("c")]),
    fetchProviderQuota: vi.fn(async (conn: QuotaConnection) => {
      if (conn.id === "a") return payload(60);
      if (conn.id === "b") return payload(4);
      return payload(35);
    }),
    publishTrayScope: async () => {},
    fetchLocalSnapshot: vi.fn(async () => ({ connections: [], quotaData: {} })),
    readPreferences: vi.fn(async () => ({ maskAccountInfo: true })),
    readCache: vi.fn(() => cache),
    writeCache: vi.fn((entries: Record<string, QuotaCacheEntry>) => {
      cache = entries;
    }),
    readWatchlist: vi.fn(async () => [...stars]),
    writeWatchlist: vi.fn(async (next: string[]) => {
      stars = [...next];
      return { ok: true, stars: [...next] };
    }),
    now: () => T0,
    ...overrides,
  };
  const runtime = createQuotaRuntime(deps as any);
  return {
    runtime,
    deps,
    getStars: () => stars,
    setStars: (next: string[]) => {
      stars = [...next];
    },
  };
}

describe("quota runtime watch scope", () => {
  it("exposes every project while defaulting the watch scope to all enabled projects", async () => {
    const { runtime } = harness();
    runtime.start();
    await flush();
    const state = runtime.getState();
    expect(state.accounts.map((entry) => entry.id).sort()).toEqual(["a", "b", "c"]);
    expect(state.stars).toEqual([]);
    expect(state.watchScope.starredActive).toBe(false);
    expect(state.watchScope.watched.map((entry) => entry.id).sort()).toEqual(["a", "b", "c"]);
    expect(state.lowest.status).toBe("known");
    expect(state.lowest.percent).toBe(4);
  });

  it("loads persisted stars and narrows the watch scope without dropping quota projects", async () => {
    const { runtime } = harness();
    runtime.start();
    await flush();
    await runtime.toggleStar("a");
    const state = runtime.getState();
    expect(state.stars).toEqual(["a"]);
    expect(state.watchScope.starredActive).toBe(true);
    expect(state.watchScope.watched.map((entry) => entry.id)).toEqual(["a"]);
    expect(state.lowest.percent).toBe(60);
    // The quota page keeps every project even though the scope is narrowed
    expect(state.accounts).toHaveLength(3);
  });

  it("reads stars before the first load so a reopened panel starts in the persisted scope", async () => {
    const h = harness();
    h.setStars(["b"]);
    h.runtime.start();
    await flush();
    expect(h.runtime.getState().stars).toEqual(["b"]);
    expect(h.runtime.getState().lowest.percent).toBe(4);
  });

  it("clears stars back to the default scope", async () => {
    const { runtime, getStars } = harness();
    runtime.start();
    await flush();
    await runtime.toggleStar("a");
    expect(getStars()).toEqual(["a"]);
    await runtime.toggleStar("a");
    expect(getStars()).toEqual([]);
    const state = runtime.getState();
    expect(state.watchScope.starredActive).toBe(false);
    expect(state.watchScope.watched).toHaveLength(3);
  });

  it("keeps the previous stars when the write fails", async () => {
    const { runtime } = harness({
      writeWatchlist: vi.fn(async (next: string[]) => ({ ok: false, stars: next })),
    });
    runtime.start();
    await flush();
    const result = await runtime.toggleStar("a");
    expect(result.ok).toBe(false);
    expect(runtime.getState().stars).toEqual([]);
  });

  it("reports unknown when the watched scope has no comparable percentage", async () => {
    const { runtime } = harness();
    runtime.start();
    await flush();
    await runtime.toggleStar("c");
    const state = runtime.getState();
    expect(state.stars).toEqual(["c"]);
    expect(state.lowest.status).toBe("known");
    expect(state.lowest.percent).toBe(35);
  });

  it("keeps the watch scope after a clear so a locked session shows no data but no wrong scope", async () => {
    const { runtime } = harness();
    runtime.start();
    await flush();
    await runtime.toggleStar("a");
    runtime.clear();
    const state = runtime.getState();
    expect(state.accounts).toEqual([]);
    expect(state.stars).toEqual(["a"]);
    expect(state.watchScope.starredActive).toBe(true);
    expect(state.lowest.status).toBe("unknown");
  });

  it("publishes a watch snapshot so the overview reads quota without querying providers", async () => {
    const writeWatchSnapshot = vi.fn();
    const { runtime } = harness({ writeWatchSnapshot });
    runtime.start();
    await flush();
    expect(writeWatchSnapshot).toHaveBeenCalled();
    const entries = writeWatchSnapshot.mock.calls.at(-1)![0] as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.id).sort()).toEqual(["a", "b", "c"]);
    const b = entries.find((entry) => entry.id === "b")!;
    expect(b.worstPercent).toBe(4);
    expect(b.level).toBe("tight");
    expect(b.providerLabel).toBeTruthy();
    expect(b.windowName).toBe("session");
    expect(b.windowResetAt).toBe(FUTURE);
  });

  it("clears the overview snapshot when the session locks", async () => {
    const writeWatchSnapshot = vi.fn();
    const { runtime } = harness({ writeWatchSnapshot });
    runtime.start();
    await flush();
    runtime.clear();
    expect(writeWatchSnapshot.mock.calls.at(-1)![0]).toEqual([]);
  });
});

it("keeps the masked account label on the snapshot and omits it from reminder rows", async () => {
  const writeWatchSnapshot = vi.fn();
  const { runtime } = harness({
    fetchProviderConnections: async () => [connection("b", "claude", { name: "private@example.invalid" })],
    writeWatchSnapshot,
  });
  runtime.start();
  await runtime.refresh();
  runtime.stop();
  const items = writeWatchSnapshot.mock.calls[0][0];
  expect(items[0].accountLabel).toBe("p***@example.invalid");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { QuotaReminders } = await import("@/panel/pages/quick-panel/watchlist/QuotaReminders");
  const html = renderToStaticMarkup(createElement(QuotaReminders, { items, locale: "en", stars: [] }));
  expect(html).not.toContain("private@example.invalid");
  expect(html).not.toContain("p***@example.invalid");
  expect(html).toContain("session");
  expect(html).toContain("4%");
});

it("does not republish a signed-out account after a delayed star write", async () => {
  const writeWatchSnapshot = vi.fn();
  const pending = Promise.withResolvers<{ ok: boolean; stars: string[] }>();
  const { runtime } = harness({ writeWatchSnapshot, writeWatchlist: () => pending.promise });
  runtime.start();
  await runtime.refresh();
  const write = runtime.toggleStar("a");
  await flush();
  runtime.clear();
  writeWatchSnapshot.mockClear();
  pending.resolve({ ok: true, stars: ["a"] });
  await write;
  expect(writeWatchSnapshot).not.toHaveBeenCalled();
  expect(runtime.getState().stars).toEqual([]);
});

it("removes both obsolete snapshots without touching unrelated preferences", async () => {
  const { clearQuickPanelQuotaCache } = await import("@/panel/pages/quick-panel/quota/runtime");
  const removeItem = vi.fn();
  vi.stubGlobal("window", { localStorage: { removeItem } });
  try {
    clearQuickPanelQuotaCache();
    expect(removeItem.mock.calls).toEqual([
      ["orlaya.quickPanel.quotaCache.v1"],
      ["orlaya.quickPanel.watchSnapshot.v1"],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps both changes when two different stars are toggled together", async () => {
  const h = harness();
  h.runtime.start();
  await h.runtime.refresh();
  await Promise.all([h.runtime.toggleStar("a"), h.runtime.toggleStar("b")]);
  h.runtime.stop();
  expect(h.getStars()).toEqual(["a", "b"]);
  expect(h.runtime.getState().stars).toEqual(["a", "b"]);
});

it("does not let a late preference read undo a completed star change", async () => {
  const pending = Promise.withResolvers<string[]>();
  const readWatchlist = vi.fn().mockResolvedValueOnce(["a"]).mockReturnValue(pending.promise);
  const { runtime } = harness({ readWatchlist });
  runtime.start();
  await runtime.refresh();
  const refresh = runtime.refresh();
  await flush();
  await runtime.toggleStar("b");
  pending.resolve(["a"]);
  await refresh;
  runtime.stop();
  expect(runtime.getState().stars).toEqual(["a", "b"]);
});

it("keeps the last known scope on read failure and suppresses unverified initial reminders", async () => {
  const readWatchlist = vi.fn().mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(["a"]).mockRejectedValueOnce(new Error("offline"));
  const writeWatchSnapshot = vi.fn();
  const { runtime } = harness({ readWatchlist, writeWatchSnapshot });
  runtime.start();
  await runtime.refresh();
  expect(runtime.getState().watchScope.watched).toEqual([]);
  expect(runtime.getState().accounts).toHaveLength(3);
  expect(writeWatchSnapshot).not.toHaveBeenCalled();
  expect((await runtime.toggleStar("b")).ok).toBe(false);
  await runtime.refresh();
  await runtime.refresh();
  runtime.stop();
  expect(runtime.getState().stars).toEqual(["a"]);
  expect(runtime.getState().watchScope.watched.map(item => item.id)).toEqual(["a"]);
});
