/**
 * StepFun (阶跃星辰) usage — GET https://api.stepfun.com/step_plan/v1/usage
 * Auth: Bearer <apiKey>
 *
 * Returns the Step Plan quota snapshot: plan metadata plus credit_buckets[]
 * holding total/remaining as integer Credit strings (1 CNY = 1,000,000
 * Credit). The endpoint only exposes totals and remaining — call details stay
 * in the user center. The same channel serves the routed traffic
 * (/step_plan/v1/...), so the card moves with the actual plan spend.
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime, toFiniteNumber } from "./shared.js";

const USAGE_URL = "https://api.stepfun.com/step_plan/v1/usage";

/** Field shape the dashboard balance card expects (isCreditBalance renders a 💰 row with no progress bar). */
export interface StepFunCreditQuota {
  used: number;
  total: number;
  remainingPercentage: number;
  resetAt: string | null;
  unlimited: false;
  isCreditBalance: true;
  currency: "credits";
}

interface StepFunCreditBucket {
  type?: unknown;
  total?: unknown;
  remaining?: unknown;
  used_percent?: unknown;
  resets_at_ms?: unknown;
}

interface StepFunUsageResponse {
  plan?: { name?: unknown; family?: unknown } | null;
  quota?: { credit_buckets?: unknown } | null;
}

export interface StepFunUsage {
  plan?: string;
  message?: string;
  quotas?: Record<string, StepFunCreditQuota>;
}

/** Resolve remaining credits, falling back to total and used_percent. */
function resolveRemaining(bucket: StepFunCreditBucket, total: number): number {
  const remaining = toFiniteNumber(bucket.remaining, NaN);
  if (Number.isFinite(remaining)) return remaining;
  const usedPercent = toFiniteNumber(bucket.used_percent, NaN);
  if (Number.isFinite(usedPercent) && usedPercent >= 0 && usedPercent <= 100) {
    return total * (1 - usedPercent / 100);
  }
  return 0;
}

/**
 * @param {string|null|undefined} apiKey
 * @param {object|null} proxyOptions
 * @returns {Promise<StepFunUsage>}
 */
export async function getStepFunUsage(
  apiKey: string | null | undefined,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<StepFunUsage> {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "StepFun API key not available. Add a key to view usage." };
  }

  try {
    const response = await proxyAwareFetch(
      USAGE_URL,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          Accept: "application/json",
        },
      },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        plan: "StepFun",
        message: "StepFun authentication failed. Check the API key.",
      };
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        plan: "StepFun",
        message: `StepFun usage API error (${response.status})${errText ? `: ${errText.slice(0, 120)}` : ""}`,
      };
    }

    const data = (await response.json().catch(() => null)) as StepFunUsageResponse | null;
    if (!data || typeof data !== "object") {
      return { message: "StepFun usage response was not JSON." };
    }

    const planName = typeof data.plan?.name === "string" && data.plan.name.trim() ? data.plan.name.trim() : "StepFun";
    const buckets = Array.isArray(data.quota?.credit_buckets) ? (data.quota!.credit_buckets as StepFunCreditBucket[]) : [];
    if (!buckets.length) {
      return { plan: planName, message: "No active Step Plan quota found for this key." };
    }

    const quotas: Record<string, StepFunCreditQuota> = {};
    buckets.forEach((bucket, index) => {
      const total = Math.max(0, toFiniteNumber(bucket.total, 0));
      const remaining = Math.max(0, Math.min(total, resolveRemaining(bucket, total)));
      const label = typeof bucket.type === "string" && bucket.type.trim() ? bucket.type.trim() : "subscription";
      // Bucket types can repeat; disambiguate instead of overwriting the row.
      const name = quotas[`Credits (${label})`] ? `Credits (${label} ${index + 1})` : `Credits (${label})`;
      quotas[name] = {
        used: total - remaining,
        total,
        remainingPercentage: total > 0 ? (remaining / total) * 100 : 0,
        resetAt: parseResetTime(bucket.resets_at_ms ?? null),
        unlimited: false,
        isCreditBalance: true,
        currency: "credits",
      };
    });

    return { plan: planName, quotas };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { message: `StepFun error: ${message}` };
  }
}
