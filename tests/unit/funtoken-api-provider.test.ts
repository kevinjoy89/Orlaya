// FunTokenAPI provider registration + catalog contract tests.
// Slugs and limits mirror GET https://ai.quqimeng.com/v1/models (2026-11
// snapshot); the static catalog is what the dashboard renders, so it must not drift
// from the documented capabilities without this test failing.
import { describe, it, expect } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../engine/providers/index.js";
import { resolveProviderAlias } from "../../engine/services/model.js";
import { getCapabilitiesForModel } from "../../engine/providers/capabilities.js";
import { getPricingForModel } from "../../engine/providers/pricing.js";
import { getThinkingLevels } from "../../engine/providers/thinkingLevels.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";

const entry = REGISTRY.find((e) => e.id === "funtoken-api");

describe("funtoken-api provider registration", () => {
  it("is an OpenAI-compatible apikey provider on the ai.quqimeng.com /v1 base", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("apikey");
    expect(entry.transport.baseUrl).toBe("https://ai.quqimeng.com/v1/chat/completions");
    expect(entry.transport.validateUrl).toBe("https://ai.quqimeng.com/v1/models");
    expect(PROVIDERS["funtoken-api"].format).toBe("openai");
  });

  it("resolves every alias token to the same provider", () => {
    for (const token of ["fun", "funtoken-api", "funtoken", "fun-token-api"]) {
      expect(resolveProviderAlias(token)).toBe("funtoken-api");
    }
  });

  it("publishes the 16-model catalog under the fun alias", () => {
    const ids = (PROVIDER_MODELS.fun || []).map((m) => m.id);
    expect(ids).toHaveLength(16);
    expect(ids).toEqual([
      "GLM-flash-discount",
      "deepseek-flash-discount",
      "deepseek-41-flash-1017",
      "deepseek-flash",
      "deepseek-pro",
      "glm-flash",
      "glm-base",
      "MIMO-base",
      "MIMO-pro",
      "kimi-k3.1-pro",
      "qwen-flash",
      "qwen-max",
      "longcat-2.5",
      "stepfun-5-preview",
      "hy4",
      "minimax-m3.1-flash",
    ]);
  });

  it("advertises usage and apikey usage lookup for the quota dashboard", () => {
    expect(entry.features).toEqual({ usage: true, usageApikey: true });
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("funtoken-api");
    expect(USAGE_APIKEY_PROVIDERS).toContain("funtoken-api");
  });
});

describe("funtoken-api capabilities", () => {
  it("reads the catalog flags for the multimodal models", () => {
    const mimo = getCapabilitiesForModel("funtoken-api", "MIMO-pro");
    expect(mimo).toMatchObject({
      vision: true,
      videoInput: true,
      audioInput: true,
      reasoning: true,
      thinkingFormat: "openai",
      contextWindow: 1000000,
      maxOutput: 128000,
    });
  });

  it("keeps the text-only models text-only", () => {
    for (const id of ["deepseek-pro", "glm-base"]) {
      const caps = getCapabilitiesForModel("funtoken-api", id);
      expect(caps.vision).toBe(false);
      expect(caps.reasoning).toBe(true);
    }
  });

  it("publishes the per-model context ceilings from the catalog", () => {
    expect(getCapabilitiesForModel("funtoken-api", "hy4").contextWindow).toBe(960000);
    expect(getCapabilitiesForModel("funtoken-api", "minimax-m3.1-flash").maxOutput).toBe(512000);
    expect(getCapabilitiesForModel("funtoken-api", "stepfun-5-preview").maxOutput).toBe(64000);
  });

  it("shares the table with the fun alias", () => {
    expect(getCapabilitiesForModel("fun", "glm-flash").contextWindow).toBe(1000000);
  });
});

describe("funtoken-api pricing and thinking levels", () => {
  it("bills at the effective (discounted) rates from the catalog", () => {
    expect(getPricingForModel("funtoken-api", "kimi-k3.1-pro")).toEqual({
      input: 8.45,
      output: 44.2,
      cached: 0.845,
      reasoning: 44.2,
      cache_creation: 16.9,
    });
    expect(getPricingForModel("funtoken-api", "GLM-flash-discount")).toMatchObject({
      input: 0.16,
      output: 0.56,
      cached: 0.046,
    });
  });

  it("offers the six reasoning_effort levels the gateway accepts", () => {
    expect(getThinkingLevels("funtoken-api", "glm-base")).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
  });
});
