// StepFun provider registration + Step Plan quota contract tests.
// Pinned in .ts so the cross-boundary field shape of the credit row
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

const USAGE_URL = "https://api.stepfun.com/step_plan/v1/usage";

/** Mirror of the credit row exported by usage/stepfun.ts; the dashboard renders these fields. */
interface CreditQuotaRow {
  used: number;
  total: number;
  remainingPercentage: number;
  resetAt: string | null;
  isCreditBalance: true;
  currency: "credits";
}

// Documented example from the 查询套餐用量 page (Credit values are integer strings).
const PLAN_USAGE_RESPONSE = {
  schema_version: 1,
  observed_at_ms: 1767196800000,
  scope: "personal_account",
  account: { id: "123456789012345678" },
  plan: {
    state: "known",
    family: "token",
    name: "Token-Plus-月付-官方原价",
    subscription: { id: "123456", expires_at_ms: 1769875200000 },
  },
  quota: {
    state: "known",
    allowed: true,
    reason: null,
    windows: [],
    credit_buckets: [
      {
        type: "subscription",
        total: "1600000000",
        remaining: "983000000",
        used_percent: 38.5625,
        resets_at_ms: null,
        expires_at_ms: 1769875200000,
      },
    ],
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const mockedFetch = vi.mocked(proxyAwareFetch);

describe("stepfun provider registration", () => {
  const entry = REGISTRY.find((e) => e.id === "stepfun");

  it("is registered as an OpenAI-compatible apikey provider on the Step Plan channel", () => {
    expect(entry).toBeDefined();
    expect(entry!.category).toBe("apikey");
    expect(entry!.transport.baseUrl).toBe("https://api.stepfun.com/step_plan/v1/chat/completions");
    // The plan usage snapshot doubles as the key validator (no credit spent)
    expect(entry!.transport.validateUrl).toBe(USAGE_URL);
    expect(entry!.alias).toBe("stepfun");
    expect(entry!.aliases).toContain("step");
  });

  it("keeps every registry id unique after adding stepfun", () => {
    const ids = REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("declares the claude direct route on the plan channel", () => {
    const formats = (entry!.transports || []).map((t) => t.format);
    expect(formats).toEqual(["openai", "claude"]);
    const claude = entry!.transports!.find((t) => t.format === "claude")!;
    expect(claude.baseUrl).toBe("https://api.stepfun.com/step_plan/v1/messages");
    expect(claude.auth).toMatchObject({ header: "Authorization", scheme: "bearer" });
  });

  it("exposes the plan-channel model catalog", () => {
    const ids = (PROVIDER_MODELS.stepfun || []).map((m) => m.id);
    expect(ids).toEqual([
      "step-5-preview",
      "step-3.7-flash",
      "step-3.5-flash-2603",
      "step-3.5-flash",
      "step-router-v1",
    ]);
  });

  it("enables the apikey quota dashboard", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("stepfun");
    expect(USAGE_APIKEY_PROVIDERS).toContain("stepfun");
  });
});

describe("getUsageForProvider(stepfun)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("GETs /step_plan/v1/usage with Bearer apiKey", async () => {
    mockedFetch.mockResolvedValueOnce(jsonResponse(PLAN_USAGE_RESPONSE));

    const usage = await getUsageForProvider({
      provider: "stepfun",
      apiKey: "sk-step-test",
    });

    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("Token-Plus-月付-官方原价");
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const [url, opts] = mockedFetch.mock.calls[0];
    expect(url).toBe(USAGE_URL);
    expect(opts!.method).toBe("GET");
    expect((opts!.headers as Record<string, string>).Authorization).toBe("Bearer sk-step-test");
  });

  it("maps credit buckets to credit balance rows (Credit strings parsed)", async () => {
    mockedFetch.mockResolvedValueOnce(jsonResponse(PLAN_USAGE_RESPONSE));

    const usage = await getUsageForProvider({
      provider: "stepfun",
      apiKey: "sk-step-test",
    });

    const row = usage.quotas!["Credits (subscription)"] as unknown as CreditQuotaRow;
    expect(row).toMatchObject({
      used: 617000000,
      total: 1600000000,
      remainingPercentage: 61.4375,
      resetAt: null,
      isCreditBalance: true,
      currency: "credits",
    });
  });

  it("derives remaining from used_percent when the field is absent", async () => {
    mockedFetch.mockResolvedValueOnce(
      jsonResponse({
        plan: { name: "Token-月付", family: "token" },
        quota: {
          credit_buckets: [{ type: "subscription", total: "1000000", used_percent: 25, resets_at_ms: 1769875200000 }],
        },
      }),
    );

    const usage = await getUsageForProvider({
      provider: "stepfun",
      apiKey: "sk-step-test",
    });

    const row = usage.quotas!["Credits (subscription)"] as unknown as CreditQuotaRow;
    expect(row).toMatchObject({
      used: 250000,
      total: 1000000,
      remainingPercentage: 75,
    });
  });

  it("disambiguates repeated bucket types instead of overwriting rows", async () => {
    mockedFetch.mockResolvedValueOnce(
      jsonResponse({
        plan: { name: "Token-Plus-月付", family: "token" },
        quota: {
          credit_buckets: [
            { type: "subscription", total: "1000000", remaining: "500000" },
            { type: "subscription", total: "2000000", remaining: "2000000" },
          ],
        },
      }),
    );

    const usage = await getUsageForProvider({
      provider: "stepfun",
      apiKey: "sk-step-test",
    });

    expect(Object.keys(usage.quotas!)).toEqual(["Credits (subscription)", "Credits (subscription 2)"]);
  });

  it("returns message on missing key / 401 / empty buckets", async () => {
    const missing = await getUsageForProvider({ provider: "stepfun" });
    expect(missing.message).toMatch(/api key/i);
    expect(mockedFetch).not.toHaveBeenCalled();

    mockedFetch.mockResolvedValueOnce(
      jsonResponse({ error: { message: "Incorrect API key provided", type: "invalid_api_key" } }, 401),
    );
    const auth = await getUsageForProvider({
      provider: "stepfun",
      apiKey: "bad",
    });
    expect(auth.message).toMatch(/auth|key|401/i);

    mockedFetch.mockResolvedValueOnce(
      jsonResponse({ plan: { name: "Token-Plus-月付" }, quota: { credit_buckets: [] } }),
    );
    const empty = await getUsageForProvider({
      provider: "stepfun",
      apiKey: "sk-step-test",
    });
    expect(empty.message).toMatch(/no active step plan quota/i);
  });
});

describe("parseQuotaData(stepfun)", () => {
  it("forwards credit-balance fields like charm-hyper", () => {
    const rows = parseQuotaData("stepfun", {
      plan: "Token-Plus-月付-官方原价",
      quotas: {
        "Credits (subscription)": {
          used: 617000000,
          total: 1600000000,
          remainingPercentage: 61.4375,
          resetAt: null,
          isCreditBalance: true,
          currency: "credits",
        },
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Credits (subscription)",
      used: 617000000,
      total: 1600000000,
      remainingPercentage: 61.4375,
      isCreditBalance: true,
      currency: "credits",
    });
  });
});
