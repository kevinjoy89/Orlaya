// SenseNova U1.5 image-generation contract tests.
// Values mirror https://platform.sensenova.cn/docs: /v1/images/generations takes
// n=1 only, size defaults to "auto", and watermark / prompt_extend / output_format
// are SenseNova extras the generic OpenAI adapter cannot carry.
import { describe, it, expect } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { getImageAdapter, isImageProvider } from "../../engine/handlers/imageProviders/index.js";
import { getProvidersByKind } from "../../src/shared/constants/providers.js";

const entry: any = REGISTRY.find((e) => e.id === "sensenova");
const adapter: any = getImageAdapter("sensenova");

describe("sensenova image registration", () => {
  it("registers an image adapter for the provider", () => {
    expect(isImageProvider("sensenova")).toBe(true);
    expect(adapter).toBeDefined();
    expect(adapter.buildUrl()).toBe("https://token.sensenova.cn/v1/images/generations");
  });

  it("lists the two U-series models as image kind and keeps chat separate", () => {
    const models: any[] = entry.models;
    const images = models.filter((m) => m.kind === "image").map((m) => m.id);
    expect(images).toEqual(["sensenova-u1.5-lite", "sensenova-u1.5-fast"]);
    expect(entry.imageConfig.baseUrl).toBe("https://token.sensenova.cn/v1/images/generations");
    expect(entry.serviceKinds).toEqual(["llm", "image"]);
  });

  it("still appears under the image service kind in the dashboard catalog", () => {
    expect(getProvidersByKind("image").map((p: any) => p.id)).toContain("sensenova");
  });
});

describe("sensenova image request body", () => {
  it("pins n to 1 and defaults size to auto", () => {
    const body = adapter.buildBody("sensenova-u1.5-lite", { prompt: "a seal" });
    expect(body).toMatchObject({
      model: "sensenova-u1.5-lite",
      prompt: "a seal",
      n: 1,
      size: "auto",
    });
  });

  it("sends watermark explicitly and defaults it off", () => {
    expect(adapter.buildBody("sensenova-u1.5-fast", { prompt: "x" }).watermark).toBe(false);
    expect(adapter.buildBody("sensenova-u1.5-fast", { prompt: "x", watermark: true }).watermark).toBe(true);
  });

  it("keeps b64_json unless the client asks for a URL", () => {
    expect(adapter.buildBody("sensenova-u1.5-lite", { prompt: "x" }).response_format).toBe("b64_json");
    expect(adapter.buildBody("sensenova-u1.5-lite", { prompt: "x", response_format: "url" }).response_format).toBe("url");
  });

  it("forwards size, output_format and prompt_extend when present", () => {
    expect(
      adapter.buildBody("sensenova-u1.5-lite", {
        prompt: "x",
        size: "2048x2048",
        output_format: "webp",
        prompt_extend: false,
        n: 4,
      })
    ).toMatchObject({ size: "2048x2048", output_format: "webp", prompt_extend: false, n: 1 });
  });

  it("builds Bearer auth for the API key", () => {
    expect(adapter.buildHeaders({ apiKey: "sk-test" })).toMatchObject({
      Authorization: "Bearer sk-test",
      "Content-Type": "application/json",
    });
  });
});
