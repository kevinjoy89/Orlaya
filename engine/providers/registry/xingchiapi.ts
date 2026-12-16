// XingchiAPI (xingchiapi.com) — sub2api-based community gateway
// Base URL: https://api.xingchiapi.com/v1
// Authentication: Bearer <sk-key>; the site issues its own keys, so this is an
// apikey provider even though the gateway itself is a non-profit service
//
// Probed endpoints: /v1/responses (Responses API), /v1/messages (Claude),
// /v1/embeddings, /v1/images/generations, GET /v1/models; upstream disabled
// /v1/chat/completions in favor of /v1/responses, and dashboard wallet/check-in
// use /api/v1/auth/me and /api/v1/user/checkin with the web session JWT in accessToken
//
// An aggregator's model roster changes without notice, so the list is fetched
// at runtime with an active key and unknown names pass through
export default {
  id: "xingchiapi",
  alias: "xingchi",
  aliases: ["xingchi-api", "星驰"],
  display: {
    name: "星驰API",
    icon: "hub",
    color: "#F59E0B",
    textIcon: "星驰",
    website: "https://xingchiapi.com/",
    notice: {
      apiKeyUrl: "https://xingchiapi.com/keys",
      // Community-run gateway: upstream capacity and model availability depend on site operations
      kindNotice: { text: "公益站，上游稳定性视站点运营情况而定" },
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  serviceKinds: ["llm", "embedding", "image"],
  transport: {
    baseUrl: "https://api.xingchiapi.com/v1/responses",
    format: "openai-responses",
    validateUrl: "https://api.xingchiapi.com/v1/models",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
    quirks: { forwardClientIdentity: true },
  },
  transports: [
    {
      format: "claude",
      baseUrl: "https://api.xingchiapi.com/v1/messages",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "openai-responses",
      baseUrl: "https://api.xingchiapi.com/v1/responses",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
  ],
  embeddingConfig: {
    baseUrl: "https://api.xingchiapi.com/v1/embeddings",
  },
  imageConfig: {
    baseUrl: "https://api.xingchiapi.com/v1/images/generations",
  },
  // Wallet queries require the dashboard JWT in accessToken, while connection authType remains "apikey"
  features: { usage: true, usageApikey: true },
  // Populated at runtime via authenticated GET /v1/models (public catalog requires auth)
  models: [],
  passthroughModels: true,
};
