/**
 * GLM Coding Plan usage (international + China regions)
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { U } from "./shared.js";

// GLM quota endpoints (region-aware) — url from registry transport.usage
const GLM_QUOTA_URLS = {
  international: U("glm").url,
  china: U("glm-cn").url,
};

/**
 * Parse the GLM quota API response — shared by pasted API keys and
 * OAuth-minted coding-plan keys (both hit the same monitor endpoint).
 * Supports both TOKENS_LIMIT and CREDIT_LIMIT and dynamic intervals (e.g. session 5h, weekly 7d).
 */
export function parseGlmQuotaResponse(json) {
  const data = json?.data && typeof json.data === "object" ? json.data : {};
  const limits = Array.isArray(data.limits) ? data.limits : [];
  const quotas = {};

  for (const limit of limits) {
    // 1. Accept TOKENS_LIMIT, CREDIT_LIMIT, and TIME_LIMIT (MCP monthly) from GLM API
    if (
      !limit ||
      (limit.type !== "TOKENS_LIMIT" &&
        limit.type !== "CREDIT_LIMIT" &&
        limit.type !== "TIME_LIMIT")
    ) {
      continue;
    }
    const usedPercent = Number(limit.percentage) || 0;
    const resetMs = Number(limit.nextResetTime) || 0;
    const remaining = Math.max(0, 100 - usedPercent);

    // 2. Map key dynamically based on type and period (unit) to avoid overwriting
    let key = "session";
    if (limit.type === "TIME_LIMIT") {
      key = limit.unit === 5 || !limit.unit ? "MCP (Monthly)" : `MCP (${limit.number})`;
    } else if (limit.unit === 3) {
      key = `Session (${limit.number}h)`;
    } else if (limit.unit === 6) {
      key = "Weekly (7d)";
    } else if (limit.type === "TOKENS_LIMIT") {
      key = "Tokens";
    } else {
      key = `Limit (${limit.number})`;
    }

    const entry: Record<string, any> = {
      used: usedPercent,
      total: 100,
      remaining,
      remainingPercentage: remaining,
      resetAt: resetMs > 0 ? new Date(resetMs).toISOString() : null,
      isCreditBalance: false,
      unlimited: false,
    };

    const rawTotal = Number(limit.usage);
    if (Number.isFinite(rawTotal) && rawTotal > 0) {
      entry.actualTotal = rawTotal;
      if (limit.currentValue !== undefined && limit.currentValue !== null) {
        entry.actualUsed = Number(limit.currentValue) || 0;
      }
      if (limit.remaining !== undefined && limit.remaining !== null) {
        entry.actualRemaining = Number(limit.remaining) || 0;
      }
    }

    if (Array.isArray(limit.usageDetails) && limit.usageDetails.length > 0) {
      const details = limit.usageDetails
        .filter((d: any) => d && (d.modelCode || d.name || d.toolName))
        .map((d: any) => ({
          name: String(d.modelCode || d.name || d.toolName),
          usage: Number(d.usage ?? d.currentValue ?? 0) || 0,
        }));
      if (details.length > 0) {
        entry.usageDetails = details;
      }
    }

    quotas[key] = entry;
  }

  const levelRaw = typeof data.level === "string" ? data.level : "";
  const plan = levelRaw
    ? levelRaw.charAt(0).toUpperCase() + levelRaw.slice(1).toLowerCase()
    : "Unknown";

  return { plan, quotas };
}

/**
 * GLM Coding Plan usage (international + China regions)
 */
export async function getGlmUsage(apiKey, provider, proxyOptions = null) {
  if (!apiKey) {
    return { message: "GLM API key not available." };
  }

  const region = provider === "glm-cn" ? "china" : "international";
  const quotaUrl = GLM_QUOTA_URLS[region];

  try {
    const response = await proxyAwareFetch(
      quotaUrl,
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
      },
      proxyOptions,
    );

    if (!(response as any).ok) {
      if ((response as any).status === 401) {
        return { message: "GLM API key invalid or expired." };
      }
      return { message: `GLM quota API error (${(response as any).status}).` };
    }

    const json = await (response as any).json();
    const { plan, quotas } = parseGlmQuotaResponse(json);
    return { plan, quotas };
  } catch (error) {
    return { message: `GLM error: ${error.message}` };
  }
}
