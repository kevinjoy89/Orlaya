import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQuotaRuntime } from "@/panel/pages/quick-panel/quota/runtime";
import type { QuotaCacheEntry } from "@/panel/pages/quick-panel/quota/sources";
import type { QuotaConnection, QuotaData } from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";

const T0 = Date.parse("2026-12-17T00:00:00.000Z");
const FUTURE = "2026-12-17T05:00:00.000Z";
const LEAK = "leaked-value-123";

function providerConnection(id: string, provider: string, extra: Record<string, unknown> = {}): QuotaConnection {
  return {
    id,
    provider,
    authType: "oauth",
    name: "Work Account",
    email: "work@example.org",
    isActive: true,
    ...extra,
  } as QuotaConnection;
}

function claudePayload(sessionPercent: number, extra: Record<string, unknown> = {}) {
  return {
    plan: "Claude Code",
    noteType: "none",
    quotas: {
      "session (5h)": {
        used: 100 - sessionPercent,
        total: 100,
        remaining: sessionPercent,
        remainingPercentage: sessionPercent,
        resetAt: FUTURE,
      },
    },
    ...extra,
  };
}

function codexPayload(sessionPercent: number) {
  return {
    noteType: "none",
    quotas: {
      session: { used: 100 - sessionPercent, total: 100, remaining: sessionPercent, resetAt: FUTURE },
    },
  };
}

function safeCacheEntry(data: Partial<QuotaData>, fetchedAt: number): QuotaCacheEntry {
  return {
    data: {
      quotas: data.quotas || [],
      noteType: data.noteType ?? "none",
      cachedAt: null,
      isCachedSnapshot: false,
    },
    fetchedAt,
    authRequired: false,
  };
}

function normalizedClaudeCache(percent: number): Partial<QuotaData> {
  return {
    quotas: [{
      name: "session (5h)",
      remainingPercentage: percent,
      remaining: percent,
      resetAt: FUTURE,
    }],
    noteType: "none",
  };
}

function normalizedCodexCache(percent: number): Partial<QuotaData> {
  return {
    quotas: [{
      name: "5h",
      remainingPercentage: percent,
      remaining: percent,
      resetAt: FUTURE,
    }],
    noteType: "none",
  };
}

async function flush() {
  for (let i = 0; i < 24; i++) await Promise.resolve();
}

function createHarness(overrides: Record<string, unknown> = {}) {
  const clock = { now: T0 };
  let cache: Record<string, QuotaCacheEntry> = (overrides.initialCache as any) || {};
  const fetchProviderConnections = vi.fn(async () => [
    providerConnection("claude-1", "claude"),
    providerConnection("codex-1", "codex"),
  ]);
  const fetchProviderQuota = vi.fn(async (connection: QuotaConnection) =>
    connection.provider === "claude" ? claudePayload(18) : codexPayload(60),
  );
  const fetchLocalSnapshot = vi.fn(async () => ({ connections: [], quotaData: {} }));
  const readPreferences = vi.fn(async () => ({ maskAccountInfo: true }));
  const readCache = vi.fn(() => cache);
  const writeCache = vi.fn((entries: Record<string, QuotaCacheEntry>) => {
    cache = entries;
  });
  const deps = {
    fetchProviderConnections,
    fetchProviderQuota,
    fetchLocalSnapshot,
    readPreferences,
    readWatchlist: async () => [],
    publishTrayScope: async () => {},
    readCache,
    writeCache,
    now: () => clock.now,
    ...overrides,
  };
  delete (deps as any).initialCache;
  const runtime = createQuotaRuntime(deps as any);
  return {
    runtime,
    clock,
    deps,
    fetchProviderConnections: deps.fetchProviderConnections as any,
    fetchProviderQuota: deps.fetchProviderQuota as any,
    fetchLocalSnapshot: deps.fetchLocalSnapshot as any,
    readPreferences: deps.readPreferences as any,
    readCache: deps.readCache as any,
    writeCache: deps.writeCache as any,
    getCache: () => cache,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("quick panel quota runtime loading", () => {
  it("loads provider accounts and local tools from sanitized sources", async () => {
    const h = createHarness({
      fetchProviderQuota: vi.fn(async (connection: QuotaConnection) => {
        if (connection.provider === "claude") {
          return claudePayload(18, {
            accessToken: LEAK,
            updatedCredentials: { accessToken: LEAK },
            raw: { email: "work@example.org", token: LEAK },
          });
        }
        return { ...codexPayload(60), message: `Bearer ${LEAK}`, raw: { token: LEAK } };
      }),
      fetchLocalSnapshot: vi.fn(async () => ({
        connections: [{
          id: "local-agent-codex",
          provider: "local-agent-codex",
          authType: "local_agent",
          localAgentId: "codex",
        }],
        quotaData: {
          "local-agent-codex": {
            quotas: [{ name: "Weekly", remainingPercentage: 5, resetAt: FUTURE }],
            noteType: "none",
            raw: { email: "local@example.org", accessToken: LEAK },
            message: `Bearer ${LEAK}`,
          },
        },
      })),
    });
    h.runtime.start();
    await flush();

    const state = h.runtime.getState();
    expect(state.loaded).toBe(true);
    expect(state.refreshing).toBe(false);
    expect(state.failed).toBe(false);
    expect(state.throttled).toBe(false);
    expect(state.updatedAt).toBe(T0);
    expect(state.accounts.map((a: any) => [a.id, a.level])).toEqual([
      ["local-agent-codex", "tight"],
      ["claude-1", "attention"],
      ["codex-1", "normal"],
    ]);
    expect(h.fetchProviderConnections).toHaveBeenCalledTimes(1);
    expect(h.fetchProviderQuota).toHaveBeenCalledTimes(2);
    const calledIds = h.fetchProviderQuota.mock.calls.map((call: any[]) => call[0].id);
    expect(calledIds).toEqual(["claude-1", "codex-1"]);
    expect(h.fetchProviderQuota.mock.calls[0][1]).toMatchObject({ force: false });
    expect(h.fetchLocalSnapshot).toHaveBeenCalledTimes(1);
    expect(h.fetchLocalSnapshot.mock.calls[0][0]).toMatchObject({ force: false });
    expect(h.readPreferences).toHaveBeenCalledTimes(1);

    const cache = h.writeCache.mock.calls.at(-1)?.[0] as Record<string, QuotaCacheEntry>;
    expect(Object.keys(cache).sort()).toEqual(["claude-1", "codex-1", "local-agent-codex"]);
    const cacheText = JSON.stringify(cache);
    const stateText = JSON.stringify(state);
    for (const text of [cacheText, stateText]) {
      expect(text).not.toContain(LEAK);
      expect(text).not.toContain("updatedCredentials");
      expect(text).not.toContain("work@example.org");
      expect(text).not.toContain("Bearer");
    }
  });

  it("reuses fresh cached quotas and respects the per-provider auto interval", async () => {
    const h = createHarness({
      initialCache: {
        "claude-1": safeCacheEntry(normalizedClaudeCache(25), T0 - 9 * 60 * 1000),
        "codex-1": safeCacheEntry(normalizedCodexCache(35), T0 - 9 * 60 * 1000),
      },
    });
    h.runtime.start();
    await flush();

    expect(h.fetchProviderQuota).toHaveBeenCalledTimes(1);
    expect(h.fetchProviderQuota.mock.calls[0][0].id).toBe("codex-1");
    const state = h.runtime.getState();
    expect(state.accounts.map((a: any) => [a.id, a.level])).toEqual([
      ["claude-1", "attention"],
      ["codex-1", "normal"],
    ]);
    // The cached account keeps its stored remaining percentage.
    expect(state.accounts[0].windows[0].remainingPercent).toBe(25);
  });

  it("refreshes automatically every five minutes while honoring provider limits", async () => {
    const h = createHarness();
    h.runtime.start();
    await flush();
    expect(h.fetchProviderQuota).toHaveBeenCalledTimes(2);

    h.clock.now += 300000;
    await vi.advanceTimersByTimeAsync(300000);
    await flush();
    // Codex is refreshed again after five minutes; Claude waits for ten.
    expect(h.fetchProviderQuota).toHaveBeenCalledTimes(3);
    expect(h.fetchProviderQuota.mock.calls[2][0].id).toBe("codex-1");
    expect(h.fetchProviderQuota.mock.calls[2][1]).toMatchObject({ force: false });

    h.clock.now += 300000;
    await vi.advanceTimersByTimeAsync(300000);
    await flush();
    expect(h.fetchProviderQuota).toHaveBeenCalledTimes(5);
    const claudeCalls = h.fetchProviderQuota.mock.calls.filter((call: any[]) => call[0].id === "claude-1");
    expect(claudeCalls).toHaveLength(2);
    expect(claudeCalls[1][1]).toMatchObject({ force: false });
    expect(h.fetchProviderQuota.mock.calls.every((call: any[]) => call[1].force === false)).toBe(true);
  });

  it("stops polling when stopped, aborts in-flight queries and ignores late results", async () => {
    const pending: Record<string, { resolve: (value: any) => void; signal?: AbortSignal }> = {};
    const h = createHarness({
      fetchProviderQuota: vi.fn((connection: QuotaConnection, options: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          pending[connection.id] = { resolve, signal: options.signal };
        }),
      ),
    });
    h.runtime.start();
    await flush();
    expect(Object.keys(pending).sort()).toEqual(["claude-1", "codex-1"]);

    h.runtime.stop();
    expect(pending["claude-1"].signal?.aborted).toBe(true);
    expect(pending["codex-1"].signal?.aborted).toBe(true);
    pending["claude-1"].resolve(claudePayload(18));
    pending["codex-1"].resolve(codexPayload(60));
    await flush();
    expect(h.runtime.getState().accounts).toEqual([]);
    expect(h.runtime.getState().loaded).toBe(false);

    const connectionCalls = h.fetchProviderConnections.mock.calls.length;
    h.clock.now += 1000;
    await vi.advanceTimersByTimeAsync(900000);
    await flush();
    expect(h.fetchProviderConnections).toHaveBeenCalledTimes(connectionCalls);

    // Restarting runs once immediately and does not leave duplicate timers behind.
    h.fetchProviderQuota.mockImplementation(async (connection: QuotaConnection) =>
      connection.provider === "claude" ? claudePayload(18) : codexPayload(60),
    );
    h.runtime.start();
    h.runtime.start();
    await flush();
    expect(h.runtime.getState().accounts).toHaveLength(2);
    expect(h.fetchProviderConnections).toHaveBeenCalledTimes(connectionCalls + 1);
    h.clock.now += 300000;
    await vi.advanceTimersByTimeAsync(300000);
    await flush();
    expect(h.fetchProviderConnections).toHaveBeenCalledTimes(connectionCalls + 2);
  });

  it("coalesces manual refreshes and enforces the provider cooldown before forcing", async () => {
    const resolvers: Record<string, (value: any) => void> = {};
    const fetchProviderQuota = vi.fn((connection: QuotaConnection) =>
      new Promise((resolve) => {
        resolvers[connection.id] = resolve;
      }),
    );
    const h = createHarness({ fetchProviderQuota });
    h.runtime.start();
    await flush();
    expect(fetchProviderQuota).toHaveBeenCalledTimes(2);

    const manual = h.runtime.refresh(true);
    const secondManual = h.runtime.refresh(true);
    await flush();
    expect(fetchProviderQuota).toHaveBeenCalledTimes(2);
    resolvers["claude-1"](claudePayload(18));
    resolvers["codex-1"](codexPayload(60));
    await Promise.all([manual, secondManual]);
    await flush();
    expect(h.runtime.getState().loaded).toBe(true);
    h.fetchProviderQuota.mockImplementation(async (connection: QuotaConnection) =>
      connection.provider === "claude" ? claudePayload(18) : codexPayload(60),
    );

    // Within the general 60s cooldown a manual click reuses the cache.
    h.clock.now += 30000;
    await h.runtime.refresh(true);
    await flush();
    expect(fetchProviderQuota).toHaveBeenCalledTimes(2);
    expect(h.runtime.getState().throttled).toBe(true);

    // After 60s codex may force; Claude still respects its 10 minute cooldown.
    h.clock.now += 30000;
    await h.runtime.refresh(true);
    await flush();
    expect(fetchProviderQuota).toHaveBeenCalledTimes(3);
    expect(fetchProviderQuota.mock.calls[2][0].id).toBe("codex-1");
    expect(fetchProviderQuota.mock.calls[2][1]).toMatchObject({ force: true });
    expect(h.runtime.getState().throttled).toBe(true);

    // After the Claude cooldown both may be forced again.
    h.clock.now += 600000;
    await h.runtime.refresh(true);
    await flush();
    const calls = h.fetchProviderQuota.mock.calls;
    expect(calls).toHaveLength(5);
    expect(calls[3][0].id).toBe("claude-1");
    expect(calls[3][1]).toMatchObject({ force: true });
    expect(calls[4][0].id).toBe("codex-1");
    expect(calls[4][1]).toMatchObject({ force: true });
    expect(h.runtime.getState().throttled).toBe(false);
  });

  it("keeps the last known quotas and success time when a refresh fails", async () => {
    const h = createHarness();
    h.runtime.start();
    await flush();
    const before = h.runtime.getState();
    expect(before.updatedAt).toBe(T0);
    expect(before.accounts).toHaveLength(2);

    h.fetchProviderQuota.mockRejectedValue(Object.assign(new Error(`Bearer ${LEAK}`), { status: 429 }));
    h.clock.now += 300000;
    await vi.advanceTimersByTimeAsync(300000);
    await flush();
    const failed = h.runtime.getState();
    expect(failed.failed).toBe(true);
    expect(failed.updatedAt).toBe(T0);
    expect(failed.accounts).toEqual(before.accounts);
    expect(JSON.stringify(failed)).not.toContain(LEAK);

    h.fetchProviderQuota.mockImplementation(async (connection: QuotaConnection) =>
      connection.provider === "claude" ? claudePayload(22) : codexPayload(60),
    );
    h.clock.now += 300000;
    await vi.advanceTimersByTimeAsync(300000);
    await flush();
    const recovered = h.runtime.getState();
    expect(recovered.failed).toBe(false);
    expect(recovered.updatedAt).toBe(T0 + 600000);
    expect(recovered.accounts.find((a: any) => a.id === "claude-1").worstPercent).toBe(22);
  });

  it("marks expired authorization as needs-auth without exposing diagnostics", async () => {
    const h = createHarness({
      fetchProviderQuota: vi.fn(async (connection: QuotaConnection) => {
        if (connection.provider === "claude") {
          throw Object.assign(new Error(`refresh failed for ${LEAK}`), { status: 401 });
        }
        return codexPayload(60);
      }),
    });
    h.runtime.start();
    await flush();
    const state = h.runtime.getState();
    const claude = state.accounts.find((a: any) => a.id === "claude-1");
    expect(claude.authRequired).toBe(true);
    expect(claude.level).toBe("auth");
    expect(claude.windows).toEqual([]);
    expect(state.failed).toBe(false);
    expect(JSON.stringify(state)).not.toContain(LEAK);
    expect(JSON.stringify(h.writeCache.mock.calls.at(-1)?.[0])).not.toContain(LEAK);

    // A stale cached account is also replaced by the needs-auth state.
    const h2 = createHarness({
      initialCache: { "claude-1": safeCacheEntry(normalizedClaudeCache(25), T0 - 600000) },
      fetchProviderQuota: vi.fn(async (connection: QuotaConnection) => {
        if (connection.provider === "claude") {
          throw Object.assign(new Error(LEAK), { status: 401 });
        }
        return codexPayload(60);
      }),
    });
    h2.runtime.start();
    await flush();
    const claude2 = h2.runtime.getState().accounts.find((a: any) => a.id === "claude-1");
    expect(claude2.authRequired).toBe(true);
    expect(claude2.windows).toEqual([]);
  });

  it("loads the masking preference and defaults to masked when unavailable", async () => {
    const h = createHarness({ readPreferences: vi.fn(async () => ({ maskAccountInfo: false })) });
    h.runtime.start();
    await flush();
    expect(h.runtime.getState().maskAccountInfo).toBe(false);
    h.runtime.stop();

    const h2 = createHarness({ readPreferences: vi.fn(async () => { throw new Error("settings offline"); }) });
    h2.runtime.start();
    await flush();
    expect(h2.runtime.getState().loaded).toBe(true);
    expect(h2.runtime.getState().maskAccountInfo).toBe(true);
  });

  it("clears cached data on session lock and stops polling", async () => {
    const h = createHarness();
    h.runtime.start();
    await flush();
    expect(h.runtime.getState().accounts).toHaveLength(2);

    h.runtime.clear();
    const state = h.runtime.getState();
    expect(state.accounts).toEqual([]);
    expect(state.loaded).toBe(false);
    expect(state.updatedAt).toBeNull();
    expect(h.writeCache).toHaveBeenLastCalledWith({});

    const calls = h.fetchProviderConnections.mock.calls.length;
    h.clock.now += 300000;
    await vi.advanceTimersByTimeAsync(900000);
    await flush();
    expect(h.fetchProviderConnections).toHaveBeenCalledTimes(calls);
  });
});
