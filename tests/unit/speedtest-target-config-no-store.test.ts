// The dashboard API hands out credentials on a few paths - the tool
// configurations that embed a gateway key, the speed test target, the key
// reveal. A cached copy of such a response would write those secrets to disk,
// so every dashboard API response has to be marked as not cacheable.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  getApiKeys: vi.fn(),
  getProviderNodes: vi.fn(),
}));

vi.mock("@/models", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
}));

vi.mock("@/lib/db", () => ({
  saveSpeedtestResult: vi.fn(),
  getSpeedtestHistory: vi.fn(),
  getSpeedtestStats: vi.fn(),
  exportSpeedtestHistoryJsonl: vi.fn(),
  clearSpeedtestHistory: vi.fn(),
  getApiKeys: mocks.getApiKeys,
}));

const { GET } = await import("../../src/server/routes/api/speedtest/route.js");

const CONNECTION = {
  id: "c1",
  provider: "openai",
  name: "OpenAI",
  apiKey: "PROVIDER_SECRET",
};

describe("speed test target config", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getProviderConnectionById.mockResolvedValue(CONNECTION);
    mocks.getApiKeys.mockResolvedValue([{ id: "k1", key: "GATEWAY_KEY", isActive: true }]);
  });

  it("is never cacheable", async () => {
    const res = await GET(
      new Request("http://localhost/api/speedtest?action=target-config&connectionId=c1"),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    // The response does carry the credentials the test needs.
    expect(body.gatewayApiKey).toBe("GATEWAY_KEY");
    expect(body.apiKey).toBe("PROVIDER_SECRET");
    // ...so it must not be written to a cache.
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
