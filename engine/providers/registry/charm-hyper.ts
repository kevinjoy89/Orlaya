// Charm Hyper (hyper.charm.land) — Charm's agentic coding inference service.
// OpenAI-compatible: POST /v1/chat/completions. The model catalog comes from the
// public GET /v1/models (2026-11 snapshot); quota comes from GET /v1/credits,
// which returns the Hypercredit balance. New files use .ts by repo convention;
// the field contract is the RegistryEntry typedef in providers/schema.js.
export default {
  id: "charm-hyper",
  priority: 70,
  alias: "hyper",
  aliases: [
    "charm-hyper",
    "charm",
  ],
  uiAlias: "hyper",
  display: {
    name: "Charm Hyper",
    icon: "bolt",
    color: "#926FEA",
    textIcon: "HY",
    website: "https://hyper.charm.land",
    notice: {
      apiKeyUrl: "https://hyper.charm.land/",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: "https://hyper.charm.land/v1/chat/completions",
    validateUrl: "https://hyper.charm.land/v1/models",
  },
  // Per-model effort levels from /v1/models (union): minimal..max, xhigh on Muse.
  thinkingConfig: {
    options: ["auto", "minimal", "low", "medium", "high", "xhigh", "max"],
    defaultMode: "auto",
  },
  models: [
    { id: "prism", name: "Prism" },
    { id: "prism-core", name: "Prism Core" },
    { id: "prism-flash", name: "Prism Flash" },
    { id: "deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash 1017" },
    { id: "deepseek-v4-pro-0813", name: "DeepSeek V4 Pro 0813" },
    { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
    { id: "kimi-k3", name: "Kimi K3" },
    { id: "glm-5.3", name: "GLM 5.3" },
    { id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
    { id: "minimax-m3", name: "MiniMax M3" },
    { id: "inkling", name: "Inkling" },
    { id: "qwen3.8-max", name: "Qwen3.8-Max" },
    { id: "qwen3.8-flash", name: "Qwen3.8-Flash" },
    { id: "qwen3.8-27b", name: "Qwen3.8-27B" },
    { id: "qwen3.8-2.4t-a95b", name: "Qwen3.8-2.4T-A95B" },
    { id: "gpt-oss-120b", name: "GPT-OSS 120B" },
    { id: "gemma-4-26b-a4b-it", name: "Gemma 4 26B A4B" },
    { id: "muse-spark-open", name: "Muse Spark Open" },
  ],
  features: {
    usage: true,
    usageApikey: true,
  },
};
