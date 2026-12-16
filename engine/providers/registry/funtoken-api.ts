// FunTokenAPI (ai.quqimeng.com) — FunIDE's own model gateway.
// OpenAI-compatible: POST /v1/chat/completions. The catalog below is the
// 2026-11 snapshot of GET /v1/models (16 ids, all tokens-billed); the same
// endpoint is used as validateUrl, so a key is checked without spending credits.
// Claude-format clients are translated to OpenAI; the Anthropic-compatible route is not wired up.
export default {
  id: "funtoken-api",
  priority: 70,
  alias: "fun",
  aliases: [
    "funtoken-api",
    "funtoken",
    "fun-token-api",
  ],
  uiAlias: "fun",
  display: {
    name: "FunTokenAPI",
    icon: "bolt",
    color: "#0969DA",
    textIcon: "FT",
    website: "https://fun.quqimeng.com",
    notice: {
      apiKeyUrl: "https://fun.quqimeng.com/ide/user/console/keys",
    },
  },
  category: "apikey",
  features: {
    usage: true,
    usageApikey: true,
  },
  transport: {
    baseUrl: "https://ai.quqimeng.com/v1/chat/completions",
    validateUrl: "https://ai.quqimeng.com/v1/models",
  },
  models: [
    { id: "GLM-flash-discount", name: "GLM-5.3-Flash[内测特惠]" },
    { id: "deepseek-flash-discount", name: "DeepSeek-V4.1-Flash-1017[低价折扣]" },
    { id: "deepseek-41-flash-1017", name: "Deepseek-v4.1-Flash-1017" },
    { id: "deepseek-flash", name: "Deepseek-v4.1-Flash-0910" },
    { id: "deepseek-pro", name: "DeepSeek-v4-Pro-0813" },
    { id: "glm-flash", name: "GLM-5.3-Flash" },
    { id: "glm-base", name: "GLM-5.3" },
    { id: "MIMO-base", name: "MiMO-V2.6-Flash" },
    { id: "MIMO-pro", name: "MiMO-V2.6-Pro" },
    { id: "kimi-k3.1-pro", name: "Kimi-K3.1-Pro" },
    { id: "qwen-flash", name: "Qwen-3.8-Flash" },
    { id: "qwen-max", name: "Qwen-3.8-Max-0902" },
    { id: "longcat-2.5", name: "LongCat-2.5" },
    { id: "stepfun-5-preview", name: "Step 5 Preview" },
    { id: "hy4", name: "HunYuan 4 正式版" },
    { id: "minimax-m3.1-flash", name: "MiniMax M3.1 Flash" },
  ],
};
