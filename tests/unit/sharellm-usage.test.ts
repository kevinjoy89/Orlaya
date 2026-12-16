import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../engine/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../engine/utils/proxyFetch.js";
import { getUsageForProvider } from "../../engine/services/usage.js";
import { DefaultExecutor } from "../../engine/executors/default.js";
import {
  AI_PROVIDERS,
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("sharellm registry & flags", () => {
  it("is registered with ShareLLM display name and usage flags", () => {
    expect(AI_PROVIDERS.sharellm?.name).toBe("ShareLLM");
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("sharellm");
    expect(USAGE_APIKEY_PROVIDERS).toContain("sharellm");
  });
});

describe("getUsageForProvider(sharellm)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns credentials hint when accessToken is missing", async () => {
    const usage = await getUsageForProvider({
      provider: "sharellm",
      apiKey: "sk-model-key",
      providerSpecificData: {},
    });
    expect(usage.noteType).toBe("credentials");
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("fetches /api/user/self and parses CNY/USD balance", async () => {
    (proxyAwareFetch as any).mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          id: 1234,
          currency: "cny",
          quota: 7300000,
          balance: 14.6,
          balance_currency: "cny",
          used_quota: 1520000,
        },
      }),
    );

    const usage = await getUsageForProvider({
      provider: "sharellm",
      apiKey: "sk-model-key",
      providerSpecificData: { accessToken: "access-123" },
    });

    expect(usage.plan).toBe("ShareLLM");
    expect(usage.quotas["Balance (CNY)"]).toEqual({
      used: 0,
      total: 14.6,
      remaining: 14.6,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: false,
      isCreditBalance: true,
      currency: "CNY",
    });
  });
});

describe("DefaultExecutor client identity header forwarding", () => {
  it("forwards safe client headers like User-Agent for sharellm and compatible providers", () => {
    for (const provider of ["sharellm", "openai-compatible-sharellm"]) {
      const executor = new DefaultExecutor(provider);
      const headers = executor.buildHeaders(
        {
          apiKey: "sk-test",
          rawHeaders: {
            "user-agent": "pi-coding-agent/1.2.3",
            "x-title": "Pi",
            cookie: "session=secret",
            host: "127.0.0.1:20128",
          },
        },
        true,
        "https://sharellm.net/v1/chat/completions",
        "deepseek-v4.1-flash",
      );

      expect(headers["User-Agent"]).toBe("pi-coding-agent/1.2.3");
      expect(headers["X-Title"]).toBe("Pi");
      expect(headers.cookie).toBeUndefined();
      expect(headers.host).toBeUndefined();
    }
  });
});
