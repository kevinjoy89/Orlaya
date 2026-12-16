// SenseAudio TTS — POST /v1/t2a_v2 (Volcano t2a_v2 shape), not the OpenAI
// /v1/audio/speech shape: text goes in `text`, the voice in
// voice_setting.voice_id, format in audio_setting.format, and the reply is JSON
// whose data.audio is HEX-encoded audio rather than base64 or raw bytes.
import { parseModelVoice } from "./_base.js";

const DEFAULT_MODEL = "sensenova-tts-2.0";
const DEFAULT_VOICE = "female_0033_b";
const ENDPOINT = "https://api.senseaudio.cn/v1/t2a_v2";
// Models the platform lists for TTS; parseModelVoice only keeps a requested id
// when it appears here
const TTS_MODELS = ["sensenova-tts-2.0", "senseaudio-tts-1.5-260319"];
// audio_setting.format only accepts these codecs; the route's response_format
// (json, b64_json, ...) picks the response wrapper instead and must not be
// forwarded upstream
const AUDIO_CODECS = new Set(["mp3", "wav", "flac", "pcm"]);

function resolveCodec(responseFormat?: string): string {
  const f = (responseFormat || "").toLowerCase();
  return AUDIO_CODECS.has(f) ? f : "mp3";
}

type Credentials = { apiKey?: string; accessToken?: string };
type TtsResult = { base64: string; format: string };

export default {
  async synthesize(
    text: string,
    model: string,
    credentials: Credentials,
    responseFormat?: string,
    _options: { style?: string; language?: string } = {},
  ): Promise<TtsResult> {
    if (!credentials?.apiKey && !credentials?.accessToken) {
      throw new Error("senseaudio API key required");
    }
    return synthesizeSenseAudio(text, model, credentials.apiKey || credentials.accessToken || "", responseFormat);
  },
};

export async function synthesizeSenseAudio(
  text: string,
  model: string,
  apiKey: string,
  responseFormat?: string,
): Promise<TtsResult> {
  const { modelId, voiceId } = parseModelVoice(model, DEFAULT_MODEL, DEFAULT_VOICE, TTS_MODELS);
  const format = resolveCodec(responseFormat);

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelId,
      // The non-streaming endpoint rejects stream:true
      text,
      stream: false,
      voice_setting: { voice_id: voiceId || DEFAULT_VOICE },
      audio_setting: { format },
    }),
  });

  const rawText = await res.text();
  let data: any = {};
  if (rawText) {
    try { data = JSON.parse(rawText); } catch { data = {}; }
  }

  if (!res.ok) {
    throw new Error(data?.base_resp?.status_msg || data?.message || rawText || `SenseAudio TTS error (${res.status})`);
  }

  const hex = data?.data?.audio;
  if (!hex || typeof hex !== "string") {
    throw new Error(data?.base_resp?.status_msg || "SenseAudio TTS returned no audio");
  }

  return {
    // data.audio is hex-encoded; the shared handler expects base64
    base64: Buffer.from(hex, "hex").toString("base64"),
    format: data?.extra_info?.audio_format || format,
  };
}
