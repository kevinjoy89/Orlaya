// SenseNova Token Plan provider contract tests.
// Every value below comes from https://platform.sensenova.cn/docs: one sk- key
// serves Chat Completions, Anthropic Messages and Responses on token.sensenova.cn,
// the Responses surface is limited to three models, and no quota endpoint exists.
import { describe, it, expect } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../engine/providers/index.js";
import { resolveProviderAlias } from "../../engine/services/model.js";
import { getCapabilitiesForModel } from "../../engine/providers/capabilities.js";
import { getThinkingLevels } from "../../engine/providers/thinkingLevels.js";
import { getUsageForProvider } from "../../engine/services/usage.js";

// Registry entries are a heterogeneous union, so the one entry this file inspects
// is narrowed with `any` instead of dragging the whole union type in.
const entry: any = REGISTRY.find((e) => e.id === "sensenova");
const providers: any = PROVIDERS;

describe("sensenova provider registration", () => {
  it("is a freeTier API-key provider on the token.sensenova.cn base", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("freeTier");
    expect(entry.authType).toBe("apikey");
    expect(entry.authModes).toEqual(["apikey"]);
    expect(entry.transport.baseUrl).toBe("https://token.sensenova.cn/v1/chat/completions");
    expect(entry.transport.validateUrl).toBe("https://token.sensenova.cn/v1/models");
    expect(providers["sensenova"].format).toBe("openai");
  });

  it("declares all three wire protocols with the same Bearer key", () => {
    const byFormat: Record<string, any> = Object.fromEntries(entry.transports.map((t: any) => [t.format, t]));
    expect(Object.keys(byFormat).sort()).toEqual(["claude", "openai", "openai-responses"]);
    expect(byFormat.openai.baseUrl).toBe("https://token.sensenova.cn/v1/chat/completions");
    expect(byFormat.claude.baseUrl).toBe("https://token.sensenova.cn/v1/messages");
    expect(byFormat["openai-responses"].baseUrl).toBe("https://token.sensenova.cn/v1/responses");
    // The Anthropic surface authenticates with the same Bearer token, not x-api-key
    for (const t of entry.transports) {
      expect(t.auth).toMatchObject({ combined: true, header: "Authorization", scheme: "bearer" });
    }
  });

  it("resolves every alias token to the same provider", () => {
    for (const token of ["sensenova", "sensenova-token-plan"]) {
      expect(resolveProviderAlias(token)).toBe("sensenova");
    }
    // The short badge token was dropped so the UI prefix matches the model table
    expect(resolveProviderAlias("sn")).toBe("sn");
  });

  it("lists the five chat models with exact upstream ids", () => {
    const modelList: any[] = (PROVIDER_MODELS as any).sensenova;
    // U-series entries are kind:"image" and belong to the image route
    const ids = modelList.filter((m: any) => (m.kind || "llm") === "llm").map((m: any) => m.id);
    expect(ids).toEqual([
      "sensenova-6.8-flash",
      "sensenova-6.8-flash-lite",
      "deepseek-flash",
      "glm-5.3",
      "kimi-k3",
    ]);
  });

  it("keeps the Responses-only whitelist: two models declare no responses format", () => {
    const byId = Object.fromEntries(entry.models.map((m: any) => [m.id, m]));
    expect(byId["sensenova-6.8-flash"].supportedFormats).toEqual(["openai", "claude"]);
    expect(byId["glm-5.3"].supportedFormats).toEqual(["openai", "claude"]);
    // The other three leave supportedFormats undeclared, so a Responses client
    // keeps the Responses transport instead of being translated to Chat.
    for (const id of ["sensenova-6.8-flash-lite", "deepseek-flash", "kimi-k3"]) {
      expect(byId[id].supportedFormats).toBeUndefined();
    }
  });
});

describe("sensenova capabilities", () => {
  it("marks vision, thinking and the live-catalog windows", () => {
    expect(getCapabilitiesForModel("sensenova", "sensenova-6.8-flash")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "openai",
      thinkingCanDisable: false,
      contextWindow: 262144,
      maxOutput: 65536,
    });
    expect(getCapabilitiesForModel("sensenova", "sensenova-6.8-flash-lite")).toMatchObject({
      vision: true,
      contextWindow: 262144,
      maxOutput: 65536,
    });
    expect(getCapabilitiesForModel("sensenova", "glm-5.3")).toMatchObject({
      vision: false,
      thinkingCanDisable: false,
      contextWindow: 1048576,
      maxOutput: 131072,
    });
    expect(getCapabilitiesForModel("sensenova", "kimi-k3")).toMatchObject({
      vision: true,
      contextWindow: 1048576,
      maxOutput: 65536,
    });
    expect(getCapabilitiesForModel("sensenova", "deepseek-flash")).toMatchObject({
      vision: true,
      contextWindow: 1048576,
      maxOutput: 65536,
    });
  });

  it("only offers the thinking-off level where upstream accepts it", () => {
    expect(getThinkingLevels("sensenova", "sensenova-6.8-flash")).not.toContain("none");
    expect(getThinkingLevels("sensenova", "glm-5.3")).not.toContain("none");
    expect(getThinkingLevels("sensenova", "sensenova-6.8-flash-lite")).toContain("none");
  });
});

describe("sensenova quota", () => {
  it("has no usage card: the docs expose credit balances only in the console", async () => {
    const res = await getUsageForProvider({ provider: "sensenova", apiKey: "sk-test" });
    expect(res).toEqual({ message: "Usage API not implemented for sensenova" });
  });
});
