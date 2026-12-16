import { PROVIDERS } from "engine/config/providers.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";

// Providers whose upstream APIs do not expose a standard /models catalog endpoint
export const UNSUPPORTED_LIVE_MODELS_PROVIDERS = new Set([
  "azure",
  "bedrock",
  "bedrock-xai",
  "vertex",
  "vertex-partner",
  "commandcode",
  "cloudflare-ai",
  "grok-web",
  "perplexity-web",
  "local-device",
  "edge-tts",
  "stepfun",
]);

// Providers with explicit live-model resolvers or bespoke /models endpoints
export const EXPLICIT_LIVE_MODELS_PROVIDERS = new Set([
  "muse",
  "claude",
  "gemini",
  "codex",
  "antigravity",
  "github",
  "openai",
  "openrouter",
  "nous",
  "anthropic",
  "alicode",
  "alicode-intl",
  "alims-intl",
  "volcengine-ark",
  "byteplus",
  "deepseek",
  "groq",
  "xai",
  "mistral",
  "perplexity",
  "perplexity-agent",
  "together",
  "fireworks",
  "cerebras",
  "cohere",
  "nebius",
  "siliconflow",
  "hyperbolic",
  "ollama",
  "ollama-local",
  "nanobanana",
  "chutes",
  "nvidia",
  "assemblyai",
  "vercel-ai-gateway",
  "tokenharbor",
  "dahl",
  "atria",
  "agnes",
  "bai",
  "kimchi",
  "cursor",
  "zed",
  "cline",
  "clinepass",
  "kiro",
  "qoder",
  "qoder-cn",
  "gemini-cli",
  "grok-cli",
  "kilocode",
  "opencode",
  "opencode-zen",
  "opencode-go",
  "mimo-free",
  "minimax-code",
  "minimax-code-global",
  "xiaomi-tokenplan",
  "xiaomi-mimo",
]);

/**
 * Derive a candidate /models URL from a provider's transport definition when
 * no explicit models endpoint is registered
 */
export function deriveModelsEndpointFromTransport(transport: any): {
  url: string;
  format: string;
  authHeader: string;
  authPrefix: string;
  extraHeaders: Record<string, string>;
} | null {
  if (!transport) return null;

  const validateUrl = typeof transport.validateUrl === "string" ? transport.validateUrl.trim() : "";
  const baseUrl = typeof transport.baseUrl === "string" ? transport.baseUrl.trim() : "";
  let modelsUrl = "";

  if (validateUrl && !validateUrl.includes("{") && /\/models(\?.*)?$/i.test(validateUrl)) {
    modelsUrl = validateUrl;
  } else if (baseUrl && !baseUrl.includes("{")) {
    const cleanBase = baseUrl.replace(/\/$/, "");
    if (/\/(chat\/completions|responses|messages)$/.test(cleanBase)) {
      modelsUrl = cleanBase.replace(/\/(chat\/completions|responses|messages)$/, "/models");
    }
  }

  if (!modelsUrl) return null;

  const format = transport.format || "openai";
  const auth = transport.auth || {};
  const isApiKeyHeader = auth.header === "x-api-key" || format === "claude";
  const authHeader = auth.header || (isApiKeyHeader ? "x-api-key" : "Authorization");
  const authPrefix = auth.scheme === "raw" || authHeader.toLowerCase() === "x-api-key"
    ? ""
    : "Bearer ";

  const extraHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...(transport.headers || {}),
  };
  if (format === "claude" && !extraHeaders["anthropic-version"] && !extraHeaders["Anthropic-Version"]) {
    extraHeaders["anthropic-version"] = "2023-06-01";
  }

  return {
    url: modelsUrl,
    format,
    authHeader,
    authPrefix,
    extraHeaders,
  };
}

export interface ModelsFetchCapability {
  supported: boolean;
  supportsConnection: boolean;
  supportsPublic: boolean;
  requiresConnection: boolean;
}

/**
 * Determine whether a built-in provider supports fetching a live model list
 * via an active connection, a public catalog, or both
 */
export function getBuiltInModelsFetchCapability(
  providerId: string,
  providerInfoOverride?: any,
): ModelsFetchCapability {
  if (!providerId || UNSUPPORTED_LIVE_MODELS_PROVIDERS.has(providerId)) {
    return {
      supported: false,
      supportsConnection: false,
      supportsPublic: false,
      requiresConnection: true,
    };
  }

  const info = providerInfoOverride || AI_PROVIDERS[providerId];
  const transport = (PROVIDERS as Record<string, any>)[providerId];
  const hasPublicFetcher = Boolean(info?.modelsFetcher?.url);
  const hasConnectionSupport =
    EXPLICIT_LIVE_MODELS_PROVIDERS.has(providerId) ||
    Boolean(deriveModelsEndpointFromTransport(transport));

  const supportsConnection = hasConnectionSupport && !info?.noAuth;
  const supportsPublic = hasPublicFetcher;
  const supported = supportsConnection || supportsPublic;

  return {
    supported,
    supportsConnection,
    supportsPublic,
    requiresConnection: supported && !supportsPublic,
  };
}
