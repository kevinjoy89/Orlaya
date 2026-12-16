/**
 * Ensure quota-only browser-imported accounts never enter chat inference routing
 * until a real API key is configured on the connection
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getSettings: vi.fn(async () => ({ fallbackStrategy: "fill-first" })),
  getProxyPools: vi.fn(async () => []),
  updateProviderConnection: vi.fn(async () => ({})),
  validateApiKey: vi.fn(async () => true),
  resolveConnectionProxyConfig: vi.fn(async () => ({
    connectionProxyEnabled: false,
    connectionProxyUrl: "",
    connectionNoProxy: "",
    proxyPoolId: null,
    vercelRelayUrl: "",
    strictProxy: false,
  })),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  getSettings: mocks.getSettings,
  getProxyPools: mocks.getProxyPools,
  updateProviderConnection: mocks.updateProviderConnection,
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(() => null),
}));

vi.mock("@/server/inference/services/antigravityQuota.js", () => ({
  getAntigravityQuotaCache: vi.fn(() => null),
  getAntigravityModelQuota: vi.fn(() => null),
}));

describe("XingchiAPI quota-only credential isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips quota-only browser accounts without an API key during inference selection", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "conn-quota-only",
        provider: "xingchiapi",
        authType: "apikey",
        apiKey: "",
        name: "Browser Only",
        isActive: true,
        priority: 1,
        providerSpecificData: { accessToken: "jwt-only", quotaOnly: true },
      },
      {
        id: "conn-inference",
        provider: "xingchiapi",
        authType: "apikey",
        apiKey: "sk-real-key",
        name: "Inference Key",
        isActive: true,
        priority: 2,
        providerSpecificData: { accessToken: "jwt-2" },
      },
    ]);

    const { getProviderCredentials } = await import("@/server/inference/services/auth");
    const picked = await getProviderCredentials("xingchiapi");

    expect(picked).not.toBeNull();
    expect(picked?.connectionId).toBe("conn-inference");
    expect(picked?.apiKey).toBe("sk-real-key");
  });

  it("returns null when only quota-only accounts without API keys are present", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "conn-quota-only",
        provider: "xingchiapi",
        authType: "apikey",
        apiKey: "",
        name: "Browser Only",
        isActive: true,
        priority: 1,
        providerSpecificData: { accessToken: "jwt-only", quotaOnly: true },
      },
    ]);

    const { getProviderCredentials } = await import("@/server/inference/services/auth");
    const picked = await getProviderCredentials("xingchiapi");

    expect(picked).toBeNull();
  });

  it("allows the connection once a real API key is added even before quotaOnly flag is cleared", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "conn-upgraded",
        provider: "xingchiapi",
        authType: "apikey",
        apiKey: "sk-added-later",
        name: "Upgraded Account",
        isActive: true,
        priority: 1,
        providerSpecificData: { accessToken: "jwt-only", quotaOnly: true },
      },
    ]);

    const { getProviderCredentials } = await import("@/server/inference/services/auth");
    const picked = await getProviderCredentials("xingchiapi");

    expect(picked?.connectionId).toBe("conn-upgraded");
    expect(picked?.apiKey).toBe("sk-added-later");
  });
});
