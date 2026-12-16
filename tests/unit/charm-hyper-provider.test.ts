// Charm Hyper provider registration + Hypercredit quota contract tests.
// Pinned in .ts so the cross-boundary field shape of the balance row
// (gateway usage handler ↔ dashboard balance card) fails loudly if it drifts.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../engine/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../engine/utils/proxyFetch.js";
import REGISTRY from "../../engine/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../engine/providers/index.js";
import { getUsageForProvider } from "../../engine/services/usage.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";
import { parseQuotaData } from "../../src/panel/pages/dashboard/usage/components/ProviderLimits/utils.js";

const CREDITS_URL = "https://hyper.charm.land/v1/credits";

/** Mirror of the balance row exported by usage/charm-hyper.ts; the dashboard renders these fields. */
interface CreditQuotaRow {
  used: number;
  total: number;
  remainingPercentage: number;
  resetAt: null;
  isCreditBalance: true;
  currency: "credits";
  remaining?: number;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const mockedFetch = vi.mocked(proxyAwareFetch);

describe("charm-hyper provider registration", () => {
  const entry = REGISTRY.find((e) => e.id === "charm-hyper");

  it("is registered as an OpenAI-compatible freeTier provider with apikey auth", () => {
    expect(entry).toBeDefined();
    expect(entry!.category).toBe("freeTier");
    expect(entry!.authType).toBe("apikey");
    expect(entry!.authModes).toEqual(["apikey"]);
    expect(entry!.transport.baseUrl).toBe("https://hyper.charm.land/v1/chat/completions");
    expect(entry!.transport.validateUrl).toBe("https://hyper.charm.land/v1/models");
    expect(entry!.alias).toBe("hyper");
    expect(entry!.aliases).toContain("charm-hyper");
    expect(entry!.aliases).toContain("charm");
  });

  it("keeps every registry id unique after adding charm-hyper", () => {
    const ids = REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("builds into the runtime PROVIDERS map with the openai format default", () => {
    expect(PROVIDERS["charm-hyper"]).toBeDefined();
    expect(PROVIDERS["charm-hyper"]!.format).toBe("openai");
    expect(PROVIDERS["charm-hyper"]!.baseUrl).toBe("https://hyper.charm.land/v1/chat/completions");
  });

  it("exposes the live catalog models (Prism routing + open-weight lineup)", () => {
    const ids = (PROVIDER_MODELS.hyper || []).map((m) => m.id);
    expect(ids).toContain("prism");
    expect(ids).toContain("deepseek-v4.1-flash-1017");
    expect(ids).toContain("kimi-k3.1-pro");
    expect(ids).toContain("glm-5.3");
    expect(ids).toContain("muse-spark-open");
    expect(ids.length).toBeGreaterThanOrEqual(18);
  });

  it("enables the apikey quota dashboard", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("charm-hyper");
    expect(USAGE_APIKEY_PROVIDERS).toContain("charm-hyper");
  });
});

describe("getUsageForProvider(charm-hyper)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("GETs /v1/credits with Bearer apiKey", async () => {
    mockedFetch.mockResolvedValueOnce(jsonResponse({ balance: 100 }));

    const usage = await getUsageForProvider({
      provider: "charm-hyper",
      apiKey: "sk-hyper-test",
    });

    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("Charm Hyper");
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const [url, opts] = mockedFetch.mock.calls[0];
    expect(url).toBe(CREDITS_URL);
    expect(opts!.method).toBe("GET");
    expect((opts!.headers as Record<string, string>).Authorization).toBe("Bearer sk-hyper-test");
  });

  it("maps the Hypercredit balance as a credit balance row (no absolute remaining)", async () => {
    mockedFetch.mockResolvedValueOnce(jsonResponse({ balance: 100 }));

    const usage = await getUsageForProvider({
      provider: "charm-hyper",
      apiKey: "sk-hyper-test",
    });

    const row = usage.quotas!["Balance (credits)"] as unknown as CreditQuotaRow;
    expect(row).toMatchObject({
      used: 0,
      total: 100,
      remainingPercentage: 100,
      isCreditBalance: true,
      currency: "credits",
    });
    expect(row.remaining).toBeUndefined();
  });

  it("reports a drained balance at 0%", async () => {
    mockedFetch.mockResolvedValueOnce(jsonResponse({ balance: 0 }));

    const usage = await getUsageForProvider({
      provider: "charm-hyper",
      apiKey: "sk-hyper-test",
    });

    expect(usage.quotas!["Balance (credits)"]).toMatchObject({
      total: 0,
      remainingPercentage: 0,
      isCreditBalance: true,
    });
  });

  it("returns message on missing key / 401 / malformed body", async () => {
    const missing = await getUsageForProvider({ provider: "charm-hyper" });
    expect(missing.message).toMatch(/api key/i);
    expect(mockedFetch).not.toHaveBeenCalled();

    mockedFetch.mockResolvedValueOnce(
      jsonResponse({ error: { message: "invalid api key" } }, 401),
    );
    const auth = await getUsageForProvider({
      provider: "charm-hyper",
      apiKey: "bad",
    });
    expect(auth.message).toMatch(/auth|key|401/i);

    mockedFetch.mockResolvedValueOnce(jsonResponse({ unexpected: true }));
    const malformed = await getUsageForProvider({
      provider: "charm-hyper",
      apiKey: "sk-hyper-test",
    });
    expect(malformed.message).toMatch(/json|balance/i);
  });
});

describe("parseQuotaData(charm-hyper)", () => {
  it("forwards credit-balance fields like deepseek", () => {
    const rows = parseQuotaData("charm-hyper", {
      plan: "Charm Hyper",
      quotas: {
        "Balance (credits)": {
          used: 0,
          total: 100,
          remainingPercentage: 100,
          resetAt: null,
          isCreditBalance: true,
          currency: "credits",
        },
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Balance (credits)",
      used: 0,
      total: 100,
      remainingPercentage: 100,
      isCreditBalance: true,
      currency: "credits",
    });
  });
});
