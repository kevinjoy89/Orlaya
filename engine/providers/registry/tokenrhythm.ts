// TokenRhythm (基元律动, tokenrhythm.studio) — multi-protocol token gateway.
// One sk_ key serves the wire protocols on the same host (Bearer auth):
//   POST /v1/chat/completions  OpenAI Chat Completions
//   POST /v1/messages          Anthropic Messages (Bearer, max_tokens required)
//   POST /v1/responses         OpenAI Responses (changelog lists Responses-capable models)
//   POST /v1/images/generations|edits  qwen-image-2.0 / wan2.7-image
// GET /v1/models is the key validator (a key is checked without spending credits).
//
// No quota endpoint: usage/cost/balance live only in the web user center (the
// FAQ pins the console as the source of truth), so there is no usage card.
//
// Catalog: 2026-11 snapshot of the public changelog model announcements (each
// entry publishes its model id + protocol set). The models page also lists
// Doubao Seed 2.1 Pro/Turbo, MiMo V2.6 Flash/Pro and NeoHorse-1.5-Flash
// Preview, but those ids are not published yet — leave them out until the
// changelog names them; GET /v1/models is the live source of truth.
export default {
  id: "tokenrhythm",
  priority: 70,
  alias: "tokenrhythm",
  aliases: [
    "token-rhythm",
  ],
  // No uiAlias: the model chip must read tokenrhythm/<id>, matching how combos,
  // logs and the merged custom-provider prefix spell this provider
  display: {
    name: "TokenRhythm",
    icon: "auto_awesome",
    color: "#0E7C66",
    textIcon: "TR",
    website: "https://tokenrhythm.studio",
    notice: {
      apiKeyUrl: "https://tokenrhythm.studio/account",
    },
  },
  category: "apikey",
  // One key covers chat and the image models
  serviceKinds: ["llm", "image"],
  transport: {
    baseUrl: "https://tokenrhythm.studio/v1/chat/completions",
    validateUrl: "https://tokenrhythm.studio/v1/models",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  // Multi-endpoint: pick the transport matching client sourceFormat to skip
  // translation. The Anthropic surface shares the same Bearer key, so it needs
  // no x-api-key auth and no CLAUDE_API_HEADERS fingerprint.
  transports: [
    {
      format: "openai",
      baseUrl: "https://tokenrhythm.studio/v1/chat/completions",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "claude",
      baseUrl: "https://tokenrhythm.studio/v1/messages",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "openai-responses",
      baseUrl: "https://tokenrhythm.studio/v1/responses",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
  ],
  models: [
    // Protocol sets come from the changelog announcements (Completions/Messages/Responses).
    { id: "egg-alpha", name: "Egg Alpha", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "tr-alpha-channel", name: "TR Channel Alpha", supportedFormats: ["openai"] },
    { id: "neohorse-1-9b", name: "NeoHorse 1 9B", supportedFormats: ["openai"] },
    { id: "deepseek-flash", name: "DeepSeek Flash", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "deepseek-v4-flash-0731", name: "DeepSeek V4 Flash 0731", supportedFormats: ["openai", "openai-responses"] },
    { id: "deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash 1017", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "deepseek-v4-pro-0813", name: "DeepSeek V4 Pro 0813", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "glm-5.1", name: "GLM-5.1", supportedFormats: ["openai", "claude"] },
    { id: "glm-5.2", name: "GLM-5.2", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "glm-5.3", name: "GLM-5.3", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "glm-5.3-flash", name: "GLM-5.3 Flash", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "glm-5.3-flashx", name: "GLM-5.3-FlashX", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "kimi-k2.6", name: "Kimi K2.6", supportedFormats: ["openai", "claude"] },
    { id: "kimi-k2.7-code", name: "Kimi K2.7 Code", supportedFormats: ["openai"] },
    { id: "kimi-k3", name: "Kimi K3", supportedFormats: ["openai", "claude"] },
    { id: "longcat-2.0", name: "LongCat 2.0", supportedFormats: ["openai", "openai-responses"] },
    { id: "minimax-m2.7", name: "MiniMax M2.7", supportedFormats: ["openai", "claude"] },
    { id: "minimax-m3.1-flash", name: "MiniMax M3.1-Flash", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "qwen3.7-flash", name: "Qwen3.7 Flash", supportedFormats: ["openai", "openai-responses"] },
    { id: "qwen3.7-max", name: "Qwen3.7 Max", supportedFormats: ["openai", "openai-responses"] },
    { id: "qwen3.8-flash", name: "Qwen3.8 Flash", supportedFormats: ["openai", "openai-responses"] },
    { id: "qwen3.8-max", name: "Qwen3.8 Max", supportedFormats: ["openai", "openai-responses"] },
    { id: "qwen3.8-27b", name: "Qwen3.8 27B", supportedFormats: ["openai", "openai-responses"] },
    // Image models ride /v1/images/generations|edits (text-to-image and edits)
    { id: "qwen-image-2.0", name: "Qwen Image 2.0", kind: "image" },
    { id: "wan2.7-image", name: "Wan 2.7 Image", kind: "image" },
  ],
  imageConfig: {
    baseUrl: "https://tokenrhythm.studio/v1/images/generations",
  },
};
