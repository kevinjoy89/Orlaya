// SenseAudio video job transport contract.
// Async like xAI, but neither path matches the default shape: creation POSTs to
// {base}/create, polling is GET {base}/status?id=<taskId>.
import { describe, it, expect } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { getVideoAdapter } from "../../engine/handlers/videoProviders/index.js";
import { PROVIDER_MODELS } from "../../engine/config/providerModels.js";

const entry: any = REGISTRY.find((e) => e.id === "senseaudio");
const adapter: any = getVideoAdapter("senseaudio");
const config = entry.videoConfig;

describe("senseaudio video registration", () => {
  it("declares the /v1/video base and registers an adapter", () => {
    expect(entry.videoConfig).toEqual({ baseUrl: "https://api.senseaudio.cn/v1/video" });
    expect(adapter).toBeDefined();
    expect(entry.serviceKinds).toContain("video");
  });

  it("lists the Seedance model as kind:video", () => {
    const list: any[] = (PROVIDER_MODELS as any).senseaudio;
    const video = list.filter((m: any) => (m.kind || m.type) === "video").map((m: any) => m.id);
    expect(video).toEqual(["doubao-seedance-2-0-260128"]);
  });
});

describe("senseaudio video buildRequest", () => {
  it("creates a job with POST {base}/create", () => {
    const out: any = adapter.buildRequest({
      config,
      action: "generations",
      rawBody: JSON.stringify({ model: "doubao-seedance-2-0-260128", prompt: "a seal", duration: 4, resolution: "480p" }),
      contentType: "application/json",
      token: "sk-test",
    });
    expect(out.method).toBe("POST");
    expect(out.url).toBe("https://api.senseaudio.cn/v1/video/create");
    expect(out.headers.Authorization).toBe("Bearer sk-test");
    const body = JSON.parse(out.body);
    expect(body.duration).toBe(4);
    // Upstream wants content[] + a required ratio, not a prompt string
    expect(body.content).toEqual([{ type: "text", text: "a seal" }]);
    expect(body.ratio).toBe("16:9");
    expect(body.resolution).toBe("480p");
    expect(body.prompt).toBeUndefined();
  });

  it("clamps duration into the supported 4-15 range and keeps an explicit ratio", () => {
    const out: any = adapter.buildRequest({
      config,
      action: "generations",
      rawBody: JSON.stringify({ model: "doubao-seedance-2-0-260128", prompt: "x", duration: 99, ratio: "9:16" }),
      contentType: "application/json",
      token: "sk-test",
    });
    const body = JSON.parse(out.body);
    expect(body.duration).toBe(15);
    expect(body.ratio).toBe("9:16");
    expect(body.resolution).toBe("720p");
  });

  it("passes an already-upstream-shaped body through untouched", () => {
    const upstream = JSON.stringify({
      model: "doubao-seedance-2-0-260128",
      content: [{ type: "image", url: "https://example.com/a.png", role: "first_frame" }],
      duration: 5,
      resolution: "480p",
      ratio: "1:1",
    });
    const out: any = adapter.buildRequest({ config, action: "generations", rawBody: upstream, contentType: "application/json" });
    expect(out.body).toBe(upstream);
  });

  it("polls with GET {base}/status?id=<taskId>", () => {
    const out: any = adapter.buildRequest({ config, action: "generations", requestId: "task_123", rawBody: "", token: "sk-test" });
    expect(out.method).toBe("GET");
    expect(out.url).toBe("https://api.senseaudio.cn/v1/video/status?id=task_123");
    expect(out.headers.Authorization).toBe("Bearer sk-test");
  });

  it("encodes the task id", () => {
    const out: any = adapter.buildRequest({ config, action: "generations", requestId: "a b/c", rawBody: "" });
    expect(out.url).toBe("https://api.senseaudio.cn/v1/video/status?id=a%20b%2Fc");
  });

  it("rejects non-generations actions and non-JSON bodies", () => {
    expect(adapter.buildRequest({ config, action: "edits", rawBody: "{}" }).error).toContain("generations");
    expect(
      adapter.buildRequest({ config, action: "generations", rawBody: "x", contentType: "multipart/form-data" }).error,
    ).toContain("application/json");
  });
});
