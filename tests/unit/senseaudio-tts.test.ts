// SenseAudio TTS contract tests.
// Upstream is POST /v1/t2a_v2 (Volcano t2a_v2 shape): text in `text`, voice in
// voice_setting.voice_id, and the reply carries hex-encoded audio, not base64.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";
import { getTtsAdapter } from "../../engine/handlers/ttsProviders/index.js";
import { PROVIDER_MODELS } from "../../engine/config/providerModels.js";

const entry: any = REGISTRY.find((e) => e.id === "senseaudio");
const adapter: any = getTtsAdapter("senseaudio");

const HEX = "00010203"; // 4 bytes
// hex 00010203 -> base64 AAECAw== (precomputed: tests/ has no node type defs for Buffer)
const EXPECTED_B64 = "AAECAw==";

let fetchMock: any;

beforeEach(() => {
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("senseaudio tts registration", () => {
  it("registers a special adapter and a t2a_v2 config", () => {
    expect(adapter).toBeDefined();
    expect(typeof adapter.synthesize).toBe("function");
    expect(entry.ttsConfig).toMatchObject({
      baseUrl: "https://api.senseaudio.cn/v1/t2a_v2",
      authType: "apikey",
      defaultModel: "sensenova-tts-2.0",
    });
    expect(entry.serviceKinds).toContain("tts");
  });

  it("lists the two TTS models as kind:tts", () => {
    const list: any[] = (PROVIDER_MODELS as any).senseaudio;
    const tts = list.filter((m: any) => (m.kind || m.type) === "tts").map((m: any) => m.id);
    expect(tts).toEqual(["sensenova-tts-2.0", "senseaudio-tts-1.5-260319"]);
  });
});

describe("senseaudio tts synthesize", () => {
  it("posts the t2a_v2 body and converts hex audio to base64", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ data: { audio: HEX, status: 2 }, extra_info: { audio_format: "mp3" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const out = await adapter.synthesize("你好", "senseaudio-tts-1.5-260319", { apiKey: "sk-test" }, "wav");

    expect(out).toEqual({ base64: EXPECTED_B64, format: "mp3" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.senseaudio.cn/v1/t2a_v2");
    expect(init.headers.Authorization).toBe("Bearer sk-test");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      model: "senseaudio-tts-1.5-260319",
      text: "你好",
      stream: false,
      audio_setting: { format: "wav" },
    });
    expect(typeof body.voice_setting.voice_id).toBe("string");
  });

  it("defaults the format to mp3 when the caller passes none", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { audio: HEX } }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    await adapter.synthesize("hi", undefined, { apiKey: "sk-test" });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("sensenova-tts-2.0");
    expect(body.audio_setting.format).toBe("mp3");
  });

  it("never forwards a response wrapper as the upstream audio codec", async () => {
    // The card's "JSON (Base64)" mode sends response_format=json, but upstream only
    // accepts mp3/wav/flac/pcm in audio_setting.format
    for (const wrapper of ["json", "b64_json"]) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { audio: HEX }, extra_info: { audio_format: "mp3" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const out = await adapter.synthesize("hi", undefined, { apiKey: "sk-test" }, wrapper);
      const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
      expect(JSON.parse(call[1].body).audio_setting.format).toBe("mp3");
      expect(out.format).toBe("mp3");
    }
  });

  it("forwards a real codec when the caller asks for one", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { audio: HEX } }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    await adapter.synthesize("hi", undefined, { apiKey: "sk-test" }, "flac");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).audio_setting.format).toBe("flac");
  });

  it("surfaces the upstream error message", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ base_resp: { status_msg: "invalid voice_id", status_code: 1004 } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await expect(adapter.synthesize("hi", undefined, { apiKey: "sk-test" })).rejects.toThrow("invalid voice_id");
  });

  it("throws when the reply carries no audio", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    await expect(adapter.synthesize("hi", undefined, { apiKey: "sk-test" })).rejects.toThrow("no audio");
  });

  it("requires a key", async () => {
    await expect(adapter.synthesize("hi", undefined, {})).rejects.toThrow("API key required");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
