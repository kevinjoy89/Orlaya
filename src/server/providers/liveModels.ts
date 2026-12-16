import { isNodeUrlAllowed } from "@/server/nodeUrlGuard.js";
import { GEMINI_CONFIG, ZED_HOSTED_CONFIG } from "@/lib/oauth/constants/oauth";
import { refreshGoogleToken, refreshCodexToken, updateProviderCredentials } from "@/server/inference/services/tokenRefresh";
import { resolveOllamaLocalHost, resolveXiaomiTokenplanBaseUrl, PROVIDERS } from "engine/config/providers.js";
import { PI_USER_AGENT } from "engine/utils/clientIdentity.js";
import { getModelsByProviderId, PROVIDER_ID_TO_ALIAS } from "engine/config/providerModels.js";
import { getCapabilitiesForModel } from "engine/providers/capabilities.js";
import { AI_PROVIDERS, isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { resolveKiroModels } from "engine/services/kiroModels.js";
import { resolveKimchiModels } from "engine/services/kimchiModels.js";
import { resolveQoderModels } from "engine/services/qoderModels.js";
import { resolveGrokCliModels } from "engine/services/grokCliModels.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { resolveCursorModels } from "engine/services/cursorModels.js";
import { resolveZedModels } from "engine/shared/zedAuth.js";
import { resolveClineModels, resolveClinepassModels } from "engine/services/clinepassModels.js";
import { NOUS_MODELS_URL, normalizeNousModels } from "engine/services/nous.js";
import codexProvider from "engine/providers/registry/codex.js";
import { FILTERS } from "@/server/routes/api/providers/suggested-models/filters.js";
import {
  UNSUPPORTED_LIVE_MODELS_PROVIDERS,
  deriveModelsEndpointFromTransport,
} from "@/shared/utils/providerModelsSupport";

const GEMINI_CLI_MODELS_URL = "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";
const FETCH_TIMEOUT_MS = 15000;

// Model discovery must identify as the same Codex CLI version as inference
const CODEX_MODELS_URL = `https://chatgpt.com/backend-api/codex/models?client_version=${codexProvider.transport.cliVersion}`;

const SERVICE_KINDS = new Set(["llm", "embedding", "image", "tts", "stt", "video", "imageToText", "music"]);

export const parseOpenAIStyleModels = (data: any) => {
  if (Array.isArray(data)) return data;
  return data?.data || data?.models || data?.results || [];
};

const parseGeminiCliModels = (data: any) => {
  if (Array.isArray(data?.models)) {
    return data.models
      .map((item: any) => {
        const id = item?.id || item?.model || item?.name;
        if (!id) return null;
        return { id, name: item?.displayName || item?.name || id };
      })
      .filter(Boolean);
  }

  if (data?.models && typeof data.models === "object") {
    return Object.entries(data.models)
      .filter(([, info]) => !(info as any)?.isInternal)
      .map(([id, info]) => ({
        id,
        name: (info as any)?.displayName || (info as any)?.name || id,
      }));
  }

  return [];
};

const appendCodexReviewModels = (models: any[]) => models.flatMap((model) => {
  const id = model?.id || model?.slug || model?.model || model?.name;
  if (!id) return [];
  const name = model?.display_name || model?.displayName || model?.name || id;
  const normalized = { ...model, id, name };
  const isChatModel = (model?.type || "llm") !== "image" && !id.toLowerCase().includes("embed");
  if (!isChatModel || id.endsWith("-review")) return [normalized];
  return [
    normalized,
    {
      ...normalized,
      id: `${id}-review`,
      name: `${name} Review`,
      upstreamModelId: id,
      quotaFamily: "review",
    },
  ];
});

const parseCodexModels = (data: any) => appendCodexReviewModels(parseOpenAIStyleModels(data));

const createOpenAIModelsConfig = (url: string, extraHeaders: Record<string, string> = {}) => ({
  url,
  method: "GET",
  headers: { "Content-Type": "application/json", ...extraHeaders },
  authHeader: "Authorization",
  authPrefix: "Bearer ",
  parseResponse: parseOpenAIStyleModels,
});

const normalizeRoutedNousModels = (data: any) => normalizeNousModels(data).map((model: any) => ({
  ...model,
  // Live upstream IDs include a vendor namespace (for example,
  // stepfun/step-5-preview:free). Prefix the owning orlaya provider so Basic
  // Chat does not parse that namespace as the provider itself
  id: `nous/${model.id}`,
  upstreamModelId: model.id,
}));

const getStaticProviderModels = (providerId: string) =>
  getModelsByProviderId(providerId).map((model: any) => ({
    ...model,
    id: model.id,
    name: model.name || model.id,
  }));

// Generic custom resolver for OAuth providers that need refresh-on-401 + token persist
const buildOAuthResolver = ({ refreshFn, fetchFn, parseFn, errorLabel }: any) => async (connection: any) => {
  const { accessToken, refreshToken } = connection;
  if (!accessToken) {
    return { error: "No valid token found", status: 401 };
  }
  let warning: string | undefined;
  try {
    let response = await fetchFn(accessToken, connection);
    if (!response.ok && (response.status === 401 || response.status === 403) && refreshToken) {
      const refreshed = await refreshFn(connection);
      if (refreshed?.accessToken) {
        await updateProviderCredentials(connection.id, {
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken || refreshToken,
          expiresIn: refreshed.expiresIn,
        });
        connection.accessToken = refreshed.accessToken;
        if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
        response = await fetchFn(refreshed.accessToken, connection);
      }
    }
    if (response.ok) {
      const data = await response.json();
      const models = parseFn(data);
      if (models.length > 0) return { models };
    } else {
      const errorText = await response.text();
      warning = `${errorLabel}: ${response.status} ${errorText}`;
      console.log(`${errorLabel} (falling back to static):`, errorText);
    }
  } catch (error: any) {
    warning = `${errorLabel}: ${error.message}`;
    console.log(`${errorLabel} (falling back to static):`, error.message);
  }
  return { models: [], warning };
};

// Qoder shares one resolver across intl (qoder) and CN (qoder-cn)
function buildQoderModelsResolver(providerId: string) {
  return {
    customResolver: async (connection: any) => {
      const credentials = {
        provider: providerId,
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
        refreshToken: connection.refreshToken,
        email: connection.email,
        displayName: connection.displayName,
        providerSpecificData: connection.providerSpecificData || {},
      };
      let warning: string | undefined;
      try {
        const result = await resolveQoderModels(credentials, { forceRefresh: true });
        if (result?.models?.length) {
          return {
            models: result.models.map((m: any) => ({
              // Use the canonical "<providerId>/<key>" id so the dashboard
              // surfaces the same identifier the chat router expects
              id: `${providerId}/${m.id}`,
              name: m.name,
              contextLength: m.contextLength,
              isVL: m.isVL,
              isReasoning: m.isReasoning,
              maxOutputTokens: m.maxOutputTokens,
              description: m.description,
            })),
          };
        }
        warning = "Qoder returned no models; falling back to static catalog.";
      } catch (error: any) {
        warning = `Failed to fetch Qoder models: ${error.message}`;
        console.log("Failed to fetch Qoder models dynamically, falling back to static:", error.message);
      }
      return { models: [], warning };
    },
  };
}

function buildPublicFetcherConfig(providerId: string, overrideParse?: (data: any) => any) {
  const fetcher = (AI_PROVIDERS as Record<string, any>)[providerId]?.modelsFetcher;
  if (!fetcher?.url) return null;
  const parseFn = overrideParse || ((data: any) => {
    const raw = data?.data ?? data?.models ?? data;
    const filter = (FILTERS as Record<string, any>)[fetcher.type];
    if (filter) {
      return filter(Array.isArray(raw) ? raw : typeof raw === "object" && raw !== null ? [raw] : []);
    }
    return parseOpenAIStyleModels(data);
  });
  return {
    customResolver: async (connection: any) => {
      const token = connection?.accessToken || connection?.apiKey;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(fetcher.url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        return { error: `Failed to fetch models: ${response.status}`, status: response.status };
      }
      const data = await response.json();
      return { models: parseFn(data) };
    },
  };
}

// Provider models endpoints configuration
export const PROVIDER_MODELS_CONFIG: Record<string, any> = {
  muse: {
    url: "https://api.meta.ai/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json", "x-api-version": "1.0.0" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data: any) => data.data || [],
  },
  claude: {
    url: "https://api.anthropic.com/v1/models",
    method: "GET",
    headers: {
      "Anthropic-Version": "2023-06-01",
      "Content-Type": "application/json",
    },
    authHeader: "x-api-key",
    parseResponse: (data: any) => data.data || [],
  },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authQuery: "key",
    parseResponse: (data: any) => data.models || [],
  },
  codex: {
    customResolver: buildOAuthResolver({
      refreshFn: (conn: any) => refreshCodexToken(conn.refreshToken),
      fetchFn: (token: string) => fetch(CODEX_MODELS_URL, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          originator: "codex_cli_rs",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }),
      parseFn: parseCodexModels,
      errorLabel: "Failed to fetch Codex models",
    }),
  },
  antigravity: {
    url: "https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:models",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    body: {},
    parseResponse: (data: any) => data.models || [],
  },
  github: {
    url: "https://api.githubcopilot.com/models",
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "Copilot-Integration-Id": "vscode-chat",
      "editor-version": "vscode/1.107.1",
      "editor-plugin-version": "copilot-chat/0.26.7",
      "user-agent": "GitHubCopilotChat/0.26.7",
    },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data: any) => {
      if (!data?.data) return [];
      return data.data
        .filter((m: any) => m.capabilities?.type === "chat")
        .filter((m: any) => m.policy?.state !== "disabled")
        .map((m: any) => ({
          id: m.id,
          name: m.name || m.id,
          version: m.version,
          capabilities: m.capabilities,
          isDefault: m.model_picker_enabled === true,
        }));
    },
  },
  openai: createOpenAIModelsConfig("https://api.openai.com/v1/models"),
  openrouter: createOpenAIModelsConfig("https://openrouter.ai/api/v1/models"),
  nous: {
    ...createOpenAIModelsConfig(NOUS_MODELS_URL),
    parseResponse: normalizeRoutedNousModels,
  },
  anthropic: {
    url: "https://api.anthropic.com/v1/models",
    method: "GET",
    headers: {
      "Anthropic-Version": "2023-06-01",
      "Content-Type": "application/json",
    },
    authHeader: "x-api-key",
    parseResponse: (data: any) => data.data || [],
  },
  alicode: createOpenAIModelsConfig("https://coding.dashscope.aliyuncs.com/v1/models"),
  "alicode-intl": createOpenAIModelsConfig("https://coding-intl.dashscope.aliyuncs.com/v1/models"),
  "alims-intl": createOpenAIModelsConfig("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models"),
  "volcengine-ark": createOpenAIModelsConfig("https://ark.cn-beijing.volces.com/api/coding/v3/models"),
  byteplus: createOpenAIModelsConfig("https://ark.ap-southeast.bytepluses.com/api/coding/v3/models"),

  // OpenAI-compatible API key providers
  deepseek: createOpenAIModelsConfig("https://api.deepseek.com/models"),
  groq: createOpenAIModelsConfig("https://api.groq.com/openai/v1/models"),
  xai: createOpenAIModelsConfig("https://api.x.ai/v1/models"),
  mistral: createOpenAIModelsConfig("https://api.mistral.ai/v1/models"),
  perplexity: createOpenAIModelsConfig("https://api.perplexity.ai/v1/models"),
  "perplexity-agent": createOpenAIModelsConfig("https://api.perplexity.ai/v1/models"),
  together: createOpenAIModelsConfig("https://api.together.xyz/v1/models"),
  fireworks: createOpenAIModelsConfig("https://api.fireworks.ai/inference/v1/models"),
  cerebras: createOpenAIModelsConfig("https://api.cerebras.ai/v1/models"),
  cohere: createOpenAIModelsConfig("https://api.cohere.ai/v1/models"),
  nebius: createOpenAIModelsConfig("https://api.studio.nebius.ai/v1/models"),
  siliconflow: createOpenAIModelsConfig("https://api.siliconflow.com/v1/models"),
  hyperbolic: createOpenAIModelsConfig("https://api.hyperbolic.xyz/v1/models"),
  ollama: createOpenAIModelsConfig("https://ollama.com/api/tags"),
  nanobanana: createOpenAIModelsConfig("https://api.nanobananaapi.ai/v1/models"),
  chutes: createOpenAIModelsConfig("https://llm.chutes.ai/v1/models"),
  nvidia: createOpenAIModelsConfig("https://integrate.api.nvidia.com/v1/models"),
  assemblyai: createOpenAIModelsConfig("https://api.assemblyai.com/v1/models"),
  "vercel-ai-gateway": createOpenAIModelsConfig("https://ai-gateway.vercel.sh/v1/models"),
  tokenharbor: createOpenAIModelsConfig("https://tokenharbor.ai/v1/models"),
  dahl: createOpenAIModelsConfig("https://inference.dahl.global/v1/models"),
  atria: createOpenAIModelsConfig("https://api.atria-asi.ai/v1/models"),
  agnes: createOpenAIModelsConfig("https://apihub.agnes-ai.com/v1/models"),
  bai: createOpenAIModelsConfig("https://api.b.ai/v1/models"),
  kilocode: createOpenAIModelsConfig("https://api.kilo.ai/api/gateway/models"),
  xingchiapi: createOpenAIModelsConfig("https://api.xingchiapi.com/v1/models", { "User-Agent": PI_USER_AGENT }),
  openminds: createOpenAIModelsConfig("https://openminds.one/v1/models"),
  "opencode-zen": buildPublicFetcherConfig("opencode-zen", parseOpenAIStyleModels),
  "opencode-go": buildPublicFetcherConfig("opencode-go"),
  opencode: buildPublicFetcherConfig("opencode"),
  "mimo-free": buildPublicFetcherConfig("mimo-free"),
  "minimax-code": buildPublicFetcherConfig("minimax-code"),
  "minimax-code-global": buildPublicFetcherConfig("minimax-code-global"),
  "xiaomi-tokenplan": {
    customResolver: async (connection: any, request: Request | null = null) => {
      const baseUrl = resolveXiaomiTokenplanBaseUrl(connection);
      if (!baseUrl) {
        return { error: "Unable to resolve Xiaomi Token Plan region endpoint", status: 400 };
      }
      if (request && !await isNodeUrlAllowed(request, baseUrl)) {
        return { error: "URL not allowed", status: 400 };
      }
      const token = connection.accessToken || connection.apiKey;
      if (!token) {
        return { error: "No valid token found", status: 401 };
      }
      const response = await fetch(`${baseUrl}/models`, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        return { error: `Failed to fetch models: ${response.status}`, status: response.status };
      }
      const data = await response.json();
      return { models: parseOpenAIStyleModels(data) };
    },
  },
  kimchi: {
    customResolver: async (connection: any) => {
      const result = await resolveKimchiModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
        providerSpecificData: connection.providerSpecificData || {},
      }, { forceRefresh: true, log: console });
      if (result?.models?.length) {
        return { models: result.models };
      }
      return {
        models: getStaticProviderModels("kimchi"),
        warning: "Kimchi returned no live models; falling back to static catalog.",
      };
    },
  },
  cursor: {
    customResolver: async (connection: any) => {
      const result = await resolveCursorModels({
        accessToken: connection.accessToken,
        providerSpecificData: connection.providerSpecificData || {},
      }, { forceRefresh: true, log: console });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("cursor"),
        warning: "Cursor returned no live models; falling back to static catalog.",
      };
    },
  },
  zed: {
    customResolver: async (connection: any) => {
      try {
        const result = await resolveZedModels({
          accessToken: connection.accessToken,
          providerSpecificData: connection.providerSpecificData || {},
        }, { config: ZED_HOSTED_CONFIG, forceRefresh: true });
        const models = (result?.models || [])
          .filter((m: any) => m && !m.isDisabled)
          .map((m: any) => ({
            id: m.id,
            name: m.name || m.id,
            provider: m.provider,
            contextLength: m.contextLength,
            contextLengthInMaxMode: m.contextLengthInMaxMode,
            maxOutputTokens: m.maxOutputTokens,
            supportsTools: m.supportsTools,
            supportsImages: m.supportsImages,
            supportsThinking: m.supportsThinking,
            supportsDisablingThinking: m.supportsDisablingThinking,
            supportsFastMode: m.supportsFastMode,
            supportsServerSideCompaction: m.supportsServerSideCompaction,
            supportedEffortLevels: m.supportedEffortLevels || [],
            supportsStreamingTools: m.supportsStreamingTools,
            supportsParallelToolCalls: m.supportsParallelToolCalls,
          }));
        if (models.length > 0) return { models };
        return { models: [], warning: "Zed returned no live models." };
      } catch (error: any) {
        console.log("Failed to fetch Zed models dynamically:", error.message);
        return { models: [], warning: `Failed to fetch Zed models: ${error.message}` };
      }
    },
  },
  cline: {
    customResolver: async (connection: any) => {
      const result = await resolveClineModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
      });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("cline"),
        warning: "Cline returned no live models; falling back to static catalog.",
      };
    },
  },
  clinepass: {
    customResolver: async (connection: any) => {
      const result = await resolveClinepassModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
      });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("clinepass"),
        warning: "ClinePass returned no live models; falling back to static catalog.",
      };
    },
  },
  kiro: {
    customResolver: async (connection: any) => {
      const credentials = {
        accessToken: connection.accessToken,
        refreshToken: connection.refreshToken,
        providerSpecificData: connection.providerSpecificData || {},
      };
      let warning: string | undefined;
      try {
        const result = await resolveKiroModels(credentials, {
          log: console,
          onCredentialsRefreshed: async (refreshed: any) => {
            if (refreshed?.accessToken) {
              await updateProviderCredentials(connection.id, {
                accessToken: refreshed.accessToken,
                refreshToken: refreshed.refreshToken || connection.refreshToken,
                expiresIn: refreshed.expiresIn,
              });
              connection.accessToken = refreshed.accessToken;
              if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
            }
          },
        });
        if (result?.models?.length) {
          return {
            models: result.models.map((m: any) => ({
              id: m.id,
              name: m.name,
              upstreamModelId: m.upstreamModelId,
              contextLength: m.contextLength,
              rateMultiplier: m.rateMultiplier,
              capabilities: m.capabilities,
              description: m.description,
            })),
          };
        }
        warning = "Kiro returned no models; falling back to static catalog.";
      } catch (error: any) {
        warning = `Failed to fetch Kiro models: ${error.message}`;
        console.log("Failed to fetch Kiro models dynamically, falling back to static:", error.message);
      }
      return { models: [], warning };
    },
  },
  qoder: buildQoderModelsResolver("qoder"),
  "qoder-cn": buildQoderModelsResolver("qoder-cn"),
  "gemini-cli": {
    customResolver: buildOAuthResolver({
      refreshFn: (conn: any) => refreshGoogleToken(conn.refreshToken, GEMINI_CONFIG.clientId, GEMINI_CONFIG.clientSecret),
      fetchFn: (token: string, conn: any) => {
        const projectId = conn.projectId || conn.providerSpecificData?.projectId;
        const body = projectId ? { project: projectId } : {};
        return fetch(GEMINI_CLI_MODELS_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            "User-Agent": "google-api-nodejs-client/9.15.1",
            "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
      },
      parseFn: parseGeminiCliModels,
      errorLabel: "Failed to fetch Gemini CLI models",
    }),
  },
  "grok-cli": {
    customResolver: async (connection: any) => {
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      const result = await resolveGrokCliModels({
        ...connection,
        connectionId: connection.id,
      }, {
        log: console,
        proxyOptions: {
          connectionProxyEnabled: proxy.connectionProxyEnabled === true,
          connectionProxyUrl: proxy.connectionProxyUrl || "",
          connectionNoProxy: proxy.connectionNoProxy || "",
          vercelRelayUrl: proxy.vercelRelayUrl || "",
          strictProxy: proxy.strictProxy === true,
        },
        onCredentialsRefreshed: async (refreshed: any) => {
          await updateProviderCredentials(connection.id, {
            ...refreshed,
            existingProviderSpecificData: connection.providerSpecificData || {},
          });
        },
      });
      if (result.models.length) return result;
      return {
        models: getStaticProviderModels("grok-cli"),
        warning: result.warning || "Grok CLI returned no live models; using static catalog.",
      };
    },
  },
  "ollama-local": {
    customResolver: async (connection: any, request: Request | null = null) => {
      const host = resolveOllamaLocalHost(connection);
      // providerNormalization lets a stored baseUrl reach this host
      if (!await isNodeUrlAllowed(request, host)) {
        return { error: "URL not allowed", status: 400 };
      }
      const url = `${host}/api/tags`;
      const response = await fetch(url, {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        const errorText = await response.text();
        console.log("Error fetching models from ollama-local:", errorText);
        return { error: `Failed to fetch models: ${response.status}`, status: response.status };
      }
      const data = await response.json();
      return { models: parseOpenAIStyleModels(data) };
    },
  },
};

function resolveFallbackConfigForProvider(providerId: string) {
  if (UNSUPPORTED_LIVE_MODELS_PROVIDERS.has(providerId)) return null;
  const transport = (PROVIDERS as Record<string, any>)[providerId];
  const derived = deriveModelsEndpointFromTransport(transport);
  if (!derived) return null;
  return {
    url: derived.url,
    method: "GET",
    headers: derived.extraHeaders,
    authHeader: derived.authHeader,
    authPrefix: derived.authPrefix,
    parseResponse: parseOpenAIStyleModels,
    validateUrlForSsrf: true,
  };
}

/**
 * Resolve live models for a specific saved connection (compatible or built-in).
 * Keeps the legacy response shape consumed by GET /api/providers/[id]/models
 */
export async function resolveModelsForConnection(connection: any, request: Request | null = null) {
  if (!connection) {
    return { status: 404, body: { error: "Connection not found" } };
  }

  if (isOpenAICompatibleProvider(connection.provider)) {
    const baseUrl = connection.providerSpecificData?.baseUrl;
    if (!baseUrl) {
      return { status: 400, body: { error: "No base URL configured for OpenAI compatible provider" } };
    }
    if (!await isNodeUrlAllowed(request, baseUrl)) {
      return { status: 400, body: { error: "URL not allowed" } };
    }
    const url = `${baseUrl.replace(/\/$/, "")}/models`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${connection.apiKey}`,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.log(`Error fetching models from ${connection.provider}:`, errorText);
      return { status: response.status, body: { error: `Failed to fetch models: ${response.status}` } };
    }

    const data = await response.json();
    const models = data.data || data.models || [];
    return {
      status: 200,
      body: {
        provider: connection.provider,
        connectionId: connection.id,
        models,
      },
    };
  }

  if (isAnthropicCompatibleProvider(connection.provider)) {
    let baseUrl = connection.providerSpecificData?.baseUrl;
    if (!baseUrl) {
      return { status: 400, body: { error: "No base URL configured for Anthropic compatible provider" } };
    }

    if (!await isNodeUrlAllowed(request, baseUrl)) {
      return { status: 400, body: { error: "URL not allowed" } };
    }

    baseUrl = baseUrl.replace(/\/$/, "");
    if (baseUrl.endsWith("/messages")) {
      baseUrl = baseUrl.slice(0, -9);
    }

    const url = `${baseUrl}/models`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": connection.apiKey,
        "anthropic-version": "2023-06-01",
        Authorization: `Bearer ${connection.apiKey}`,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.log(`Error fetching models from ${connection.provider}:`, errorText);
      return { status: response.status, body: { error: `Failed to fetch models: ${response.status}` } };
    }

    const data = await response.json();
    const models = data.data || data.models || [];
    return {
      status: 200,
      body: {
        provider: connection.provider,
        connectionId: connection.id,
        models,
      },
    };
  }

  const config = PROVIDER_MODELS_CONFIG[connection.provider] || resolveFallbackConfigForProvider(connection.provider);
  if (!config) {
    return {
      status: 400,
      body: { error: `Provider ${connection.provider} does not support models listing` },
    };
  }

  if (typeof config.customResolver === "function") {
    const result = await config.customResolver(connection, request);
    if (result.error) {
      return { status: result.status || 500, body: { error: result.error } };
    }
    return {
      status: 200,
      body: {
        provider: connection.provider,
        connectionId: connection.id,
        models: result.models,
        ...(result.warning ? { warning: result.warning } : {}),
      },
    };
  }

  if (config.validateUrlForSsrf && !await isNodeUrlAllowed(request, config.url)) {
    return { status: 400, body: { error: "URL not allowed" } };
  }

  const token = connection.providerSpecificData?.copilotToken || connection.accessToken || connection.apiKey;
  if (!token) {
    return { status: 401, body: { error: "No valid token found" } };
  }

  let url = config.url;
  if (config.authQuery) {
    url += `?${config.authQuery}=${encodeURIComponent(token)}`;
  }

  const headers = { ...config.headers };
  if (config.authHeader && !config.authQuery) {
    headers[config.authHeader] = (config.authPrefix || "") + token;
  }

  const fetchOptions: RequestInit = {
    method: config.method,
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  };

  if (config.body && config.method === "POST") {
    fetchOptions.body = JSON.stringify(config.body);
  }

  const response = await fetch(url, fetchOptions);
  if (!response.ok) {
    const errorText = await response.text();
    console.log(`Error fetching models from ${connection.provider}:`, errorText);
    return {
      status: response.status,
      body: { error: `Failed to fetch models: ${response.status}` },
    };
  }

  const data = await response.json();
  const models = config.parseResponse(data);
  return {
    status: 200,
    body: {
      provider: connection.provider,
      connectionId: connection.id,
      models,
    },
  };
}

/**
 * Fetch a provider's public model catalog from its registry-declared modelsFetcher
 * without needing a connection credential
 */
export async function fetchPublicProviderModels(providerId: string, request: Request | null = null) {
  const fetcher = (AI_PROVIDERS as Record<string, any>)[providerId]?.modelsFetcher;
  if (!fetcher?.url) {
    return {
      status: 400,
      body: { error: `Provider ${providerId} does not expose a public models catalog` },
    };
  }

  if (request && !await isNodeUrlAllowed(request, fetcher.url)) {
    return { status: 400, body: { error: "URL not allowed" } };
  }

  const response = await fetch(fetcher.url, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    return {
      status: response.status,
      body: { error: `Failed to fetch public models: ${response.status}` },
    };
  }

  const data = await response.json();
  let rawModels: any[];
  if (
    providerId === "openrouter"
    || providerId === "kilocode"
    || providerId === "api-airforce"
    || providerId === "opencode-zen"
    || fetcher.type === "openai"
  ) {
    rawModels = parseOpenAIStyleModels(data);
  } else if (providerId === "nous") {
    rawModels = normalizeRoutedNousModels(data);
  } else {
    const filter = (FILTERS as Record<string, any>)[fetcher.type];
    const raw = data?.data ?? data?.models ?? data;
    rawModels = filter
      ? filter(Array.isArray(raw) ? raw : typeof raw === "object" && raw !== null ? [raw] : [])
      : parseOpenAIStyleModels(data);
  }

  return {
    status: 200,
    body: {
      provider: providerId,
      models: rawModels,
    },
  };
}

function inferNormalizedModelType(model: any, id: string): string {
  const explicitKind = model?.kind || (SERVICE_KINDS.has(model?.type) ? model.type : null);
  if (explicitKind) return explicitKind;

  const outputModalities = model?.architecture?.output_modalities;
  if (Array.isArray(outputModalities) && outputModalities.length > 0) {
    if (outputModalities.includes("embeddings") || outputModalities.includes("embedding")) return "embedding";
    if (outputModalities.includes("image") && !outputModalities.includes("text")) return "image";
    if (outputModalities.includes("audio") && !outputModalities.includes("text")) return "tts";
  }

  const mediaType = typeof model?.media_type === "string" ? model.media_type.toLowerCase() : "";
  if (mediaType && mediaType !== "chat" && mediaType !== "text") {
    if (mediaType.includes("embed")) return "embedding";
    if (mediaType.includes("image")) return "image";
    if (mediaType.includes("video")) return "video";
    if (mediaType.includes("audio") || mediaType.includes("tts")) return "tts";
  }

  const lower = id.toLowerCase();
  if (/embed|embedding/.test(lower)) return "embedding";
  if (/(^|\/|-)(tts|speech|kokoro|whisper-)/.test(lower) || /-tts$/.test(lower)) return "tts";
  if (/whisper|transcribe/.test(lower)) return "stt";
  if (/imagen|dall-?e|flux|stable-diffusion|sdxl/.test(lower)) return "image";
  return "llm";
}

function extractNormalizedCaps(model: any): { vision?: boolean; reasoning?: boolean } | undefined {
  const caps: { vision?: boolean; reasoning?: boolean } = {};
  const inputModalities = model?.architecture?.input_modalities;
  const supportedParams = Array.isArray(model?.supported_parameters) ? model.supported_parameters : [];

  if (
    model?.isVL === true
    || model?.supportsImages === true
    || model?.supports_images === true
    || model?.capabilities?.supports?.vision === true
    || model?.capabilities?.vision === true
    || (Array.isArray(inputModalities) && inputModalities.includes("image"))
  ) {
    caps.vision = true;
  }

  if (
    model?.isReasoning === true
    || model?.supportsThinking === true
    || model?.supports_thinking === true
    || model?.capabilities?.supports?.reasoning === true
    || model?.capabilities?.reasoning === true
    || supportedParams.includes("reasoning")
    || supportedParams.includes("include_reasoning")
  ) {
    caps.reasoning = true;
  }

  return Object.keys(caps).length > 0 ? caps : undefined;
}

function stripOwnedProviderPrefix(providerId: string, rawId: string, upstreamModelId?: string): string {
  const id = String(rawId || "").trim();
  if (!id) return "";
  const providerAlias = (PROVIDER_ID_TO_ALIAS as Record<string, string>)[providerId] || providerId;

  if (providerId === "gemini" && id.startsWith("models/")) {
    return id.slice("models/".length);
  }
  if ((providerId === "qoder" || providerId === "qoder-cn") && (id.startsWith("qoder/") || id.startsWith("qoder-cn/"))) {
    return id.replace(/^(qoder-cn|qoder)\//, "");
  }
  if (upstreamModelId) {
    if (id === `${providerId}/${upstreamModelId}` || id === `${providerAlias}/${upstreamModelId}`) {
      return upstreamModelId;
    }
  }
  if (providerId === "nous" && id.startsWith("nous/")) {
    return id.slice("nous/".length);
  }
  return id;
}

export interface NormalizedLiveModel {
  id: string;
  name: string;
  type: string;
  contextLength?: number;
  maxOutputTokens?: number;
  caps?: { vision?: boolean; reasoning?: boolean };
}

/**
 * Normalize raw upstream model objects into a deduplicated, UI-friendly shape
 */
export function normalizeLiveCatalogModels(providerId: string, rawModels: any[]): NormalizedLiveModel[] {
  if (!Array.isArray(rawModels)) return [];

  const seen = new Set<string>();
  const out: NormalizedLiveModel[] = [];

  for (const model of rawModels) {
    if (!model || typeof model !== "object") continue;
    const rawId = model.id || model.slug || model.model || model.name;
    if (typeof rawId !== "string" || !rawId.trim()) continue;

    const id = stripOwnedProviderPrefix(providerId, rawId, model.upstreamModelId);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawName = model.displayName || model.display_name || model.name || id;
    const name = typeof rawName === "string" && rawName.trim()
      ? stripOwnedProviderPrefix(providerId, rawName, model.upstreamModelId)
      : id;

    const upstreamContextLength = Number(
      model.contextLength
      ?? model.context_length
      ?? model.inputTokenLimit
      ?? model.max_token_count
      ?? model.capabilities?.limits?.max_context_window_tokens,
    );
    const upstreamMaxOutputTokens = Number(
      model.maxOutputTokens
      ?? model.max_output_tokens
      ?? model.max_completion_tokens
      ?? model.outputTokenLimit
      ?? model.top_provider?.max_completion_tokens
      ?? model.capabilities?.limits?.max_output_tokens,
    );

    const type = inferNormalizedModelType(model, id);
    const upstreamCaps = extractNormalizedCaps(model);

    // Fall back to Orlaya's built-in capability catalog when upstream /models
    // omits capability flags or token limits (e.g. GLM / DeepSeek / OpenAI)
    let resolvedCaps = upstreamCaps;
    let contextLength = Number.isFinite(upstreamContextLength) && upstreamContextLength > 0
      ? upstreamContextLength
      : undefined;
    let maxOutputTokens = Number.isFinite(upstreamMaxOutputTokens) && upstreamMaxOutputTokens > 0
      ? upstreamMaxOutputTokens
      : undefined;

    if (type === "llm" || type === "imageToText") {
      const exactInferred = getCapabilitiesForModel(providerId, id);
      const lowerId = id.toLowerCase();
      const lowerInferred = lowerId !== id ? getCapabilitiesForModel(providerId, lowerId) : null;

      const vision = Boolean(
        upstreamCaps?.vision
        || exactInferred?.vision
        || lowerInferred?.vision,
      );
      const reasoning = Boolean(
        upstreamCaps?.reasoning
        || exactInferred?.reasoning
        || lowerInferred?.reasoning,
      );

      if (vision || reasoning) {
        resolvedCaps = {
          ...(vision ? { vision: true } : {}),
          ...(reasoning ? { reasoning: true } : {}),
        };
      }

      if (!contextLength) {
        const inferredWindow = Math.max(
          Number(exactInferred?.contextWindow) || 0,
          Number(lowerInferred?.contextWindow) || 0,
        );
        if (inferredWindow > 0) contextLength = inferredWindow;
      }

      if (!maxOutputTokens) {
        const inferredMaxOutput = Math.max(
          Number(exactInferred?.maxOutput) || 0,
          Number(lowerInferred?.maxOutput) || 0,
        );
        if (inferredMaxOutput > 0) maxOutputTokens = inferredMaxOutput;
      }
    }

    out.push({
      id,
      name,
      type,
      ...(contextLength ? { contextLength } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(resolvedCaps ? { caps: resolvedCaps } : {}),
    });
  }

  return out;
}
