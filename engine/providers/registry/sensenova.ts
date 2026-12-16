// SenseNova Token Plan (platform.sensenova.cn) — credit-subscription keys on
// token.sensenova.cn. One sk- key serves three wire protocols on the same host:
//   POST /v1/chat/completions  OpenAI Chat Completions
//   POST /v1/messages          Anthropic Messages (Bearer, NOT x-api-key)
//   POST /v1/responses         OpenAI Responses (stateless, 3 models only)
// GET /v1/models reports per-model context_length / max_output_length / pricing,
// so it doubles as the key validator (a key is checked without spending credits).
//
// No quota endpoint: credit balances (rolling 5h + weekly windows) live only in
// the console credit pages, and no response carries a quota header or field, so
// there is no usage card.
export default {
  id: "sensenova",
  priority: 120,
  alias: "sensenova",
  aliases: [
    "sensenova-token-plan",
  ],
  // No uiAlias: the model chip must read sensenova/<id>, matching how combos,
  // logs and the merged custom-provider prefix spell this provider
  display: {
    name: "SenseNova Token Plan",
    icon: "auto_awesome",
    color: "#6A3EE8",
    textIcon: "SN",
    website: "https://platform.sensenova.cn",
    notice: {
      apiKeyUrl: "https://platform.sensenova.cn/console",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  // One key covers chat and the U-series image models
  serviceKinds: ["llm", "image"],
  transport: {
    baseUrl: "https://token.sensenova.cn/v1/chat/completions",
    validateUrl: "https://token.sensenova.cn/v1/models",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  // Multi-endpoint: pick the transport matching client sourceFormat to skip
  // translation. The Anthropic surface shares the same Bearer key, so it needs
  // no x-api-key auth and no CLAUDE_API_HEADERS fingerprint.
  transports: [
    {
      format: "openai",
      baseUrl: "https://token.sensenova.cn/v1/chat/completions",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "claude",
      baseUrl: "https://token.sensenova.cn/v1/messages",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "openai-responses",
      baseUrl: "https://token.sensenova.cn/v1/responses",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
  ],
  models: [
    // /v1/responses only serves the three models below (upstream documents the
    // whitelist), so the other two declare their formats and let a Responses
    // client fall back to the translated Chat Completions route.
    { id: "sensenova-6.8-flash", name: "SenseNova 6.8 Flash", supportedFormats: ["openai", "claude"] },
    { id: "sensenova-6.8-flash-lite", name: "SenseNova 6.8 Flash Lite" },
    { id: "deepseek-flash", name: "DeepSeek V4.1 Flash" },
    { id: "glm-5.3", name: "GLM-5.3", supportedFormats: ["openai", "claude"] },
    { id: "kimi-k3", name: "Kimi K3" },
    // U-series are text-to-image only: the docs state they must not be passed to
    // Chat Completions, so they carry kind:"image" and stay out of the chat list.
    { id: "sensenova-u1.5-lite", name: "SenseNova U1.5 Lite", params: ["size", "response_format", "output_format"], kind: "image" },
    { id: "sensenova-u1.5-fast", name: "SenseNova U1.5 Fast", params: ["size", "response_format", "output_format"], kind: "image" },
  ],
  imageConfig: {
    baseUrl: "https://token.sensenova.cn/v1/images/generations",
  },
};
