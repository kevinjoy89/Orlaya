/**
 * ShareLLM balance lookup — GET https://sharellm.net/api/user/self
 * Auth: Bearer <accessToken> (from Profile -> Security -> Access Token, stored in providerSpecificData.accessToken)
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { toFiniteNumber } from "./shared.js";

const USER_SELF_URL = "https://sharellm.net/api/user/self";

export interface ShareLlmBalanceQuota {
  used: number;
  total: number;
  remaining: number;
  remainingPercentage: number;
  resetAt: null;
  unlimited: false;
  isCreditBalance: true;
  currency: string;
}

export interface ShareLlmUsage {
  plan?: string;
  message?: string;
  noteType?: string;
  quotas?: Record<string, ShareLlmBalanceQuota>;
}

/**
 * Fetch ShareLLM wallet balance using the optional Access Token
 *
 * @param {Record<string, unknown>|null|undefined} providerSpecificData connection metadata
 * @param {object|null} proxyOptions proxy configuration
 * @return {Promise<ShareLlmUsage>} usage summary
 */
export async function getShareLlmUsage(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<ShareLlmUsage> {
  const rawToken = providerSpecificData?.accessToken;
  const accessToken = typeof rawToken === "string" ? rawToken.trim() : "";

  if (!accessToken) {
    return {
      plan: "ShareLLM",
      message: "ShareLLM Access Token not configured. Add it in connection settings to view balance.",
      noteType: "credentials",
    };
  }

  try {
    const response = await proxyAwareFetch(
      USER_SELF_URL,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        plan: "ShareLLM",
        message: "ShareLLM Access Token invalid or expired.",
        noteType: "auth",
      };
    }

    if (!response.ok) {
      return {
        plan: "ShareLLM",
        message: `ShareLLM balance API error (${response.status}).`,
        noteType: "unavailable",
      };
    }

    const payload = (await response.json().catch(() => null)) as {
      success?: boolean;
      data?: {
        balance?: unknown;
        quota?: unknown;
        balance_currency?: unknown;
        currency?: unknown;
      };
    } | null;

    const data = payload?.data;
    if (!data || typeof data !== "object") {
      return {
        plan: "ShareLLM",
        message: "ShareLLM balance response could not be parsed.",
        noteType: "parse",
      };
    }

    const rawCurrency =
      typeof data.balance_currency === "string" && data.balance_currency.trim()
        ? data.balance_currency.trim()
        : typeof data.currency === "string" && data.currency.trim()
          ? data.currency.trim()
          : "cny";
    const currency = rawCurrency.toUpperCase();

    const balance =
      data.balance !== undefined && data.balance !== null
        ? Math.max(0, toFiniteNumber(data.balance, 0))
        : Math.max(0, toFiniteNumber(data.quota, 0) / 500000);

    return {
      plan: "ShareLLM",
      quotas: {
        [`Balance (${currency})`]: {
          used: 0,
          total: balance,
          remaining: balance,
          remainingPercentage: balance > 0 ? 100 : 0,
          resetAt: null,
          unlimited: false,
          isCreditBalance: true,
          currency,
        },
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      plan: "ShareLLM",
      message: `ShareLLM error: ${message}`,
      noteType: "unavailable",
    };
  }
}
