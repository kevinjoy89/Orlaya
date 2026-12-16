import { CLAUDE_API_HEADERS } from "../shared.js";

// u1s1 international site (u1s1.dev)
//
// The gateway exposes an OpenAI-compatible and an Anthropic-compatible endpoint
// for the same account, so both formats are declared as transports and a client
// that already speaks one of them reaches the native endpoint without a
// translation hop. Model ids are bare and shared across vendors
// (deepseek-flash, claude-opus-5-5). This site carries Claude, GPT, Gemini and
// Grok; the China site is declared separately in u1s1-cn because accounts,
// balances and keys are not interchangeable between the two.
export default {
  id: "u1s1",
  priority: 150,
  alias: "u1s1",
  uiAlias: "u1s1",
  display: {
    name: "u1s1",
    icon: "sparkles",
    color: "#E8590C",
    textIcon: "u1",
    website: "https://u1s1.dev",
    notice: {
      text: "OpenAI- and Anthropic-compatible aggregator for the international site. One key reaches Claude, GPT, Gemini, DeepSeek and other models, billed per token from a prepaid balance. Accounts, balances and keys are separate from the China site (u1s1-cn).",
      apiKeyUrl: "https://u1s1.dev/dashboard#sec-api",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.u1s1.dev/v1/chat/completions",
    validateUrl: "https://api.u1s1.dev/v1/models",
  },
  // Multi-endpoint: pick the transport matching the client sourceFormat so
  // OpenAI and Anthropic clients both hit u1s1's native implementations.
  transports: [
    {
      format: "openai",
      baseUrl: "https://api.u1s1.dev/v1/chat/completions",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "claude",
      baseUrl: "https://api.u1s1.dev/v1/messages",
      headers: { ...CLAUDE_API_HEADERS },
      auth: { combined: true, header: "x-api-key", scheme: "raw" },
    },
  ],
  // Offline seed only. /v1/models rejects requests without a key, so the live
  // catalogue is fetched per connection and this list is what a fresh install
  // shows before a key is saved. passthroughModels keeps unlisted ids usable,
  // including the aliases u1s1 keeps for renamed models.
  models: [
    { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
    { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    { id: "deepseek-flash", name: "DeepSeek Flash" },
    { id: "glm-5.4", name: "GLM-5.4" },
    { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
    { id: "grok-4.7", name: "Grok 4.7" },
  ],
  modelsFetcher: { url: "https://api.u1s1.dev/v1/models", type: "openai" },
  passthroughModels: true,
  // Balance and usage packs come from the dashboard session, not the API key,
  // so both flags are set: usage enables the quota endpoint and usageApikey
  // lets an apikey connection be eligible for it
  features: { usage: true, usageApikey: true },
};
