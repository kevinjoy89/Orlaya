// Pricing rates for AI models — all rates in $/1M tokens
//
// Fallback order (first match wins):
//   1. PROVIDER_PRICING[provider][model]  — provider-specific override
//   2. FREE_MODEL_NAMESPACES               — upstream bills these at $0
//   3. MODEL_PRICING[model]               — canonical model price (provider-agnostic)
//   4. PATTERN_PRICING                    — glob pattern match (e.g. "codex-*")

/**
 * Namespaces upstream meters at $0. A free model must never inherit a paid
 * rate: the vendor-prefix strip in getPricingForModel() would turn
 * "cline-free/deepseek-v4.1-flash" into "deepseek-v4.1-flash" and match
 * MODEL_PRICING, so the namespace is checked before both fallbacks.
 */
export const FREE_MODEL_NAMESPACES = ["cline-free/"];

export const ZERO_PRICING = {
  input: 0, output: 0, cached: 0, reasoning: 0, cache_creation: 0,
};

/** True when the model id sits in a namespace upstream bills at $0. */
export function isFreeModel(model) {
  if (!model) return false;
  const lower = String(model).toLowerCase();
  return FREE_MODEL_NAMESPACES.some((ns) => lower.startsWith(ns));
}

/**
 * Canonical model pricing — provider-agnostic.
 * Cover all known models; deduplicated across providers.
 */
export const MODEL_PRICING = {
  // === Anthropic / Claude ===
  "claude-opus-4-6":              { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 25.00,  cache_creation: 6.25  },
  "claude-opus-4-5-20251101":     { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 25.00,  cache_creation: 6.25  },
  "claude-sonnet-4-6":            { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 15.00,  cache_creation: 3.75  },
  "claude-sonnet-4-5-20250929":   { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 15.00,  cache_creation: 3.75  },
  "claude-haiku-4-5-20251001":    { input: 1.00,  output: 5.00,  cached: 0.10,  reasoning: 5.00,   cache_creation: 1.25  },
  "claude-sonnet-4-20250514":     { input: 3.00,  output: 15.00, cached: 1.50,  reasoning: 15.00,  cache_creation: 3.00  },
  "claude-opus-4-20250514":       { input: 15.00, output: 25.00, cached: 7.50,  reasoning: 112.50, cache_creation: 15.00 },
  "claude-3-5-sonnet-20241022":   { input: 3.00,  output: 15.00, cached: 1.50,  reasoning: 15.00,  cache_creation: 3.00  },
  "claude-haiku-4.5":             { input: 0.50,  output: 2.50,  cached: 0.05,  reasoning: 3.75,   cache_creation: 0.50  },
  "claude-opus-4.1":              { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 37.50,  cache_creation: 5.00  },
  "claude-opus-4.5":              { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 37.50,  cache_creation: 5.00  },
  "claude-opus-4.6":              { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 37.50,  cache_creation: 5.00  },
  "claude-sonnet-4":              { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 22.50,  cache_creation: 3.00  },
  "claude-sonnet-4.5":            { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 22.50,  cache_creation: 3.00  },
  "claude-sonnet-4.6":            { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 22.50,  cache_creation: 3.00  },
  "claude-opus-4-5-thinking":     { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 37.50,  cache_creation: 5.00  },
  "claude-opus-4-6-thinking":     { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 37.50,  cache_creation: 5.00  },
  "claude-opus-5-5-thinking":     { input: 4.00,  output: 20.00, cached: 0.20,  reasoning: 20.00,  cache_creation: 5.00  },
  "claude-opus-5-5":              { input: 4.00,  output: 20.00, cached: 0.20,  reasoning: 20.00,  cache_creation: 5.00  },
  "claude-opus-5-5-high":         { input: 4.00,  output: 20.00, cached: 0.20,  reasoning: 20.00,  cache_creation: 5.00  },
  "claude-opus-5-5-medium":       { input: 4.00,  output: 20.00, cached: 0.20,  reasoning: 20.00,  cache_creation: 5.00  },
  "claude-opus-5-5-low":          { input: 4.00,  output: 20.00, cached: 0.20,  reasoning: 20.00,  cache_creation: 5.00  },
  "claude-fable-5":               { input: 10.00, output: 50.00, cached: 1.00,  reasoning: 50.00,  cache_creation: 12.50 },
  "claude-sonnet-5-5":            { input: 2.00,  output: 10.00, cached: 0.20,  reasoning: 10.00,  cache_creation: 2.50  },
  "claude-sonnet-5-5-thinking":   { input: 2.00,  output: 10.00, cached: 0.20,  reasoning: 10.00,  cache_creation: 2.50  },
  "claude-sonnet-5-5-high":       { input: 2.00,  output: 10.00, cached: 0.20,  reasoning: 10.00,  cache_creation: 2.50  },
  "claude-sonnet-5-5-medium":     { input: 2.00,  output: 10.00, cached: 0.20,  reasoning: 10.00,  cache_creation: 2.50  },
  "claude-sonnet-5-5-low":        { input: 2.00,  output: 10.00, cached: 0.20,  reasoning: 10.00,  cache_creation: 2.50  },
  "claude-sonnet-5":              { input: 2.00,  output: 10.00, cached: 0.20,  reasoning: 10.00,  cache_creation: 2.50  },

  // === OpenAI / GPT ===
  "gpt-3.5-turbo":                { input: 0.50,  output: 1.50,  cached: 0.25,  reasoning: 2.25,   cache_creation: 0.50  },
  "gpt-4":                        { input: 2.50,  output: 10.00, cached: 1.25,  reasoning: 15.00,  cache_creation: 2.50  },
  "gpt-4-turbo":                  { input: 10.00, output: 30.00, cached: 5.00,  reasoning: 45.00,  cache_creation: 10.00 },
  "gpt-4o":                       { input: 2.50,  output: 10.00, cached: 1.25,  reasoning: 15.00,  cache_creation: 2.50  },
  "gpt-4o-mini":                  { input: 0.15,  output: 0.60,  cached: 0.075, reasoning: 0.90,   cache_creation: 0.15  },
  "gpt-4.1":                      { input: 2.50,  output: 10.00, cached: 1.25,  reasoning: 15.00,  cache_creation: 2.50  },
  "gpt-5":                        { input: 1.25,  output: 10.00, cached: 0.625, reasoning: 10.00,  cache_creation: 1.25  },
  "gpt-5-mini":                   { input: 0.25,  output: 2.00,  cached: 0.125, reasoning: 2.00,   cache_creation: 0.25  },
  "gpt-5-codex":                  { input: 1.25,  output: 10.00, cached: 0.625, reasoning: 10.00,  cache_creation: 1.25  },
  "gpt-5.1":                      { input: 1.25,  output: 10.00, cached: 0.625, reasoning: 10.00,  cache_creation: 1.25  },
  "gpt-5.1-codex":                { input: 1.25,  output: 10.00, cached: 0.625, reasoning: 10.00,  cache_creation: 1.25  },
  "gpt-5.1-codex-mini":           { input: 1.50,  output: 6.00,  cached: 0.75,  reasoning: 9.00,   cache_creation: 1.50  },
  "gpt-5.1-codex-mini-high":      { input: 2.00,  output: 8.00,  cached: 1.00,  reasoning: 12.00,  cache_creation: 2.00  },
  "gpt-5.1-codex-max":            { input: 8.00,  output: 32.00, cached: 4.00,  reasoning: 48.00,  cache_creation: 8.00  },
  "gpt-5.2":                      { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  },
  "gpt-5.2-codex":                { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  },
  "gpt-5.3-codex":                { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  },
  "gpt-5.3-codex-spark":         { input: 3.00,  output: 12.00, cached: 0.30,  reasoning: 12.00,  cache_creation: 3.00  },
  "gpt-5.6":                      { input: 2.50,  output: 15.00, cached: 0.25,  reasoning: 15.00,  cache_creation: 2.50  },
  "gpt-5.6-luna":                 { input: 1.00,  output: 6.00,  cached: 0.10,  reasoning: 6.00,   cache_creation: 1.00  },
  "gpt-5.6-terra":                { input: 2.50,  output: 15.00, cached: 0.25,  reasoning: 15.00,  cache_creation: 2.50  },
  "gpt-5.6-sol":                  { input: 5.00,  output: 30.00, cached: 0.50,  reasoning: 30.00,  cache_creation: 5.00  },
  // OpenAI Standard short-context pricing (developers.openai.com/api/docs/pricing).
  // Long-context pricing is higher, but this table currently stores one rate per model.
  "gpt-6-astra":                  { input: 10.00, output: 50.00, cached: 1.00,  reasoning: 50.00,  cache_creation: 12.50 },
  "gpt-6.1-sol":                  { input: 2.00,  output: 10.00, cached: 0.10,  reasoning: 10.00,  cache_creation: 2.50  },
  "gpt-6-sol":                    { input: 2.00,  output: 10.00, cached: 0.20,  reasoning: 10.00,  cache_creation: 2.50  },
  "gpt-6-luna":                   { input: 0.10,  output: 0.50,  cached: 0.01,  reasoning: 0.50,   cache_creation: 0.125 },
  "o1":                           { input: 15.00, output: 60.00, cached: 7.50,  reasoning: 90.00,  cache_creation: 15.00 },
  "o1-mini":                      { input: 3.00,  output: 12.00, cached: 1.50,  reasoning: 18.00,  cache_creation: 3.00  },

  // === Gemini ===
  "gemini-3.8-flash":              { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.8-flash-high":         { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.8-flash-medium":       { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.8-flash-low":          { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.7-flash":              { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.7-flash-high":         { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.7-flash-medium":       { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.7-flash-low":          { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.6-flash":              { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.6-flash-high":         { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.6-flash-medium":       { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.6-flash-low":          { input: 1.50,  output: 7.50,  cached: 0.15,  reasoning: 11.25,  cache_creation: 1.875 },
  "gemini-3.5-flash-lite":         { input: 0.30,  output: 2.50,  cached: 0.03,  reasoning: 3.75,   cache_creation: 0.375 },
  "gemini-3.5-flash-high":         { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  },
  "gemini-3-flash-preview":        { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  },
  "gemini-3-pro-preview":         { input: 2.00,  output: 12.00, cached: 0.25,  reasoning: 18.00,  cache_creation: 2.00  },
  "gemini-3.1-pro-low":           { input: 2.00,  output: 12.00, cached: 0.25,  reasoning: 18.00,  cache_creation: 2.00  },
  "gemini-3.1-pro-high":          { input: 4.00,  output: 18.00, cached: 0.50,  reasoning: 27.00,  cache_creation: 4.00  },
  "gemini-pro-agent":             { input: 4.00,  output: 18.00, cached: 0.50,  reasoning: 27.00,  cache_creation: 4.00  },
  "gemini-3-flash-agent":         { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  },
  "gemini-3.5-flash-low":         { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  },
  "gemini-3.5-flash-extra-low":   { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  },
  "gemini-3-flash":               { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  },
  "gemini-2.5-pro":               { input: 2.00,  output: 12.00, cached: 0.25,  reasoning: 18.00,  cache_creation: 2.00  },
  "gemini-2.5-flash":             { input: 0.30,  output: 2.50,  cached: 0.03,  reasoning: 3.75,   cache_creation: 0.30  },
  "gemini-2.5-flash-lite":        { input: 0.15,  output: 1.25,  cached: 0.015, reasoning: 1.875,  cache_creation: 0.15  },

  // === Qwen ===
  "qwen3-coder-plus":             { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  },
  "qwen3-coder-flash":            { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },

  // === Kimi ===
  // Official platform.kimi.ai: cache-hit / cache-miss / output per 1M tokens
  "kimi-k3":                      { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 15.00,  cache_creation: 3.00  },
  "k3":                           { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 15.00,  cache_creation: 3.00  },
  "kimi-k2.7-code":               { input: 0.95,  output: 4.00,  cached: 0.19,  reasoning: 4.00,   cache_creation: 0.95  },
  "kimi-k2.7-code-highspeed":     { input: 1.90,  output: 8.00,  cached: 0.38,  reasoning: 8.00,   cache_creation: 1.90  },
  "kimi-for-coding":              { input: 0.95,  output: 4.00,  cached: 0.19,  reasoning: 4.00,   cache_creation: 0.95  },
  "kimi-for-coding-highspeed":    { input: 1.90,  output: 8.00,  cached: 0.38,  reasoning: 8.00,   cache_creation: 1.90  },
  "kimi-k2":                      { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  },
  "kimi-k2-thinking":             { input: 1.50,  output: 6.00,  cached: 0.75,  reasoning: 9.00,   cache_creation: 1.50  },
  "kimi-k2.5":                    { input: 1.20,  output: 4.80,  cached: 0.60,  reasoning: 7.20,   cache_creation: 1.20  },
  "kimi-k2.5-thinking":           { input: 1.80,  output: 7.20,  cached: 0.90,  reasoning: 10.80,  cache_creation: 1.80  },
  "kimi-k2.6":                    { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  },
  "kimi-latest":                  { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  },

  // === DeepSeek ===
  "deepseek-chat":                { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-reasoner":            { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-r1":                  { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-v3.2-chat":           { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-v3.2-reasoner":       { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-v4-flash":            { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-v4.1-flash":          { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-flash":               { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  },
  "deepseek-v4-pro":              { input: 0.435, output: 0.87,  cached: 0.003625, reasoning: 0.87,  cache_creation: 0.435 },

  // === GLM ===
  "glm-4.6":                      { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },
  "glm-4.6v":                     { input: 0.75,  output: 3.00,  cached: 0.375, reasoning: 4.50,   cache_creation: 0.75  },
  "glm-4.7":                      { input: 0.75,  output: 3.00,  cached: 0.375, reasoning: 4.50,   cache_creation: 0.75  },
  "glm-5":                        { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  },

  // === MiniMax ===
  "MiniMax-M3":                   { input: 0.30,  output: 1.20,  cached: 0.06,  reasoning: 1.80,   cache_creation: 0.30  },
  "MiniMax-M2.1":                 { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },
  "MiniMax-M2.5":                 { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },
  "MiniMax-M2.7":                 { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },
  "minimax-m2.1":                 { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },
  "minimax-m2.5":                 { input: 0.60,  output: 2.40,  cached: 0.30,  reasoning: 3.60,   cache_creation: 0.60  },

  // === Grok ===
  "grok-code-fast-1":             { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },

  // === Muse (Meta Model API) ===
  // Rates from https://dev.meta.ai/docs/pricing-rate-limits (contributor tier:
  // cheaper, Meta may train on the data).
  "muse-spark-1.3":                { input: 1.25, output: 4.25, cached: 0.15,  reasoning: 4.25,   cache_creation: 0 },
  "muse-spark-1.2":                { input: 1.25, output: 4.25, cached: 0.15,  reasoning: 4.25,   cache_creation: 0 },
  "muse-spark-1.1":                { input: 1.25, output: 4.25, cached: 0.15,  reasoning: 4.25,   cache_creation: 0 },
  "muse-spark-1.3-contributor":    { input: 0.10, output: 0.20, cached: 0.002, reasoning: 0.20,   cache_creation: 0 },
  "muse-spark-1.2-contributor":    { input: 0.10, output: 0.20, cached: 0.002, reasoning: 0.20,   cache_creation: 0 },

  // === OpenRouter fallback ===
  "auto":                         { input: 2.00,  output: 8.00,  cached: 1.00,  reasoning: 12.00,  cache_creation: 2.00  },

  // === Misc ===
  "oswe-vscode-prime":            { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  },
  "gpt-oss-120b-medium":          { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  },
  "vision-model":                 { input: 1.50,  output: 6.00,  cached: 0.75,  reasoning: 9.00,   cache_creation: 1.50  },
  "coder-model":                  { input: 1.50,  output: 6.00,  cached: 0.75,  reasoning: 9.00,   cache_creation: 1.50  },
};

/**
 * Provider-specific pricing overrides.
 * Only include entries where price DIFFERS from MODEL_PRICING.
 * Keyed by provider alias (cc, cx, gc, gh, ...) or provider id (openai, anthropic, ...).
 */
export const PROVIDER_PRICING = {
  // FunTokenAPI — effective_* rates from GET /ide/api/v1/models (2026-11 snapshot).
  // The gateway bills in credits (1 credit = 1 CNY, points_per_yuan = 1) and the
  // effective_* fields already carry the per-model cost_rate, so they are the real
  // charged price; the raw prompt/completion_* fields are the undiscounted list price.
  "funtoken-api": {
    "GLM-flash-discount": { input: 0.16, output: 0.56, cached: 0.046, reasoning: 0.56, cache_creation: 0 },
    "deepseek-flash-discount": { input: 0.7, output: 2.8, cached: 0.014, reasoning: 2.8, cache_creation: 0 },
    "deepseek-41-flash-1017": { input: 1, output: 4, cached: 0.02, reasoning: 4, cache_creation: 0 },
    "deepseek-flash": { input: 1, output: 4, cached: 0.02, reasoning: 4, cache_creation: 0 },
    "deepseek-pro": { input: 4.95, output: 14.85, cached: 0.165, reasoning: 14.85, cache_creation: 0 },
    "glm-flash": { input: 0.48, output: 1.68, cached: 0.138, reasoning: 1.68, cache_creation: 0 },
    "glm-base": { input: 2.4, output: 8.4, cached: 0.6, reasoning: 8.4, cache_creation: 0 },
    "MIMO-base": { input: 0.8, output: 1.6, cached: 0.016, reasoning: 1.6, cache_creation: 0 },
    "MIMO-pro": { input: 2.4, output: 4.8, cached: 0.02, reasoning: 4.8, cache_creation: 0 },
    "kimi-k3.1-pro": { input: 8.45, output: 44.2, cached: 0.845, reasoning: 44.2, cache_creation: 16.9 },
    "qwen-flash": { input: 0.68, output: 2.295, cached: 0.085, reasoning: 2.295, cache_creation: 1.0625 },
    "qwen-max": { input: 8.4, output: 25.2, cached: 1.05, reasoning: 25.2, cache_creation: 10.5 },
    "longcat-2.5": { input: 0.6, output: 2.4, cached: 0.012, reasoning: 2.4, cache_creation: 0 },
    "stepfun-5-preview": { input: 5.25, output: 15, cached: 0.525, reasoning: 15, cache_creation: 0 },
    "hy4": { input: 3.3, output: 9.9, cached: 0.165, reasoning: 9.9, cache_creation: 0 },
    "minimax-m3.1-flash": { input: 0.5, output: 2, cached: 0.05, reasoning: 2, cache_creation: 0 },
  },
  // GitHub Copilot (gh) — explicit override, matches canonical gpt-5.3-codex rate
  gh: {
    "gpt-5.3-codex": { input: 1.75, output: 14.00, cached: 0.175, reasoning: 14.00, cache_creation: 1.75 },
  },
  // TokenRouter — exact rates from https://api.tokenrouter.com/api/pricing ($1/1M tokens).
  // Ratio→USD: input = model_ratio×2, output = model_ratio×completion_ratio×2.
  // These override the canonical MODEL_PRICING/PATTERN_PRICING, whose rates often
  // differ from TokenRouter's reseller pricing.
  tokenrouter: {
    "MiniMax-M3": { input: 0.3, output: 1.2, cached: 0.06, reasoning: 1.2 },
    "anthropic/claude-fable-5": { input: 10, output: 50, cached: 1.0, cache_creation: 12.5, reasoning: 50 },
    "anthropic/claude-haiku-4.5": { input: 1.0, output: 5.0, cached: 0.1, cache_creation: 1.25, reasoning: 5.0 },
    "anthropic/claude-opus-4.5": { input: 5.0, output: 25.0, cached: 0.5, cache_creation: 6.25, reasoning: 25.0 },
    "anthropic/claude-opus-4.6": { input: 5.0, output: 25.0, cached: 0.5, cache_creation: 6.25, reasoning: 25.0 },
    "anthropic/claude-opus-4.7": { input: 5.0, output: 25.0, cached: 0.5, cache_creation: 6.25, reasoning: 25.0 },
    "anthropic/claude-opus-4.7-fast": { input: 30, output: 150, cached: 3.0, reasoning: 150 },
    "anthropic/claude-opus-4.8": { input: 5.0, output: 25.0, cached: 0.5, cache_creation: 6.25, reasoning: 25.0 },
    "anthropic/claude-opus-4.8-fast": { input: 10, output: 50, cached: 1.0, cache_creation: 12.5, reasoning: 50 },
    "anthropic/claude-opus-5": { input: 5.0, output: 25.0, cached: 0.5, cache_creation: 6.25, reasoning: 25.0 },
    "anthropic/claude-opus-5-fast": { input: 10, output: 50, cached: 1.0, cache_creation: 12.5, reasoning: 50 },
    "anthropic/claude-sonnet-4": { input: 3.0, output: 15.0, cached: 0.3, cache_creation: 3.75, reasoning: 15.0 },
    "anthropic/claude-sonnet-4.5": { input: 3.0, output: 15.0, cached: 0.3, cache_creation: 3.75, reasoning: 15.0 },
    "anthropic/claude-sonnet-4.6": { input: 3.0, output: 15.0, cached: 0.3, cache_creation: 3.75, reasoning: 15.0 },
    "anthropic/claude-sonnet-5": { input: 2, output: 10, cached: 0.2, reasoning: 10 },
    "claude-opus-4-8-m-aws": { input: 5.0, output: 25.0, cached: 0.5, cache_creation: 6.25, reasoning: 25.0 },
    "deepseek/deepseek-v3.2": { input: 0.26, output: 0.38, cached: 0.13, reasoning: 0.38 },
    "deepseek/deepseek-v4-flash": { input: 0.14, output: 0.28, cached: 0.0028, reasoning: 0.28 },
    "deepseek/deepseek-v4-flash-0731": { input: 0.14, output: 0.28, cached: 0.0028, reasoning: 0.28 },
    "deepseek/deepseek-v4-pro": { input: 0.435, output: 0.87, cached: 0.003625, reasoning: 0.87 },
    "ex/gpt-5.4": { input: 2.5, output: 15.0, cached: 0.25, reasoning: 15.0 },
    "google/gemini-2.5-flash-image": { input: 0.3, output: 2.5, reasoning: 2.5 },
    "google/gemini-3-flash-preview": { input: 0.5, output: 3.0, cached: 0.05, cache_creation: 0.08333, reasoning: 3.0 },
    "google/gemini-3-pro-image-preview": { input: 2, output: 12, reasoning: 12 },
    "google/gemini-3.1-flash-image-preview": { input: 0.5, output: 3.0, reasoning: 3.0 },
    "google/gemini-3.1-flash-lite-image": { input: 0.25, output: 1.5, reasoning: 1.5 },
    "google/gemini-3.1-pro-preview": { input: 2, output: 12, cached: 0.2, cache_creation: 0.375, reasoning: 12 },
    "google/gemini-3.5-flash": { input: 1.5, output: 9.0, cached: 0.15, cache_creation: 0.08333, reasoning: 9.0 },
    "google/gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cached: 0.03, cache_creation: 0.08333, reasoning: 2.5 },
    "google/gemini-3.6-flash": { input: 1.5, output: 7.5, cached: 0.15, cache_creation: 0.08333, reasoning: 7.5 },
    "google/gemini-embedding-2": { input: 1.0, output: 6.0, cached: 0.1, reasoning: 6.0 },
    "google/gemma-4-26b-a4b-it": { input: 0.06, output: 0.33, reasoning: 0.33 },
    "kling-3.0-turbo": { input: 2.1, output: 2.1, reasoning: 2.1 },
    "microsoft/mai-image-2.5": { input: 5.0, output: 47.0, reasoning: 47.0 },
    "minimax/minimax-m2-her": { input: 0.3, output: 1.2, cached: 0.03, reasoning: 1.2 },
    "minimax/minimax-m2.1": { input: 0.3, output: 1.2, cached: 0.03, reasoning: 1.2 },
    "minimax/minimax-m2.1-highspeed": { input: 0.6, output: 2.4, cached: 0.06, reasoning: 2.4 },
    "minimax/minimax-m2.5": { input: 0.3, output: 1.2, cached: 0.03, reasoning: 1.2 },
    "minimax/minimax-m2.7": { input: 0.3, output: 1.2, cached: 0.06, reasoning: 1.2 },
    "minimax/minimax-m2.7-highspeed": { input: 0.6, output: 2.4, cached: 0.06, reasoning: 2.4 },
    "miromind/mirothinker-1-7-deepresearch": { input: 4, output: 25.0, reasoning: 25.0 },
    "miromind/mirothinker-1-7-deepresearch-mini": { input: 1.25, output: 10.0, reasoning: 10.0 },
    "mistralai/devstral-2512": { input: 0.4, output: 2.0, cached: 0.04, reasoning: 2.0 },
    "mistralai/mistral-medium-3-5": { input: 1.5, output: 7.5, reasoning: 7.5 },
    "mistralai/mistral-small-2603": { input: 0.15, output: 0.6, cached: 0.015, reasoning: 0.6 },
    "mistralai/voxtral-small-24b-2507": { input: 0.1, output: 0.3, cached: 0.01, reasoning: 0.3 },
    "moonshotai/kimi-k2.5": { input: 0.6, output: 3.0, cached: 0.1, reasoning: 3.0 },
    "moonshotai/kimi-k2.6": { input: 0.95, output: 4.0, cached: 0.16, reasoning: 4.0 },
    "moonshotai/kimi-k2.7-code": { input: 0.9286, output: 3.8571, cached: 0.1857, reasoning: 3.8571 },
    "moonshotai/kimi-k3": { input: 3.0, output: 15.0, cached: 0.3, reasoning: 15.0 },
    "nvidia/nemotron-3-super-120b-a12b": { input: 0.3, output: 0.9, cached: 0.1, reasoning: 0.9 },
    "openai/gpt-4o-mini": { input: 0.15, output: 0.6, cached: 0.075, reasoning: 0.6 },
    "openai/gpt-5": { input: 1.25, output: 10.0, cached: 0.125, reasoning: 10.0 },
    "openai/gpt-5-image": { input: 10, output: 40, cached: 2.5, reasoning: 40 },
    "openai/gpt-5-image-mini": { input: 2.5, output: 8.0, cached: 0.25, reasoning: 8.0 },
    "openai/gpt-5-mini": { input: 0.25, output: 2.0, cached: 0.025, reasoning: 2.0 },
    "openai/gpt-5.2": { input: 1.75, output: 14.0, cached: 0.175, reasoning: 14.0 },
    "openai/gpt-5.3-codex": { input: 1.75, output: 14.0, cached: 0.175, reasoning: 14.0 },
    "openai/gpt-5.4": { input: 2.5, output: 15.0, cached: 0.25, reasoning: 15.0 },
    "openai/gpt-5.4-image-2": { input: 8, output: 30.0, cached: 2.0, reasoning: 30.0 },
    "openai/gpt-5.4-mini": { input: 0.75, output: 4.5, cached: 0.075, reasoning: 4.5 },
    "openai/gpt-5.4-nano": { input: 0.2, output: 1.25, cached: 0.02, reasoning: 1.25 },
    "openai/gpt-5.4-pro": { input: 30, output: 180, reasoning: 180 },
    "openai/gpt-5.5": { input: 5.0, output: 30.0, cached: 0.5, reasoning: 30.0 },
    "openai/gpt-5.5-pro": { input: 30, output: 180, reasoning: 180 },
    "openai/gpt-5.6-luna": { input: 0.2, output: 1.2, cached: 0.02, cache_creation: 0.25, reasoning: 1.2 },
    "openai/gpt-5.6-sol": { input: 5.0, output: 30.0, cached: 0.5, cache_creation: 6.25, reasoning: 30.0 },
    "openai/gpt-5.6-terra": { input: 2, output: 12, cached: 0.2, cache_creation: 2.5, reasoning: 12 },
    "openai/gpt-audio": { input: 2.5, output: 10.0, reasoning: 10.0 },
    "openai/gpt-audio-mini": { input: 0.6, output: 2.4, reasoning: 2.4 },
    "openai/gpt-oss-120b": { input: 0.039, output: 0.18, reasoning: 0.18 },
    "qwen/qwen3-coder-next": { input: 0.12, output: 0.75, cached: 0.06, reasoning: 0.75 },
    "qwen/qwen3.5-122b-a10b": { input: 0.26, output: 2.08, reasoning: 2.08 },
    "qwen/qwen3.5-35b-a3b": { input: 0.1625, output: 1.3, reasoning: 1.3 },
    "qwen/qwen3.5-397b-a17b": { input: 0.39, output: 2.34, reasoning: 2.34 },
    "qwen/qwen3.5-9b": { input: 0.1, output: 0.15, reasoning: 0.15 },
    "qwen/qwen3.5-flash": { input: 0.1048, output: 0.4194, reasoning: 0.4194 },
    "qwen/qwen3.5-plus-02-15": { input: 0.26, output: 1.56, reasoning: 1.56 },
    "qwen/qwen3.6-plus": { input: 0.54, output: 3.21, reasoning: 3.21 },
    "qwen/qwen3.7-max": { input: 1.25, output: 3.75, cached: 0.25, reasoning: 3.75 },
    "qwen/qwen3.7-plus": { input: 0.4, output: 1.6, cached: 0.08, reasoning: 1.6 },
    "qwen/qwen3.8-max": { input: 2, output: 6, cached: 0.25, cache_creation: 2.5, reasoning: 6 },
    "qwen3.5-omni-plus": { input: 1.0, output: 5.7143, reasoning: 5.7143 },
    "qwen3.6-flash": { input: 0.171, output: 1.029, cached: 0.017, cache_creation: 0.214, reasoning: 1.029 },
    "sakana/fugu-ultra": { input: 5.0, output: 30.0, cached: 0.5, reasoning: 30.0 },
    "seed-2-0-code-preview-260328": { input: 1.0, output: 6.0, cached: 0.2, cache_creation: 0.008333, reasoning: 6.0 },
    "seed-2-0-lite-260428": { input: 0.5, output: 4.0, cached: 0.1, cache_creation: 0.008333, reasoning: 4.0 },
    "seed-2-0-mini-260428": { input: 0.2, output: 0.8, cached: 0.04, cache_creation: 0.00833, reasoning: 0.8 },
    "seed-2-0-pro-260328": { input: 1.0, output: 6.0, cached: 0.2, cache_creation: 0.008333, reasoning: 6.0 },
    "stepfun/step-3.5-flash": { input: 0.1, output: 0.3, cached: 0.02, reasoning: 0.3 },
    "stepfun/step-3.7-flash": { input: 0.2, output: 1.15, cached: 0.04, reasoning: 1.15 },
    "tencent/hy3-preview": { input: 0.066, output: 0.26, cached: 0.029, reasoning: 0.26 },
    "x-ai/grok-4.1-fast": { input: 0.2, output: 0.5, cached: 0.05, reasoning: 0.5 },
    "x-ai/grok-4.20-beta": { input: 2, output: 6, cached: 0.2, reasoning: 6 },
    "x-ai/grok-4.3": { input: 1.25, output: 2.5, cached: 0.2, reasoning: 2.5 },
    "x-ai/grok-4.5": { input: 2, output: 6, cached: 0.5, reasoning: 6 },
    "x-ai/grok-build-0.1": { input: 1.0, output: 2.0, cached: 0.2, reasoning: 2.0 },
    "xiaomi/mimo-v2-flash": { input: 0.1, output: 0.3, cached: 0.01, reasoning: 0.3 },
    "xiaomi/mimo-v2-omni": { input: 0.4, output: 2.0, cached: 0.08, reasoning: 2.0 },
    "xiaomi/mimo-v2-pro": { input: 1.0, output: 3.0, cached: 0.2, reasoning: 3.0 },
    "xiaomi/mimo-v2.5": { input: 0.4, output: 2.0, cached: 0.08, reasoning: 2.0 },
    "xiaomi/mimo-v2.5-pro": { input: 1.0, output: 3.0, cached: 0.2, reasoning: 3.0 },
    "z-ai/glm-4.5-air": { input: 0.13, output: 0.85, cached: 0.025, reasoning: 0.85 },
    "z-ai/glm-4.6": { input: 0.6, output: 2.2, cached: 0.11, reasoning: 2.2 },
    "z-ai/glm-4.6v": { input: 0.3, output: 0.9, reasoning: 0.9 },
    "z-ai/glm-4.7": { input: 0.6, output: 2.2, cached: 0.11, reasoning: 2.2 },
    "z-ai/glm-5": { input: 1.0, output: 3.2, cached: 0.2, reasoning: 3.2 },
    "z-ai/glm-5-turbo": { input: 1.2, output: 4.0, cached: 0.24, reasoning: 4.0 },
    "z-ai/glm-5.1": { input: 1.05, output: 3.5, cached: 0.525, reasoning: 3.5 },
    "z-ai/glm-5.2": { input: 1.4, output: 4.4, cached: 0.26, reasoning: 4.4 },
    "z-ai/glm-5.3-free": { input: 0, output: 0, cached: 0, reasoning: 0 },
  },
};

/**
 * Pattern-based pricing fallback — matched when no exact model entry found.
 * Patterns use simple glob: "*" matches any substring.
 * First match wins — order matters.
 */
export const PATTERN_PRICING = [
  // --- Codex variants ---
  { pattern: "*-codex-xhigh",   pricing: { input: 10.00, output: 40.00, cached: 5.00,  reasoning: 60.00,  cache_creation: 10.00 } },
  { pattern: "*-codex-high",    pricing: { input: 8.00,  output: 32.00, cached: 4.00,  reasoning: 48.00,  cache_creation: 8.00  } },
  { pattern: "*-codex-max",     pricing: { input: 8.00,  output: 32.00, cached: 4.00,  reasoning: 48.00,  cache_creation: 8.00  } },
  { pattern: "*-codex-mini-*",  pricing: { input: 1.50,  output: 6.00,  cached: 0.75,  reasoning: 9.00,   cache_creation: 1.50  } },
  { pattern: "*-codex-mini",    pricing: { input: 1.50,  output: 6.00,  cached: 0.75,  reasoning: 9.00,   cache_creation: 1.50  } },
  { pattern: "*-codex-low",     pricing: { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  } },
  { pattern: "*-codex-none",    pricing: { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  } },
  { pattern: "*-codex-spark",   pricing: { input: 3.00,  output: 12.00, cached: 0.30,  reasoning: 12.00,  cache_creation: 3.00  } },
  { pattern: "codex-*",         pricing: { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  } },
  { pattern: "*-codex",         pricing: { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  } },

  // --- Claude ---
  { pattern: "claude-opus-*",   pricing: { input: 5.00,  output: 25.00, cached: 0.50,  reasoning: 25.00,  cache_creation: 6.25  } },
  { pattern: "claude-sonnet-*", pricing: { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 15.00,  cache_creation: 3.75  } },
  { pattern: "claude-haiku-*",  pricing: { input: 1.00,  output: 5.00,  cached: 0.10,  reasoning: 5.00,   cache_creation: 1.25  } },
  { pattern: "claude-*",        pricing: { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 15.00,  cache_creation: 3.75  } },

  // --- Gemini (specific first, generic last) ---
  { pattern: "gemini-*-flash-lite", pricing: { input: 0.15, output: 1.25, cached: 0.015, reasoning: 1.875, cache_creation: 0.15 } },
  { pattern: "gemini-*-flash",  pricing: { input: 0.30,  output: 2.50,  cached: 0.03,  reasoning: 3.75,   cache_creation: 0.30  } },
  { pattern: "gemini-*-pro",    pricing: { input: 2.00,  output: 12.00, cached: 0.25,  reasoning: 18.00,  cache_creation: 2.00  } },
  { pattern: "gemini-3-*",      pricing: { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  } },
  { pattern: "gemini-2.5-*",    pricing: { input: 0.30,  output: 2.50,  cached: 0.03,  reasoning: 3.75,   cache_creation: 0.30  } },
  { pattern: "gemini-*",        pricing: { input: 0.50,  output: 3.00,  cached: 0.03,  reasoning: 4.50,   cache_creation: 0.50  } },

  // --- GPT (specific first, generic last) ---
  { pattern: "gpt-5.6-*",       pricing: { input: 2.50,  output: 15.00, cached: 0.25,  reasoning: 15.00,  cache_creation: 2.50  } },
  { pattern: "gpt-5.3-*",       pricing: { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  } },
  { pattern: "gpt-5.2-*",       pricing: { input: 1.75,  output: 14.00, cached: 0.175, reasoning: 14.00,  cache_creation: 1.75  } },
  { pattern: "gpt-5.1-*",       pricing: { input: 1.25,  output: 10.00, cached: 0.625, reasoning: 10.00,  cache_creation: 1.25  } },
  { pattern: "gpt-5-*",         pricing: { input: 1.25,  output: 10.00, cached: 0.625, reasoning: 10.00,  cache_creation: 1.25  } },
  { pattern: "gpt-5*",          pricing: { input: 1.25,  output: 10.00, cached: 0.625, reasoning: 10.00,  cache_creation: 1.25  } },
  { pattern: "gpt-4o-*",        pricing: { input: 0.15,  output: 0.60,  cached: 0.075, reasoning: 0.90,   cache_creation: 0.15  } },
  { pattern: "gpt-4o",          pricing: { input: 2.50,  output: 10.00, cached: 1.25,  reasoning: 15.00,  cache_creation: 2.50  } },
  { pattern: "gpt-4*",          pricing: { input: 2.50,  output: 10.00, cached: 1.25,  reasoning: 15.00,  cache_creation: 2.50  } },

  // --- o1 / o-series ---
  { pattern: "o1-*",            pricing: { input: 3.00,  output: 12.00, cached: 1.50,  reasoning: 18.00,  cache_creation: 3.00  } },
  { pattern: "o1",              pricing: { input: 15.00, output: 60.00, cached: 7.50,  reasoning: 90.00,  cache_creation: 15.00 } },
  { pattern: "o3-*",            pricing: { input: 10.00, output: 40.00, cached: 5.00,  reasoning: 60.00,  cache_creation: 10.00 } },
  { pattern: "o4-*",            pricing: { input: 2.00,  output: 8.00,  cached: 1.00,  reasoning: 12.00,  cache_creation: 2.00  } },

  // --- Qwen ---
  { pattern: "qwen3-coder-*",   pricing: { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  } },
  { pattern: "qwen*-coder-*",   pricing: { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  } },
  { pattern: "qwen*",           pricing: { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  } },

  // --- Kimi ---
  { pattern: "kimi-*-thinking",  pricing: { input: 1.80,  output: 7.20,  cached: 0.90,  reasoning: 10.80,  cache_creation: 1.80  } },
  { pattern: "kimi-k3*",        pricing: { input: 3.00,  output: 15.00, cached: 0.30,  reasoning: 15.00,  cache_creation: 3.00  } },
  { pattern: "kimi-k2*",        pricing: { input: 1.20,  output: 4.80,  cached: 0.60,  reasoning: 7.20,   cache_creation: 1.20  } },
  { pattern: "kimi-*",          pricing: { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  } },

  // --- DeepSeek ---
  { pattern: "deepseek-*reasoner*", pricing: { input: 0.14, output: 0.28, cached: 0.0028, reasoning: 0.28, cache_creation: 0.14 } },
  { pattern: "deepseek-r*",     pricing: { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  } },
  { pattern: "deepseek-v*",     pricing: { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  } },
  { pattern: "deepseek-*",      pricing: { input: 0.14,  output: 0.28,  cached: 0.0028, reasoning: 0.28,   cache_creation: 0.14  } },

  // --- GLM ---
  { pattern: "glm-5*",          pricing: { input: 1.00,  output: 4.00,  cached: 0.50,  reasoning: 6.00,   cache_creation: 1.00  } },
  { pattern: "glm-4*",          pricing: { input: 0.75,  output: 3.00,  cached: 0.375, reasoning: 4.50,   cache_creation: 0.75  } },
  { pattern: "glm-*",           pricing: { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  } },

  // --- MiniMax ---
  { pattern: "MiniMax-*",       pricing: { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  } },
  { pattern: "minimax-*",       pricing: { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  } },

  // --- Grok ---
  { pattern: "grok-code-*",     pricing: { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  } },
  { pattern: "grok-*",          pricing: { input: 0.50,  output: 2.00,  cached: 0.25,  reasoning: 3.00,   cache_creation: 0.50  } },
];

/**
 * Match a model ID against a glob pattern (* = wildcard). Case-insensitive:
 * registry ids mix casing (e.g. "MiniMax-M2.5" vs "minimax-m2.5").
 */
export function matchPattern(pattern, model) {
  const regex = new RegExp("^" + pattern.split("*").map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i");
  return regex.test(model);
}

/**
 * Resolve pricing for a model using the 4-step fallback chain:
 *   1. PROVIDER_PRICING[provider][model]
 *   2. free namespace (upstream bills $0)
 *   3. MODEL_PRICING[model]
 *   4. PATTERN_PRICING (glob match)
 *
/**
 * models.dev 官方开放 API 地址
 */
export const MODELS_DEV_URL = "https://models.dev/api.json";

export type UsageTokenRates = {
  input: number;
  output: number;
  cached?: number;
  reasoning?: number;
  cache_creation?: number;
};

export type UsageRate = {
  rates: UsageTokenRates;
  currency: "USD" | "CNY";
  source: string;
  model: string;
  date?: string;
  tiers?: { aboveInputTokens: number; rates: UsageTokenRates }[];
};

type UsageModel = { canonical?: string; rate?: UsageRate };

export type UsagePricingSnapshot = {
  date: string;
  byProvider: Record<string, Record<string, UsageModel | null>>;
  reference: Record<string, UsageRate | null>;
};

export type UsagePricingCatalog = {
  latest: UsagePricingSnapshot | null;
  byDate: Readonly<Record<string, UsagePricingSnapshot | undefined>>;
};

export type UsageRateQuery = {
  provider?: string | null;
  model: string;
  timestamp: string;
  allowChannel?: boolean;
  live?: boolean;
};

// Each lab uses a designated first-party, standard API catalog
const OFFICIAL_USAGE_LABS: Record<string, string> = {
  openai: "openai", anthropic: "anthropic", google: "google", deepseek: "deepseek",
  zai: "zhipuai", minimax: "minimax", moonshotai: "moonshotai", mistral: "mistral",
  meta: "meta", alibaba: "alibaba", xai: "xai", xiaomi: "xiaomi", stepfun: "stepfun",
};

const USAGE_CATALOG_PROVIDERS: Record<string, string> = {
  claude: "anthropic", gemini: "google", "opencode-zen": "opencode", "xiaomi-mimo": "xiaomi",
};

// The FunToken model list identifies these models by version; the reference still needs a matching lab rate
const FUNTOKEN_CANONICAL: Record<string, string> = {
  "glm-flash-discount": "zhipuai/glm-5.3-flash", "glm-flash": "zhipuai/glm-5.3-flash",
  "glm-base": "zhipuai/glm-5.3", "deepseek-flash-discount": "deepseek/deepseek-v4.1-flash-1017",
  "deepseek-41-flash-1017": "deepseek/deepseek-v4.1-flash-1017",
  "mimo-base": "xiaomi/mimo-v2.6-flash", "mimo-pro": "xiaomi/mimo-v2.6-pro",
  "kimi-k3.1-pro": "moonshotai/kimi-k3.1-pro", "minimax-m3.1-flash": "minimax/minimax-m3.1-flash",
};

const validRate = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function pricingRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseUsageTokenRates(cost: Record<string, unknown>): UsageTokenRates | null {
  if (!validRate(cost.input) || !validRate(cost.output)) return null;
  const rates: UsageTokenRates = { input: cost.input, output: cost.output };
  const cached = cost.cache_read ?? cost.cached;
  const cacheCreation = cost.cache_write ?? cost.cache_creation;
  if ([cached, cacheCreation, cost.reasoning].some((value) => value !== undefined && !validRate(value))) return null;
  if (validRate(cached)) rates.cached = cached;
  if (validRate(cost.reasoning)) rates.reasoning = cost.reasoning;
  if (validRate(cacheCreation)) rates.cache_creation = cacheCreation;
  return rates;
}

function parseUsageRate(rawCost: unknown, provider: string, model: string, date: string): UsageRate | undefined {
  const cost = pricingRecord(rawCost);
  const rates = cost && parseUsageTokenRates(cost);
  if (!rates) return undefined;
  const rate: UsageRate = { rates, currency: "USD", source: `models.dev:${provider}`, model, date };
  const legacyTier = pricingRecord(cost.context_over_200k);
  if (cost.tiers !== undefined && !Array.isArray(cost.tiers)) return undefined;
  const tiers: unknown[] = Array.isArray(cost.tiers) && cost.tiers.length ? cost.tiers : legacyTier
    ? [{ ...legacyTier, tier: { type: "context", size: 200_000 } }]
    : [];
  const parsedTiers = new Map<number, UsageTokenRates>();
  for (const value of tiers) {
    const tier = pricingRecord(value);
    const tierRates = tier && parseUsageTokenRates(tier);
    const boundary = pricingRecord(tier?.tier);
    const size = boundary?.size;
    if (!tierRates || (boundary?.type ?? "context") !== "context" ||
      typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) return undefined;
    // xAI bills at its prompt boundary; Google and OpenAI bill above the boundary
    const above = size - (provider === "xai" ? 1 : 0);
    if (parsedTiers.has(above)) return undefined;
    parsedTiers.set(above, tierRates);
  }
  if (parsedTiers.size) {
    rate.tiers = [...parsedTiers].sort(([a], [b]) => a - b)
      .map(([aboveInputTokens, rates]) => ({ aboveInputTokens, rates }));
  }
  return rate;
}

export function parseUsagePricingSnapshot(rawData: unknown, date: string): UsagePricingSnapshot {
  const byProvider: UsagePricingSnapshot["byProvider"] = Object.create(null);
  const reference: UsagePricingSnapshot["reference"] = Object.create(null);
  const canonicalRates = new Map<string, { rate: UsageRate | null; rank: number }>();
  const officialNames = new Map<string, string | null>();
  const qualifiedNames = new Map<string, string | null>();

  function registerName(names: Map<string, string | null>, name: string, canonical: string) {
    if (!names.has(name)) names.set(name, canonical);
    else if (names.get(name) !== canonical) names.set(name, null);
  }

  for (const [providerKey, entry] of Object.entries(pricingRecord(rawData) ?? {})) {
    const provider = providerKey.toLowerCase();
    const lab = Object.hasOwn(OFFICIAL_USAGE_LABS, provider) ? OFFICIAL_USAGE_LABS[provider] : undefined;
    const models = byProvider[provider] = Object.create(null);
    for (const [modelId, value] of Object.entries(pricingRecord(pricingRecord(entry)?.models) ?? {})) {
      const model = pricingRecord(value);
      if (!model) continue;
      const id = modelId.toLowerCase();
      const explicit = typeof model.canonical_model_id === "string" && model.canonical_model_id.includes("/")
        ? model.canonical_model_id.toLowerCase()
        : undefined;
      const canonical = explicit ?? (lab && !id.includes("/") ? `${lab}/${id}` : undefined);
      const rate = parseUsageRate(model.cost, provider, modelId, date);
      models[id] = Object.hasOwn(models, id) ? null : { canonical, rate };
      if (explicit && id.includes("/") && id.split("/", 1)[0] === explicit.split("/", 1)[0]) {
        registerName(qualifiedNames, id, explicit);
      }
      if (!lab || !canonical?.startsWith(`${lab}/`)) continue;
      registerName(officialNames, id, canonical);
      registerName(officialNames, canonical.slice(lab.length + 1), canonical);
      if (!rate) continue;

      const rank = Number(model.status !== "deprecated") * 2 + Number(id === canonical.slice(lab.length + 1));
      const current = canonicalRates.get(canonical);
      if (!current || rank > current.rank) {
        canonicalRates.set(canonical, { rate: { ...rate, model: canonical }, rank });
      } else if (rank === current.rank && current.rate &&
        (JSON.stringify(current.rate.rates) !== JSON.stringify(rate.rates) ||
          JSON.stringify(current.rate.tiers) !== JSON.stringify(rate.tiers))) {
        canonicalRates.set(canonical, { rate: null, rank });
      }
    }
  }

  for (const [canonical, { rate }] of canonicalRates) reference[canonical] = rate;
  for (const [name, canonical] of [...officialNames, ...qualifiedNames]) {
    if (!Object.hasOwn(reference, name)) reference[name] = canonical ? canonicalRates.get(canonical)?.rate ?? null : null;
  }
  return { date, byProvider, reference };
}

export function usagePricingDate(timestamp: string): string | undefined {
  const instant = new Date(timestamp);
  return Number.isFinite(instant.valueOf()) ? instant.toISOString().slice(0, 10) : undefined;
}

export function resolveKnownFreeUsageRate(provider: string | null | undefined, model: string): UsageRate | null {
  const id = model?.trim().toLowerCase();
  if (!provider || !id) return null;
  // OpenRouter's documented `:free` variant has no token charge
  if ((provider === "cline" && isFreeModel(id)) || (provider === "openrouter" && id.endsWith(":free")) ||
    provider === "mimo-free" || provider === "opencode" || provider === "openminds") {
    return { rates: ZERO_PRICING, currency: "USD", source: `provider:${provider}:free`, model: id };
  }
  return null;
}

export function resolveUsageRates(catalog: UsagePricingCatalog, query: UsageRateQuery): {
  reference: UsageRate | null;
  channel: UsageRate | null;
} {
  const date = usagePricingDate(query.timestamp);
  const model = query.model.trim().toLowerCase();
  if (!date || !model) return { reference: null, channel: null };

  const provider = query.provider?.toLowerCase() || "";
  const catalogProvider = Object.hasOwn(USAGE_CATALOG_PROVIDERS, provider) ? USAGE_CATALOG_PROVIDERS[provider] : provider;
  const snapshot = catalog.byDate[date] ?? (query.live && catalog.latest?.date <= date ? catalog.latest : null);
  const providerModels = snapshot?.byProvider[catalogProvider];
  const qualifiedPrefix = `${catalogProvider}/`;
  const providerModelId = providerModels && Object.hasOwn(providerModels, model) ? model :
    model.startsWith(qualifiedPrefix) ? model.slice(qualifiedPrefix.length) : model;
  const servedModel = providerModels && Object.hasOwn(providerModels, providerModelId) ? providerModels[providerModelId] : undefined;
  const documentedModel = provider === "funtoken-api" && Object.hasOwn(FUNTOKEN_CANONICAL, model)
    ? FUNTOKEN_CANONICAL[model] : undefined;
  const identifiedModel = provider === "openrouter" && model.endsWith(":free") ? model.slice(0, -5) : model;
  const canonical = servedModel?.canonical ?? documentedModel ?? (provider !== "funtoken-api" &&
    (!servedModel || model.includes("/")) ? identifiedModel : undefined);
  const references = snapshot?.reference;
  const reference = servedModel !== null && canonical && references && Object.hasOwn(references, canonical)
    ? references[canonical] : null;
  if (!provider || query.allowChannel === false) return { reference, channel: null };

  const free = resolveKnownFreeUsageRate(provider, model);
  if (free) return { reference, channel: free };
  if (servedModel?.rate && provider !== "funtoken-api") return { reference, channel: servedModel.rate };

  if (query.live && (provider === "funtoken-api" || provider === "tokenrouter")) {
    const entries: Record<string, UsageTokenRates> = PROVIDER_PRICING[provider];
    const key = Object.keys(entries).find((key) => key.toLowerCase() === model);
    if (key) {
      const currency = provider === "funtoken-api" ? "CNY" : "USD";
      return { reference, channel: { rates: entries[key], currency, source: `provider:${provider}`, model: key } };
    }
  }
  return { reference, channel: null };
}

/**
 * 官方直营或首要维护的提供商标识集合，在通用模型名称发生冲突时享有优先覆盖权
 */
const PRIMARY_PROVIDERS = new Set([
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "zhipuai",
  "minimax",
  "moonshotai",
  "mistral",
  "meta",
  "alibaba",
  "qwen",
]);

/**
 * 内存中持有的 models.dev 定价运行时缓存
 */
let runtimeModelsDevCache = null;

/**
 * 设置 models.dev 定价的运行时缓存对象
 *
 * @param {object} cache 提纯后的定价缓存数据
 */
export function setRuntimePricingCache(cache) {
  runtimeModelsDevCache = cache;
}

/**
 * 获取当前持有的 models.dev 定价运行时缓存对象
 *
 * @returns {object|null} 运行时缓存对象
 */
export function getRuntimePricingCache() {
  return runtimeModelsDevCache;
}

/**
 * 将 models.dev 的原始全量 JSON 数据解析并提纯为极轻量的定价缓存结构
 * 仅保留计算费用所需的输入、输出与缓存费率，去除描述、日期等庞大冗余信息
 *
 * @param {object} rawData 从 models.dev 获取的原始 JSON 对象
 * @returns {object} 提纯后的定价缓存，包含 byProvider、byModel、modelCount 和 lastUpdated
 */
export function parseModelsDevData(rawData) {
  if (!rawData || typeof rawData !== "object") {
    return {
      byProvider: {},
      byModel: {},
      modelCount: 0,
      lastUpdated: new Date().toISOString(),
    };
  }

  const byProvider = {};
  const byModel = {};
  const uniqueModels = new Set();

  for (const [providerRawKey, providerVal] of Object.entries(rawData)) {
    if (!providerVal || typeof providerVal !== "object" || !(providerVal as any).models) {
      continue;
    }

    const providerKey = String(providerRawKey).toLowerCase();
    if (!byProvider[providerKey]) {
      byProvider[providerKey] = {};
    }

    const isPrimary = PRIMARY_PROVIDERS.has(providerKey);

    for (const [modelRawKey, modelVal] of Object.entries((providerVal as any).models)) {
      if (!modelVal || typeof modelVal !== "object") continue;

      const cost = (modelVal as any).cost;
      if (!cost || typeof cost !== "object") continue;

      const input = typeof cost.input === "number" ? cost.input : 0;
      const output = typeof cost.output === "number" ? cost.output : 0;
      const cached = typeof cost.cache_read === "number"
        ? cost.cache_read
        : (typeof cost.cached === "number" ? cost.cached : input);
      const cacheCreation = typeof cost.cache_write === "number"
        ? cost.cache_write
        : (typeof cost.cache_creation === "number" ? cost.cache_creation : input);
      const reasoning = typeof cost.reasoning === "number" ? cost.reasoning : output;

      const pricingObj = {
        input,
        output,
        cached,
        reasoning,
        cache_creation: cacheCreation,
      };

      const modelId = String(modelRawKey);
      const modelIdLower = modelId.toLowerCase();
      const baseModel = modelId.includes("/") ? modelId.split("/").pop() : modelId;
      const baseModelLower = baseModel.toLowerCase();

      // 记录到当前 provider
      byProvider[providerKey][modelId] = pricingObj;
      byProvider[providerKey][modelIdLower] = pricingObj;
      byProvider[providerKey][baseModel] = pricingObj;
      byProvider[providerKey][baseModelLower] = pricingObj;

      uniqueModels.add(modelIdLower);

      // 记录到全局规范模型映射
      const canonicalId = (modelVal as any).canonical_model_id ? String((modelVal as any).canonical_model_id) : null;
      if (canonicalId) {
        const canonicalLower = canonicalId.toLowerCase();
        const canonicalBase = canonicalId.includes("/") ? canonicalId.split("/").pop() : canonicalId;
        const canonicalBaseLower = canonicalBase.toLowerCase();

        byModel[canonicalId] = pricingObj;
        byModel[canonicalLower] = pricingObj;
        if (!byModel[canonicalBase] || isPrimary) {
          byModel[canonicalBase] = pricingObj;
          byModel[canonicalBaseLower] = pricingObj;
        }
      }

      // 按基础模型名称归一（若冲突，官方直营提供商享有优先覆盖权）
      if (!byModel[modelId] || isPrimary) {
        byModel[modelId] = pricingObj;
        byModel[modelIdLower] = pricingObj;
      }
      if (!byModel[baseModel] || isPrimary) {
        byModel[baseModel] = pricingObj;
        byModel[baseModelLower] = pricingObj;
      }
    }
  }

  return {
    byProvider,
    byModel,
    modelCount: uniqueModels.size,
    lastUpdated: new Date().toISOString(),
  };
}

/**
 * Resolve pricing for a model using the 5-step fallback chain:
 *   1. free namespace (upstream bills $0)
 *   2. PROVIDER_PRICING[provider][model] (models.dev cache first, then static)
 *   3. MODEL_PRICING[model] (models.dev cache first, then static)
 *   4. PATTERN_PRICING (glob match)
 *   5. null
 *
 * @param {string} provider
 * @param {string} model
 * @returns {object|null}
 */
export function getPricingForModel(provider, model) {
  if (!model) return null;

  // 1. Free namespaces bill $0 regardless of the model name behind them.
  if (isFreeModel(model)) return ZERO_PRICING;

  const baseModel = model.includes("/") ? model.split("/").pop() : model;
  const modelLower = String(model).toLowerCase();
  const baseModelLower = String(baseModel).toLowerCase();
  const providerLower = provider ? String(provider).toLowerCase() : null;

  // 2. Provider-specific override (models.dev 运行时缓存优先，随后回退至静态 PROVIDER_PRICING)
  if (providerLower && runtimeModelsDevCache?.byProvider?.[providerLower]) {
    const provCache = runtimeModelsDevCache.byProvider[providerLower];
    const match = provCache[model] || provCache[modelLower] || provCache[baseModel] || provCache[baseModelLower];
    if (match) return match;
  }
  if (provider && PROVIDER_PRICING[provider]?.[model]) {
    return PROVIDER_PRICING[provider][model];
  }

  // 3. Canonical model pricing (models.dev 运行时缓存优先，随后回退至静态 MODEL_PRICING)
  if (runtimeModelsDevCache?.byModel) {
    const modCache = runtimeModelsDevCache.byModel;
    const match = modCache[baseModel] || modCache[baseModelLower] || modCache[model] || modCache[modelLower];
    if (match) return match;
  }
  if (MODEL_PRICING[baseModel]) return MODEL_PRICING[baseModel];
  if (MODEL_PRICING[model]) return MODEL_PRICING[model];

  // 4. Pattern match
  for (const { pattern, pricing } of PATTERN_PRICING) {
    if (matchPattern(pattern, baseModel) || matchPattern(pattern, model)) {
      return pricing;
    }
  }

  return null;
}

/**
 * Get all provider pricing (for UI / API).
 * Returns PROVIDER_PRICING — consumers should fall back to MODEL_PRICING for unlisted models.
 */
export function getDefaultPricing() {
  return PROVIDER_PRICING;
}

/**
 * Format cost for display
 * @param {number} cost
 * @returns {string}
 */
export function formatCost(cost) {
  if (cost === null || cost === undefined || isNaN(cost)) return "$0.00";
  return `$${cost.toFixed(2)}`;
}

/**
 * Calculate cost from tokens and pricing
 * @param {object} tokens
 * @param {object} pricing
 * @returns {number} cost in dollars
 */
export function calculateCostFromTokens(tokens, pricing) {
  if (!tokens || !pricing) return 0;

  let cost = 0;

  const inputTokens = tokens.prompt_tokens || tokens.input_tokens || 0;
  const cachedTokens = tokens.cached_tokens || tokens.cache_read_input_tokens || 0;
  const cacheCreationTokens = tokens.cache_creation_input_tokens || 0;
  // prompt_tokens is cache-inclusive (see canonicalizeUsage): cached + cache_creation
  // are subsets, so subtract both to avoid charging them at the full input rate.
  const nonCachedInput = Math.max(0, inputTokens - cachedTokens - cacheCreationTokens);

  cost += nonCachedInput * (pricing.input / 1000000);

  if (cachedTokens > 0) {
    cost += cachedTokens * ((pricing.cached || pricing.input) / 1000000);
  }

  const outputTokens = tokens.completion_tokens || tokens.output_tokens || 0;
  cost += outputTokens * (pricing.output / 1000000);

  const reasoningTokens = tokens.reasoning_tokens || 0;
  if (reasoningTokens > 0) {
    cost += reasoningTokens * ((pricing.reasoning || pricing.output) / 1000000);
  }

  if (cacheCreationTokens > 0) {
    cost += cacheCreationTokens * ((pricing.cache_creation || pricing.input) / 1000000);
  }

  return cost;
}
