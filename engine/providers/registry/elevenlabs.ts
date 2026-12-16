export default {
  id: "elevenlabs",
  alias: "el",
  display: {
    name: "ElevenLabs",
    icon: "record_voice_over",
    color: "#6C47FF",
    textIcon: "EL",
    website: "https://elevenlabs.io",
    notice: {
      apiKeyUrl: "https://elevenlabs.io/app/settings/api-keys"
    }
  },
  category: "apikey",
  authType: "apikey",
  serviceKinds: [
    "tts",
    "stt",
    "music"
  ],
  // Music: one POST returns the audio bytes (audio/mpeg). ElevenLabs authenticates
  // this surface with xi-api-key, same as its TTS endpoint
  musicConfig: {
    mode: "sync",
    response: "audio",
    baseUrl: "https://api.elevenlabs.io/v1/music",
    auth: { header: "xi-api-key", scheme: "raw" },
    fields: ["prompt", "music_length_ms", "model_id", "seed", "composition_plan"],
  },
  // Params the Scribe API accepts; mirrored per-model in `models[].params` below,
  // which is what the dashboard example card gates its fields on. The engine reads
  // the incoming request's own fields, so a new scribe model needs only a `models` entry.
  models: [
    {
      id: "scribe_v1",
      name: "Scribe v1",
      params: ["language", "response_format", "timestamps_granularity", "tag_audio_events", "diarize", "num_speakers"],
      kind: "stt"
    },
    {
      id: "scribe_v2",
      name: "Scribe v2",
      params: ["language", "response_format", "timestamps_granularity", "tag_audio_events", "diarize", "num_speakers"],
      kind: "stt"
    },
    {
      id: "music_v2_5",
      name: "Eleven Music v2.5",
      params: ["music_length_ms"],
      kind: "music"
    },
    {
      id: "music_v2",
      name: "Eleven Music v2",
      params: ["music_length_ms"],
      kind: "music"
    },
  ],
  ttsConfig: {
    baseUrl: "https://api.elevenlabs.io/v1/text-to-speech",
    authType: "apikey",
    authHeader: "xi-api-key",
    format: "elevenlabs",
    models: [
      {
        id: "eleven_multilingual_v2",
        name: "Eleven Multilingual v2"
      },
      {
        id: "eleven_turbo_v2_5",
        name: "Eleven Turbo v2.5"
      }
    ]
  },
  sttConfig: {
    baseUrl: "https://api.elevenlabs.io/v1/speech-to-text",
    authType: "apikey",
    authHeader: "xi-api-key",
    format: "elevenlabs-stt",
    // OpenAI response_format → Scribe `additional_formats[].format`. Requests the
    // matching extra render alongside the JSON body; the engine then serves it.
    responseFormats: { segments: "seg_json", subtitles: "srt", captions: "vtt" }
  }
}
