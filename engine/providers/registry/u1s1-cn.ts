import { CLAUDE_API_HEADERS } from "../shared.js";

// u1s1 China site (u1s1app.com)
//
// Same two protocols and the same bare model id scheme as the international
// site, but a separate account system: the China site carries the domestic
// models (DeepSeek, GLM, Qwen, Kimi, MiniMax) while Claude, GPT and Gemini are
// only available on u1s1. A key created here is rejected by the international
// API and the other way round, so the two are declared as separate providers.
export default {
  id: "u1s1-cn",
  priority: 151,
  alias: "u1s1-cn",
  uiAlias: "u1s1-cn",
  display: {
    name: "u1s1 CN",
    icon: "sparkles",
    color: "#D9480F",
    textIcon: "u1",
    website: "https://u1s1app.com",
    notice: {
      text: "OpenAI- and Anthropic-compatible aggregator for the China site. One key reaches DeepSeek, GLM, Qwen, Kimi and MiniMax models, billed per token from a prepaid balance. Accounts, balances and keys are separate from the international site (u1s1).",
      apiKeyUrl: "https://u1s1app.com/dashboard#sec-api",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.u1s1app.com/v1/chat/completions",
    validateUrl: "https://api.u1s1app.com/v1/models",
  },
  transports: [
    {
      format: "openai",
      baseUrl: "https://api.u1s1app.com/v1/chat/completions",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "claude",
      baseUrl: "https://api.u1s1app.com/v1/messages",
      headers: { ...CLAUDE_API_HEADERS },
      auth: { combined: true, header: "x-api-key", scheme: "raw" },
    },
  ],
  // Offline seed only; the live catalogue is fetched per connection because
  // /v1/models requires a key. Domestic models only: the international models
  // listed on the pricing page are rejected by this site.
  models: [
    { id: "deepseek-flash", name: "DeepSeek Flash" },
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
    { id: "glm-5.3", name: "GLM-5.3" },
    { id: "qwen4-max", name: "Qwen4 Max" },
    { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
    { id: "minimax-m3.1-flash", name: "MiniMax M3.1 Flash" },
  ],
  modelsFetcher: { url: "https://api.u1s1app.com/v1/models", type: "openai" },
  passthroughModels: true,
  // Balance and usage packs come from the dashboard session, not the API key
  features: { usage: true, usageApikey: true },
};
