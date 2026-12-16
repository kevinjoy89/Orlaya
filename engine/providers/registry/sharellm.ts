// ShareLLM (sharellm.net) — OpenAI / Anthropic / Responses compatible shared model gateway
// Base URL: https://sharellm.net/v1
// Authentication: Bearer <sk-token> for inference; optional Access Token in
// providerSpecificData.accessToken for /api/user/self wallet balance lookup
export default {
  id: "sharellm",
  priority: 125,
  alias: "sharellm",
  aliases: ["share-llm"],
  display: {
    name: "ShareLLM",
    icon: "hub",
    color: "#10B981",
    textIcon: "SL",
    website: "https://sharellm.net",
    notice: {
      apiKeyUrl: "https://sharellm.net",
    },
  },
  category: "apikey",
  serviceKinds: ["llm", "image", "audio", "embedding", "rerank"],
  transport: {
    baseUrl: "https://sharellm.net/v1/chat/completions",
    validateUrl: "https://sharellm.net/v1/models",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  transports: [
    {
      format: "openai",
      baseUrl: "https://sharellm.net/v1/chat/completions",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "claude",
      baseUrl: "https://sharellm.net/v1/messages",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "openai-responses",
      baseUrl: "https://sharellm.net/v1/responses",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
  ],
  models: [],
  features: {
    usage: true,
    usageApikey: true,
  },
};
