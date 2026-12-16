import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { PROVIDER_MEDIA } from "../../engine/providers/index.js";
import { FORMAT_HANDLERS } from "../../engine/handlers/ttsProviders/genericFormats.js";
import { handleTtsCore } from "../../engine/handlers/ttsCore.js";

const AUDIO = new Uint8Array(256).fill(7);

function okResponse() {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "audio/mpeg" }),
    arrayBuffer: async () => AUDIO.buffer,
  };
}

describe("Fish Audio TTS provider", () => {
  const entry = REGISTRY.find((e) => e.id === "fish-audio");

  it("is registered as a TTS-only apikey provider", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("apikey");
    expect(entry.serviceKinds).toEqual(["tts"]);
    expect(PROVIDER_MEDIA["fish-audio"]?.ttsConfig?.baseUrl).toBe("https://api.fish.audio/v1/tts");
  });

  it("exposes the four documented models", () => {
    const ids = (entry.ttsConfig.models || []).map((m) => m.id);
    expect(ids).toEqual(["s2.1-pro-free", "s2.1-pro", "s2-pro", "s1"]);
  });

  it("keeps registry ids and aliases unique", () => {
    const ids = REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const aliases = REGISTRY.map((e) => e.alias).filter(Boolean);
    expect(new Set(aliases).size).toBe(aliases.length);
  });
});

describe("Fish Audio TTS request shape", () => {
  const handler = FORMAT_HANDLERS["fish-audio"];
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const callArgs = () => {
    const [url, init] = fetchMock.mock.calls.at(-1);
    return { url, init, body: JSON.parse(init.body) };
  };

  it("dispatches through the registry with both default and explicit model and voice", async () => {
    const options = {
      provider: "fish-audio",
      input: "hello",
      credentials: { apiKey: "sk-test" },
      responseFormat: "json",
    };

    const result = await handleTtsCore(options);
    expect(result.success).toBe(true);
    expect((await result.response.json()).format).toBe("mp3");
    expect(callArgs()).toMatchObject({
      url: "https://api.fish.audio/v1/tts",
      init: { headers: { model: "s2.1-pro-free" } },
      body: { text: "hello", format: "mp3" },
    });
    expect(callArgs().body).not.toHaveProperty("reference_id");

    expect((await handleTtsCore({ ...options, model: "s1/voice-abc" })).success).toBe(true);
    expect(callArgs().init.headers.model).toBe("s1");
    expect(callArgs().body.reference_id).toBe("voice-abc");
  });

  it("sends the model as an HTTP header, not in the body", async () => {
    await handler({
      baseUrl: "https://api.fish.audio/v1/tts",
      apiKey: "sk-test",
      text: "xin chào",
      modelId: "s1",
      voiceId: "",
    });

    const { url, init, body } = callArgs();
    expect(url).toBe("https://api.fish.audio/v1/tts");
    expect(init.headers.model).toBe("s1");
    expect(init.headers.Authorization).toBe("Bearer sk-test");
    expect(body).toEqual({ text: "xin chào", format: "mp3" });
  });

  it("maps the voice onto reference_id, and omits it when unset", async () => {
    await handler({ baseUrl: "u", apiKey: "k", text: "t", modelId: "s1", voiceId: "voice-abc" });
    expect(callArgs().body.reference_id).toBe("voice-abc");

    await handler({ baseUrl: "u", apiKey: "k", text: "t", modelId: "s1", voiceId: "" });
    expect(callArgs().body).not.toHaveProperty("reference_id");
  });

  it("defaults to the free model when none is given", async () => {
    await handler({ baseUrl: "u", apiKey: "k", text: "t", modelId: "", voiceId: "" });
    expect(callArgs().init.headers.model).toBe("s2.1-pro-free");
  });

  it("returns base64 audio with its format", async () => {
    const out = await handler({ baseUrl: "u", apiKey: "k", text: "t", modelId: "s1", voiceId: "" });
    expect(out.format).toBe("mp3");
    expect(typeof out.base64).toBe("string");
    expect(out.base64.length).toBeGreaterThan(0);
  });

  it("surfaces the upstream error message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false,
      status: 402,
      text: async () => JSON.stringify({ message: "Insufficient credit" }),
    })));

    await expect(
      handler({ baseUrl: "u", apiKey: "k", text: "t", modelId: "s1", voiceId: "" }),
    ).rejects.toThrow("Insufficient credit");
  });
});
