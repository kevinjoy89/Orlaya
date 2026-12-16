// SenseAudio Token Plan (docs.senseaudio.cn) — credit subscription keys on
// api.senseaudio.cn. One key serves three wire protocols on the same host:
//   POST /v1/chat/completions  OpenAI Chat Completions (9 chat models)
//   POST /v1/messages          Anthropic Messages (Bearer, 7 visible models)
//   POST /v1/responses         OpenAI Responses (6 models)
// GET /v1/models works as a key validator but returns only ids — no context or
// modality metadata — so the windows below come from the docs' model table.
//
// No quota endpoint: plan credits (5-hour / weekly / monthly sliding windows)
// live only in the console, and no response carries a quota field, so there is
// no usage card.
export default {
  id: "senseaudio",
  priority: 125,
  alias: "senseaudio",
  aliases: [
    "senseaudio-token-plan",
  ],
  display: {
    name: "SenseAudio Token Plan",
    icon: "record_voice_over",
    color: "#0F214B",
    textIcon: "SA",
    website: "https://senseaudio.cn",
    notice: {
      apiKeyUrl: "https://senseaudio.cn",
    },
  },
  category: "apikey",
  // One key covers chat and the image models below
  serviceKinds: ["llm", "image", "tts", "stt", "video", "music"],
  transport: {
    baseUrl: "https://api.senseaudio.cn/v1/chat/completions",
    validateUrl: "https://api.senseaudio.cn/v1/models",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  // Multi-endpoint: pick the transport matching client sourceFormat to skip
  // translation. The Anthropic surface shares the same Bearer key, so it needs
  // no x-api-key auth and no CLAUDE_API_HEADERS fingerprint.
  transports: [
    {
      format: "openai",
      baseUrl: "https://api.senseaudio.cn/v1/chat/completions",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "claude",
      baseUrl: "https://api.senseaudio.cn/v1/messages",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "openai-responses",
      baseUrl: "https://api.senseaudio.cn/v1/responses",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
  ],
  // Protocol coverage differs per model, so each model declares the formats its
  // upstream schema lists; anything unlisted is translated to Chat Completions.
  //   responses: s2 / s2-flash / s2-lite / sensenova-6.8-flash-lite /
  //              deepseek-v4.1-flash / deepseek-v4-flash-0731
  //   messages : s2 / s2-flash / s2-lite / deepseek-v4.1-flash /
  //              deepseek-v4-flash-0731 / glm-5.3-flash / qwen3.8-27b
  models: [
    { id: "senseaudio-s2", name: "SenseAudio S2" },
    { id: "senseaudio-s2-flash", name: "SenseAudio S2 Flash" },
    { id: "senseaudio-s2-lite", name: "SenseAudio S2 Lite" },
    { id: "sensenova-6.8-flash-lite", name: "SenseNova 6.8 Flash Lite", supportedFormats: ["openai", "openai-responses"] },
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
    { id: "deepseek-v4-flash-0731", name: "DeepSeek V4 Flash 0731" },
    { id: "glm-5.3-flash", name: "GLM-5.3 Flash", supportedFormats: ["openai", "claude"] },
    { id: "qwen3.8-27b", name: "Qwen3.8 27B", supportedFormats: ["openai", "claude"] },
    { id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", supportedFormats: ["openai"] },
    // Image models are text-to-image only and live on their own endpoint, so they
    // carry kind:"image" and stay out of the chat picker
    { id: "senseaudio-image-2.0-260319", name: "SenseAudio Image 2.0", params: ["size", "seed", "reference"], kind: "image" },
    { id: "doubao-seedream-5-0-260128", name: "Doubao Seedream 5.0", params: ["size", "seed", "reference"], kind: "image" },
    { id: "sensenova-u1-fast", name: "SenseNova U1 Fast", params: ["size", "seed", "reference"], kind: "image" },
    // Speech synthesis runs on its own Volcano-style endpoint (see ttsConfig)
    { id: "sensenova-tts-2.0", name: "SenseNova TTS 2.0", kind: "tts" },
    { id: "senseaudio-tts-1.5-260319", name: "SenseAudio TTS 1.5", kind: "tts" },
    // Speech recognition is OpenAI-shaped (multipart /v1/audio/transcriptions)
    { id: "senseaudio-asr-1.5-260319", name: "SenseAudio ASR 1.5", kind: "stt" },
    { id: "senseaudio-asr-lite-1.5-260319", name: "SenseAudio ASR Lite 1.5", kind: "stt" },
    { id: "senseaudio-asr-pro-1.5-260319", name: "SenseAudio ASR Pro 1.5", kind: "stt" },
    { id: "senseaudio-asr-deepthink-1.5-260319", name: "SenseAudio ASR DeepThink 1.5", kind: "stt" },
    // senseaudio-asr-stream-1.5-260910 is the WebSocket streaming model and answers
    // 500 on the batch /v1/audio/transcriptions endpoint, so it is not registered
    // here — a streaming STT transport does not exist in this gateway yet
    { id: "senseaudio-asr-check-1.5-260319", name: "SenseAudio ASR Check 1.5", kind: "stt" },
    // Video generation is an async job: create -> task id -> poll
    { id: "doubao-seedance-2-0-260128", name: "Doubao Seedance 2.0", kind: "video" },
    // Music is an async song task (create -> task id -> poll); the handler in
    // engine/handlers/musicCore.ts awaits it so callers get one response
    { id: "senseaudio-music-2.0-260626", name: "SenseAudio Music 2.0", kind: "music" },
  ],
  // Sync image generation — POST /v1/image/sync, not the OpenAI /v1/images shape:
  // the body is model/prompt/size/seed/reference and the reply is { url }
  imageConfig: {
    baseUrl: "https://api.senseaudio.cn/v1/image/sync",
  },
  // TTS — POST /v1/t2a_v2 (Volcano t2a_v2 shape). The reply is JSON with a
  // hex-encoded data.audio, so the provider needs its own adapter rather than a
  // generic OpenAI-format handler.
  ttsConfig: {
    baseUrl: "https://api.senseaudio.cn/v1/t2a_v2",
    authType: "apikey",
    authHeader: "bearer",
    format: "senseaudio",
    defaultModel: "sensenova-tts-2.0",
  },
  // ASR — OpenAI-compatible multipart POST /v1/audio/transcriptions, so the
  // generic openai handler covers it (file/model/language/response_format)
  sttConfig: {
    baseUrl: "https://api.senseaudio.cn/v1/audio/transcriptions",
    authType: "apikey",
    authHeader: "bearer",
    format: "openai",
    defaultModel: "senseaudio-asr-1.5-260319",
  },
  // Video — async jobs under /v1/video: POST /create returns a task id, then
  // GET /status?id=<id>. Neither path matches the default xAI shape, so the
  // provider needs its own adapter.
  videoConfig: {
    baseUrl: "https://api.senseaudio.cn/v1/video",
  },
  // Music — POST /v2/music/song/create returns a task id, then
  // GET /v1/music/song/pending/{task_id} reports PENDING/SUCCESS/FAILED
  musicConfig: {
    baseUrl: "https://api.senseaudio.cn/v2/music/song/create",
    statusUrl: "https://api.senseaudio.cn/v1/music/song/pending/{task_id}",
  },
};
