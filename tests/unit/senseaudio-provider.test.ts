// SenseAudio Token Plan provider contract tests.
// Values mirror https://docs.senseaudio.cn: one key serves Chat Completions,
// Anthropic Messages and Responses on api.senseaudio.cn, protocol coverage
// differs per model, and no quota endpoint exists.
import { describe, it, expect } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../engine/providers/index.js";
import { resolveProviderAlias } from "../../engine/services/model.js";
import { getCapabilitiesForModel } from "../../engine/providers/capabilities.js";
import { getUsageForProvider } from "../../engine/services/usage.js";

// Registry entries are a heterogeneous union, so the entry inspected here is
// narrowed with `any` instead of dragging the whole union type in.
const entry: any = REGISTRY.find((e) => e.id === "senseaudio");
const providers: any = PROVIDERS;

describe("senseaudio provider registration", () => {
  it("is an API-key provider on the api.senseaudio.cn base", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("apikey");
    expect(entry.transport.baseUrl).toBe("https://api.senseaudio.cn/v1/chat/completions");
    expect(entry.transport.validateUrl).toBe("https://api.senseaudio.cn/v1/models");
    expect(providers.senseaudio.format).toBe("openai");
    expect(entry.uiAlias).toBeUndefined();
  });

  it("declares all three wire protocols with the same Bearer key", () => {
    const byFormat: Record<string, any> = Object.fromEntries(entry.transports.map((t: any) => [t.format, t]));
    expect(Object.keys(byFormat).sort()).toEqual(["claude", "openai", "openai-responses"]);
    expect(byFormat.openai.baseUrl).toBe("https://api.senseaudio.cn/v1/chat/completions");
    expect(byFormat.claude.baseUrl).toBe("https://api.senseaudio.cn/v1/messages");
    expect(byFormat["openai-responses"].baseUrl).toBe("https://api.senseaudio.cn/v1/responses");
    for (const t of entry.transports) {
      expect(t.auth).toMatchObject({ combined: true, header: "Authorization", scheme: "bearer" });
    }
  });

  it("resolves both alias tokens to the same provider", () => {
    for (const token of ["senseaudio", "senseaudio-token-plan"]) {
      expect(resolveProviderAlias(token)).toBe("senseaudio");
    }
  });

  it("lists the nine chat models with exact upstream ids", () => {
    const modelList: any[] = (PROVIDER_MODELS as any).senseaudio;
    // Image entries are kind:"image" and belong to the image route
    const ids = modelList.filter((m: any) => (m.kind || "llm") === "llm").map((m: any) => m.id);
    expect(ids).toEqual([
      "senseaudio-s2",
      "senseaudio-s2-flash",
      "senseaudio-s2-lite",
      "sensenova-6.8-flash-lite",
      "deepseek-v4.1-flash",
      "deepseek-v4-flash-0731",
      "glm-5.3-flash",
      "qwen3.8-27b",
      "qwen3.6-35b-a3b",
    ]);
  });

  it("declares per-model protocol coverage from the upstream schemas", () => {
    const byId = Object.fromEntries(entry.models.map((m: any) => [m.id, m]));
    // Full three-protocol coverage leaves supportedFormats undeclared
    for (const id of ["senseaudio-s2", "senseaudio-s2-flash", "senseaudio-s2-lite", "deepseek-v4.1-flash", "deepseek-v4-flash-0731"]) {
      expect(byId[id].supportedFormats).toBeUndefined();
    }
    expect(byId["sensenova-6.8-flash-lite"].supportedFormats).toEqual(["openai", "openai-responses"]);
    expect(byId["glm-5.3-flash"].supportedFormats).toEqual(["openai", "claude"]);
    expect(byId["qwen3.8-27b"].supportedFormats).toEqual(["openai", "claude"]);
    expect(byId["qwen3.6-35b-a3b"].supportedFormats).toEqual(["openai"]);
  });
});

describe("senseaudio capabilities", () => {
  it("carries the documented windows and modality flags", () => {
    expect(getCapabilitiesForModel("senseaudio", "senseaudio-s2")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "openai",
      thinkingCanDisable: false,
      contextWindow: 1048576,
      maxOutput: 131072,
    });
    expect(getCapabilitiesForModel("senseaudio", "senseaudio-s2-flash")).toMatchObject({
      vision: true,
      contextWindow: 262144,
      maxOutput: 65536,
    });
    expect(getCapabilitiesForModel("senseaudio", "deepseek-v4-flash-0731")).toMatchObject({
      reasoning: true,
      contextWindow: 1048576,
      maxOutput: 393216,
    });
    expect(getCapabilitiesForModel("senseaudio", "glm-5.3-flash")).toMatchObject({
      contextWindow: 1048576,
      maxOutput: 131072,
    });
    expect(getCapabilitiesForModel("senseaudio", "qwen3.6-35b-a3b")).toMatchObject({
      contextWindow: 262144,
      maxOutput: 65536,
    });
  });
});

describe("senseaudio quota", () => {
  it("has no usage card: plan credits are console-only and no endpoint exists", async () => {
    const res = await getUsageForProvider({ provider: "senseaudio", apiKey: "sk-test" });
    expect(res).toEqual({ message: "Usage API not implemented for senseaudio" });
  });
});
