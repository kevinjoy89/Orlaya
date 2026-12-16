// SenseAudio image-generation contract tests.
// The endpoint is POST /v1/image/sync (not the OpenAI /v1/images shape): the
// body is model/prompt/size/seed/reference and the reply is a bare { url }.
import { describe, it, expect } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { getImageAdapter, isImageProvider } from "../../engine/handlers/imageProviders/index.js";

const entry: any = REGISTRY.find((e) => e.id === "senseaudio");
const adapter: any = getImageAdapter("senseaudio");

describe("senseaudio image registration", () => {
  it("registers an image adapter pointing at /v1/image/sync", () => {
    expect(isImageProvider("senseaudio")).toBe(true);
    expect(adapter.buildUrl()).toBe("https://api.senseaudio.cn/v1/image/sync");
    expect(entry.imageConfig.baseUrl).toBe("https://api.senseaudio.cn/v1/image/sync");
  });

  it("lists the three image models as kind:image and keeps chat separate", () => {
    const models: any[] = entry.models;
    const images = models.filter((m) => m.kind === "image").map((m) => m.id);
    expect(images).toEqual([
      "senseaudio-image-2.0-260319",
      "doubao-seedream-5-0-260128",
      "sensenova-u1-fast",
    ]);
    expect(entry.serviceKinds).toContain("image");
  });
});

describe("senseaudio image request body", () => {
  it("picks a default size from each model's documented list", () => {
    expect(adapter.buildBody("senseaudio-image-2.0-260319", { prompt: "x" }).size).toBe("1024x1024");
    expect(adapter.buildBody("doubao-seedream-5-0-260128", { prompt: "x" }).size).toBe("2048x2048");
    expect(adapter.buildBody("sensenova-u1-fast", { prompt: "x" }).size).toBe("2048x2048");
  });

  it("treats the card default size 'auto' as unspecified", () => {
    // Upstream rejects "auto" with 400 invalid size
    expect(adapter.buildBody("senseaudio-image-2.0-260319", { prompt: "x", size: "auto" }).size).toBe("1024x1024");
    expect(adapter.buildBody("doubao-seedream-5-0-260128", { prompt: "x", size: "auto" }).size).toBe("2048x2048");
  });

  it("keeps an explicit size and forwards seed plus reference", () => {
    const body = adapter.buildBody("senseaudio-image-2.0-260319", {
      prompt: "a seal",
      size: "1536x1536",
      seed: 42,
      reference: "https://example.com/ref.png",
    });
    expect(body).toEqual({
      model: "senseaudio-image-2.0-260319",
      prompt: "a seal",
      size: "1536x1536",
      seed: 42,
      reference: "https://example.com/ref.png",
    });
  });

  it("never sends OpenAI-only fields", () => {
    const body = adapter.buildBody("sensenova-u1-fast", { prompt: "x", n: 4, response_format: "b64_json" });
    expect(body.n).toBeUndefined();
    expect(body.response_format).toBeUndefined();
  });

  it("builds Bearer auth for the API key", () => {
    expect(adapter.buildHeaders({ apiKey: "sk-test" })).toMatchObject({
      Authorization: "Bearer sk-test",
      "Content-Type": "application/json",
    });
  });
});

describe("senseaudio image response normalization", () => {
  it("wraps the bare { url } reply into the OpenAI data[] shape", () => {
    const normalized: any = adapter.normalize({ url: "https://cdn.example.com/a.png" });
    expect(normalized.data).toEqual([{ url: "https://cdn.example.com/a.png" }]);
    expect(typeof normalized.created).toBe("number");
  });

  it("passes through unexpected payloads untouched", () => {
    expect(adapter.normalize({ error: "boom" })).toEqual({ error: "boom" });
  });
});
