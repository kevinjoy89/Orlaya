import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getCombos: vi.fn(async () => []),
  getCustomModels: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
  getModelCapsOverrides: vi.fn(async () => ({})),
  getDisabledModels: vi.fn(async () => ({})),
  getDeletedModels: vi.fn(async () => ({})),
  isNodeUrlAllowed: vi.fn(async () => true),
  resolveClineModels: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  getCombos: mocks.getCombos,
  getCustomModels: mocks.getCustomModels,
  getModelAliases: mocks.getModelAliases,
  getModelCapsOverrides: mocks.getModelCapsOverrides,
}));

vi.mock("@/lib/db/repos/disabledModelsRepo.js", async (importOriginal) => ({
  ...await importOriginal(),
  getDisabledModels: mocks.getDisabledModels,
  getDeletedModels: mocks.getDeletedModels,
}));

vi.mock("@/server/nodeUrlGuard.js", () => ({
  isNodeUrlAllowed: mocks.isNodeUrlAllowed,
}));

vi.mock("engine/services/clinepassModels.js", async (importOriginal) => ({
  ...await importOriginal(),
  resolveClineModels: mocks.resolveClineModels,
}));

const { buildModelsList, clearModelsFetchCache, GET } = await import(
  "../../src/server/routes/api/v1/models/route.js"
);

function compatibleConn(id: string, prefix: string, baseUrl: string, kind: "openai" | "anthropic" = "openai") {
  return {
    id,
    provider: `${kind}-compatible-chat-${id}`,
    isActive: true,
    apiKey: `sk-test-${id}`,
    providerSpecificData: { prefix, baseUrl },
  };
}

describe("/v1/models dynamic catalog resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearModelsFetchCache();
    mocks.getCombos.mockResolvedValue([]);
    mocks.getCustomModels.mockResolvedValue([]);
    mocks.getModelAliases.mockResolvedValue({});
    mocks.getModelCapsOverrides.mockResolvedValue({});
    mocks.getDisabledModels.mockResolvedValue({});
    mocks.getDeletedModels.mockResolvedValue({});
    mocks.isNodeUrlAllowed.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("caps waiting on stalling compatible providers while keeping fast and custom models", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      compatibleConn("slow-1", "slow1", "https://slow-1.example.com/v1"),
      compatibleConn("slow-2", "slow2", "https://slow-2.example.com/v1"),
      compatibleConn("fast-1", "fast1", "https://fast-1.example.com/v1"),
    ]);
    mocks.getCustomModels.mockResolvedValue([
      { providerAlias: "slow1", id: "custom-slow-model", type: "llm" },
    ]);

    // A stalled upstream is modelled as a promise that stays pending until the
    // test releases it. Asserting on that flag instead of on wall-clock time
    // keeps the check meaningful when the suite runs under heavy load.
    let releaseStalled: (() => void) | null = null;
    let stalledSettled = false;
    const stalledResponse = new Promise<Response>((resolve) => {
      releaseStalled = () => {
        stalledSettled = true;
        resolve(Response.json({ data: [{ id: "too-late-model" }] }));
      };
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("fast-1.example.com")) {
        return Response.json({ data: [{ id: "fast-model" }] });
      }
      return stalledResponse;
    });
    vi.stubGlobal("fetch", fetchMock);

    const list = await buildModelsList(["llm"], {
      request: new Request("http://127.0.0.1:20128/v1/models"),
      dynamicFetchBudgetMs: 60,
    });

    // The budget returned while every stalled upstream was still pending.
    expect(stalledSettled).toBe(false);
    expect(list.map((m) => m.id)).toContain("fast1/fast-model");
    expect(list.map((m) => m.id)).toContain("slow1/custom-slow-model");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Wait for background fetches to finish populating the cache, then verify instant cache hit
    releaseStalled?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fetchMock.mockClear();

    const cachedList = await buildModelsList(["llm"], {
      request: new Request("http://127.0.0.1:20128/v1/models"),
      dynamicFetchBudgetMs: 60,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cachedList.map((m) => m.id)).toContain("slow1/too-late-model");
    expect(cachedList.map((m) => m.id)).toContain("fast1/fast-model");
  });

  it("cools down failing compatible providers with negative caching", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      compatibleConn("down-1", "down1", "https://down.example.com/v1"),
    ]);
    mocks.getCustomModels.mockResolvedValue([
      { providerAlias: "down1", id: "saved-model", type: "llm" },
    ]);

    const fetchMock = vi.fn(async () => new Response("upstream error", { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);

    const req = new Request("http://127.0.0.1:20128/v1/models");
    const first = await buildModelsList(["llm"], { request: req });
    const second = await buildModelsList(["llm"], { request: req });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.filter((m) => m.owned_by === "down1").map((m) => m.id)).toEqual(["down1/saved-model"]);
    expect(second.filter((m) => m.owned_by === "down1").map((m) => m.id)).toEqual(["down1/saved-model"]);
  });

  it("coalesces concurrent cold fetches for the same compatible provider", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      compatibleConn("shared-1", "shared", "https://shared.example.com/v1"),
    ]);

    const fetchMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return Response.json({ data: [{ id: "shared-model" }] });
    });
    vi.stubGlobal("fetch", fetchMock);

    const req = new Request("http://127.0.0.1:20128/v1/models");
    const [a, b] = await Promise.all([
      buildModelsList(["llm"], { request: req }),
      buildModelsList(["llm"], { request: req }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a.map((m) => m.id)).toContain("shared/shared-model");
    expect(b.map((m) => m.id)).toContain("shared/shared-model");
  });

  it("normalizes anthropic-compatible /messages baseUrl to /models without truncation", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      compatibleConn("anth-1", "anth", "https://claude-proxy.example.com/v1/messages", "anthropic"),
    ]);

    const fetchMock = vi.fn(async () => Response.json({ data: [{ id: "claude-sonnet-4" }] }));
    vi.stubGlobal("fetch", fetchMock);

    const list = await buildModelsList(["llm"], {
      request: new Request("http://127.0.0.1:20128/v1/models"),
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://claude-proxy.example.com/v1/models",
      expect.objectContaining({ method: "GET" }),
    );
    expect(list.map((m) => m.id)).toContain("anth/claude-sonnet-4");
  });

  it("enforces isNodeUrlAllowed before reading cached compatible models", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      compatibleConn("lan-1", "lan", "http://172.18.19.204:5500/v1"),
    ]);
    const fetchMock = vi.fn(async () => Response.json({ data: [{ id: "lan-model" }] }));
    vi.stubGlobal("fetch", fetchMock);

    // Local request populates the cache
    mocks.isNodeUrlAllowed.mockResolvedValueOnce(true);
    const localList = await buildModelsList(["llm"], {
      request: new Request("http://127.0.0.1:20128/v1/models"),
    });
    expect(localList.map((m) => m.id)).toContain("lan/lan-model");

    // Remote request disallowed by SSRF guard must not see cached internal models
    mocks.isNodeUrlAllowed.mockResolvedValueOnce(false);
    const remoteList = await buildModelsList(["llm"], {
      request: new Request("https://public.example.com/v1/models"),
    });
    expect(remoteList.map((m) => m.id)).not.toContain("lan/lan-model");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("skips dynamic compatible fetch when internal loop header is present", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      compatibleConn("loop-1", "loop", "https://peer.example.com/v1"),
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await GET(
      new Request("http://127.0.0.1:20128/v1/models", {
        headers: { "x-9r-internal-models-fetch": "1" },
      }),
    );

    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caches and cools down LIVE_MODEL_RESOLVERS failures", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "cline-conn-1",
        provider: "cline",
        isActive: true,
        apiKey: "cline-key",
        providerSpecificData: {},
      },
    ]);
    mocks.resolveClineModels.mockRejectedValue(new Error("network down"));

    const req = new Request("http://127.0.0.1:20128/v1/models");
    await buildModelsList(["llm"], { request: req });
    await buildModelsList(["llm"], { request: req });

    expect(mocks.resolveClineModels).toHaveBeenCalledTimes(1);
  });
});
