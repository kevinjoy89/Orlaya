// OpenMinds (openminds.one) — sub2api-based community gateway with /claim daily top-up
// Base URL: https://openminds.one/v1
// Authentication: Bearer <sk-key>; each key is scoped to its selected platform group
//
// Probed endpoints: POST /v1/responses (Codex/GPT group), GET /v1/models; upstream disables
// /v1/chat/completions in favor of CLI endpoints, and daily balance top-up + Astra balance
// live under /claim/api/status and /claim/api/daily using the dashboard session JWT
export default {
  id: "openminds",
  alias: "openminds",
  aliases: ["openminds-one", "openminds.one"],
  display: {
    name: "OpenMinds",
    icon: "hub",
    color: "#0D9488",
    textIcon: "OM",
    website: "https://openminds.one/home",
    notice: {
      apiKeyUrl: "https://openminds.one/keys",
      kindNotice: {
        text: "Community gateway with daily top-up claim; each API key is scoped to its selected group",
      },
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  serviceKinds: ["llm"],
  transport: {
    baseUrl: "https://openminds.one/v1/responses",
    format: "openai-responses",
    validateUrl: "https://openminds.one/v1/models",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
    quirks: { forwardClientIdentity: true },
  },
  transports: [
    {
      format: "openai-responses",
      baseUrl: "https://openminds.one/v1/responses",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
  ],
  // Omit unauthenticated modelsFetcher because GET /v1/models returns 401 without an API key;
  // authenticated model sync runs via liveModels.ts
  features: { usage: true, usageApikey: true },
  // Offline seed from GET /v1/models on the Codex (GPT) group; live list updates per key
  models: [
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
    { id: "gpt-6-astra", name: "GPT-6 Astra" },
  ],
  passthroughModels: true,
};
