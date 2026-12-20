import { jsonResponse } from "@/server/response";
import { isNodeUrlAllowed } from "@/server/nodeUrlGuard.js";

const fetchWithTimeout = (url, options, timeout = 10000) =>
  fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(timeout) });

// Validate URL format
const isValidUrl = (url) => {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
};

// Parse error details for user-friendly messages
const getErrorMessage = (error) => {
  if (error.cause?.code === "ECONNREFUSED") return "Connection refused - provider node offline or unreachable";
  if (error.cause?.code === "ENOTFOUND") return "DNS lookup failed - invalid domain or network issue";
  if (error.cause?.code === "ETIMEDOUT") return "Connection timeout - provider node too slow";
  if (error.name === "TimeoutError" || error.message?.includes("timeout")) return "Request timeout (>10s) - provider node not responding";
  if (error.cause?.code === "CERT_HAS_EXPIRED") return "SSL certificate expired";
  if (error.cause?.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE") return "SSL certificate verification failed";
  return "Network connection failed - check URL and network connectivity";
};

// Get status-specific error message for /models endpoint
const getModelsErrorMessage = (status) => {
  if (status === 401 || status === 403) return "API key unauthorized";
  if (status === 404) return "/models endpoint not found - try chat validation with model ID";
  if (status >= 500) return "Server error - try again later";
  return `Unexpected response (${status})`;
};

// Get status-specific error message for /chat/completions endpoint
const getChatErrorMessage = (status) => {
  if (status === 401 || status === 403) return "API key unauthorized";
  if (status === 400) return "Invalid model or bad request";
  if (status === 404) return "Chat endpoint not found";
  if (status >= 500) return "Server error - try again later";
  return `Chat request failed (${status})`;
};

/**
 * Return only model identifiers safe to display in a draft
 * @param response Upstream model listing
 * @param apiKey Credential to exclude from reflected identifiers
 * @return Validation result with unique candidates
 */
async function modelListing(response: Response, apiKey: string) {
  const payload = await response.json();
  if (!Array.isArray(payload?.data)) return jsonResponse({ valid: false });
  const models = new Set<string>();
  for (const item of payload.data) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    if (id && !id.includes(apiKey)) models.add(id);
  }
  return jsonResponse({ valid: true, models: [...models] });
}

// POST /api/provider-nodes/validate - Validate API key against base URL
export async function POST(request) {
  try {
    const body = await request.json();
    const { baseUrl, apiKey, type, modelId } = body;

    if (!baseUrl || !apiKey) {
      return jsonResponse({ error: "Base URL and API key required" }, { status: 400 });
    }

    // Validate URL format
    if (!isValidUrl(baseUrl)) {
      return jsonResponse({ error: "Invalid URL format" }, { status: 400 });
    }

    if (!await isNodeUrlAllowed(request, baseUrl)) {
      return jsonResponse({ error: "URL not allowed" }, { status: 400 });
    }

    // Custom Embedding Validation - test POST /embeddings directly
    if (type === "custom-embedding") {
      const normalizedBase = baseUrl.trim().replace(/\/$/, "");
      if (!modelId?.trim()) {
        return jsonResponse({ valid: false, error: "Model ID required for embedding validation" });
      }
      const embedRes = await fetchWithTimeout(`${normalizedBase}/embeddings`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: modelId.trim(), input: "ping" })
      });
      if ((embedRes as any).ok) {
        const data = await (embedRes as any).json().catch(() => null);
        const dims = Array.isArray(data?.data?.[0]?.embedding) ? data.data[0].embedding.length : null;
        return jsonResponse({ valid: true, method: "embeddings", dimensions: dims });
      }
      if ((embedRes as any).status === 401 || (embedRes as any).status === 403) {
        return jsonResponse({ valid: false, error: "API key unauthorized" });
      }
      const errBody = await (embedRes as any).text().catch(() => "");
      return jsonResponse({
        valid: false,
        error: `Embeddings request failed (${(embedRes as any).status})${errBody ? `: ${errBody.slice(0, 200)}` : ""}`,
        method: "embeddings"
      });
    }

    // Anthropic Compatible Validation
    if (type === "anthropic-compatible") {
      let normalizedBase = baseUrl.trim().replace(/\/$/, "");
      if (normalizedBase.endsWith("/messages")) {
        normalizedBase = normalizedBase.slice(0, -9);
      }

      const modelsUrl = `${normalizedBase}/models`;
      const res = await fetchWithTimeout(modelsUrl, {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Authorization": `Bearer ${apiKey}`
        }
      });

      if (res.ok) return body.includeModels ? await modelListing(res, apiKey) : jsonResponse({ valid: true });

      // Auth errors - no point trying chat fallback
      if ((res as any).status === 401 || (res as any).status === 403) {
        return jsonResponse({ valid: false, error: "API key unauthorized" });
      }

      // Probe the native messages endpoint when model listing is unavailable
      if (modelId && !body.includeModels) {
        const chatRes = await fetchWithTimeout(`${normalizedBase}/messages`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: modelId,
            messages: [{ role: "user", content: "ping" }],
            max_tokens: 1
          })
        });
        if ((chatRes as any).ok) {
          return jsonResponse({ valid: true, method: "chat" });
        }
        return jsonResponse({
          valid: false,
          error: getChatErrorMessage((chatRes as any).status),
          method: "chat"
        });
      }

      return jsonResponse({ valid: false, error: getModelsErrorMessage((res as any).status) });
    }

    // OpenAI Compatible Validation (Default)
    const modelsUrl = `${baseUrl.replace(/\/$/, "")}/models`;
    const res = await fetchWithTimeout(modelsUrl, {
      headers: { "Authorization": `Bearer ${apiKey}` },
    });

    if (res.ok) return body.includeModels ? await modelListing(res, apiKey) : jsonResponse({ valid: true });

    // Auth errors - no point trying chat fallback
    if ((res as any).status === 401 || (res as any).status === 403) {
      return jsonResponse({ valid: false, error: "API key unauthorized" });
    }

    // Probe with the same request format the saved endpoint will use
    if (modelId && !body.includeModels) {
      const responses = body.apiType === "responses";
      const endpoint = responses ? "responses" : "chat/completions";
      const chatRes = await fetchWithTimeout(`${baseUrl.replace(/\/$/, "")}/${endpoint}`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(responses ? { model: modelId, input: "ping", max_output_tokens: 16 } : {
          model: modelId,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1
        })
      });
      if ((chatRes as any).ok) {
        return jsonResponse({ valid: true, method: "chat" });
      }
      return jsonResponse({
        valid: false,
        error: getChatErrorMessage((chatRes as any).status),
        method: "chat"
      });
    }

    return jsonResponse({ valid: false, error: getModelsErrorMessage((res as any).status) });
  } catch (error) {
    return jsonResponse({ valid: false, error: getErrorMessage(error) }, { status: 500 });
  }
}
