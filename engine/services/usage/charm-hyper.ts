/**
 * Charm Hyper usage — GET https://hyper.charm.land/v1/credits
 * Auth: Bearer <apiKey>
 *
 * Returns the team's Hypercredit balance. Hypercredits are Hyper's unit of
 * account (1 Hypercredit = $0.05 of inference); subscription allocations
 * refresh weekly on Sunday 00:00 UTC with a 5-hour rolling window, but the
 * API only exposes the merged balance, so we surface it as a credit balance.
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { toFiniteNumber } from "./shared.js";

const CREDITS_URL = "https://hyper.charm.land/v1/credits";

/** Field shape the dashboard balance card expects (isCreditBalance renders a 💰 row with no progress bar). */
export interface CharmHyperCreditQuota {
  used: number;
  total: number;
  remainingPercentage: number;
  resetAt: null;
  unlimited: false;
  isCreditBalance: true;
  currency: "credits";
}

export interface CharmHyperUsage {
  plan?: string;
  message?: string;
  quotas?: Record<string, CharmHyperCreditQuota>;
}

/**
 * @param {string|null|undefined} apiKey
 * @param {object|null} proxyOptions
 * @returns {Promise<CharmHyperUsage>}
 */
export async function getCharmHyperUsage(
  apiKey: string | null | undefined,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<CharmHyperUsage> {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "Charm Hyper API key not available. Add a key to view usage." };
  }

  try {
    const response = await proxyAwareFetch(
      CREDITS_URL,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        plan: "Charm Hyper",
        message: "Charm Hyper authentication failed. Check the API key.",
      };
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        plan: "Charm Hyper",
        message: `Charm Hyper credits API error (${response.status})${errText ? `: ${errText.slice(0, 120)}` : ""}`,
      };
    }

    const data = (await response.json().catch(() => null)) as { balance?: unknown } | null;
    if (!data || typeof data !== "object" || data.balance === undefined) {
      return { message: "Charm Hyper credits response was not JSON." };
    }

    const balance = Math.max(0, toFiniteNumber(data.balance, 0));
    return {
      plan: "Charm Hyper",
      // Hypercredits are the unit of account: 1 Hypercredit = $0.05 of inference, unabbreviated.
      quotas: {
        "Balance (credits)": {
          used: 0,
          total: balance,
          remainingPercentage: balance > 0 ? 100 : 0,
          resetAt: null,
          unlimited: false,
          isCreditBalance: true,
          currency: "credits",
        },
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { message: `Charm Hyper error: ${message}` };
  }
}
