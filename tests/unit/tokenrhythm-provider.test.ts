// TokenRhythm provider registration tests.
// Pinned in .ts so the registry contract (dual protocol + image models, and
// deliberately no quota card) fails loudly if it drifts.
import { describe, it, expect } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS, PROVIDER_MEDIA } from "../../engine/providers/index.js";
import { isImageProvider } from "../../engine/handlers/imageProviders/index.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";

describe("tokenrhythm provider registration", () => {
  // Registry lookups are a heterogeneous union and the maps are untyped at the
  // index level, so narrow them once here instead of at every assertion.
  const entry: any = REGISTRY.find((e) => e.id === "tokenrhythm");
  const models: any = PROVIDER_MODELS;
  const media: any = PROVIDER_MEDIA;

  it("is registered as an OpenAI-compatible apikey provider", () => {
    expect(entry).toBeDefined();
    expect(entry!.category).toBe("apikey");
    expect(entry!.transport.baseUrl).toBe("https://tokenrhythm.studio/v1/chat/completions");
    expect(entry!.transport.validateUrl).toBe("https://tokenrhythm.studio/v1/models");
    expect(entry!.transport.auth).toMatchObject({ header: "Authorization", scheme: "bearer" });
    expect(entry!.alias).toBe("tokenrhythm");
    expect(entry!.aliases).toContain("token-rhythm");
  });

  it("keeps every registry id unique after adding tokenrhythm", () => {
    const ids = REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("declares the claude and responses direct routes alongside openai", () => {
    const formats = (entry!.transports || []).map((t: any) => t.format);
    expect(formats).toEqual(["openai", "claude", "openai-responses"]);
    const claude = entry!.transports!.find((t: any) => t.format === "claude")!;
    expect(claude.baseUrl).toBe("https://tokenrhythm.studio/v1/messages");
    // Anthropic surface authenticates with Bearer, not x-api-key
    expect(claude.auth).toMatchObject({ header: "Authorization", scheme: "bearer" });
  });

  it("exposes the changelog-published catalog (chat + image models)", () => {
    const ids = (models.tokenrhythm || []).map((m: any) => m.id);
    expect(ids).toContain("egg-alpha");
    expect(ids).toContain("deepseek-v4.1-flash-1017");
    expect(ids).toContain("kimi-k3");
    expect(ids).toContain("glm-5.3");
    expect(ids).toContain("qwen3.8-max");
    expect(ids).toContain("neohorse-1-9b");
    // Unpublished ids (Doubao Seed 2.1, MiMo V2.6, NeoHorse-1.5) stay out
    expect(ids).not.toContain("doubao-seed-2.1-pro");
    expect(ids).not.toContain("mimo-v2.6-flash");
    const imageModels = (models.tokenrhythm || []).filter((m: any) => m.kind === "image");
    expect(imageModels.map((m: any) => m.id)).toEqual(["qwen-image-2.0", "wan2.7-image"]);
  });

  it("serves the image kind on the images generations endpoint", () => {
    expect(media["tokenrhythm"].serviceKinds).toContain("llm");
    expect(media["tokenrhythm"].serviceKinds).toContain("image");
    expect(media["tokenrhythm"].imageConfig.baseUrl).toBe(
      "https://tokenrhythm.studio/v1/images/generations",
    );
    // Declaring the kind is not enough: without a registered adapter the image
    // route answers 400 "Provider 'tokenrhythm' does not support image generation"
    expect(isImageProvider("tokenrhythm")).toBe(true);
  });

  it("keeps the same declaration/adapter pairing for tokenrouter", () => {
    // tokenrouter had the identical gap: imageConfig + serviceKinds but no adapter
    expect(media["tokenrouter"].serviceKinds).toContain("image");
    expect(isImageProvider("tokenrouter")).toBe(true);
  });

  it("has no quota card: the balance lives only in the web user center", () => {
    expect(entry!.features?.usage).toBeUndefined();
    expect(USAGE_SUPPORTED_PROVIDERS).not.toContain("tokenrhythm");
    expect(USAGE_APIKEY_PROVIDERS).not.toContain("tokenrhythm");
  });
});
