/**
 * Command Code usage — billing credits + 5h/weekly rate windows.
 * Mirrors ~/cc-usage.mjs: whoami → credits + subscriptions.
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime, toFiniteNumber } from "./shared.js";

const BASE = (process.env.COMMAND_CODE_API_BASE_URL || "https://api.commandcode.ai").replace(/\/$/, "");

const PLAN_NAMES = {
  "individual-go": "Go",
  "individual-goat": "GOAT",
  "individual-pro": "Pro",
  "individual-pro-v1": "Pro",
  "individual-provider": "Provider",
  "individual-max": "Max",
  "individual-ultra": "Ultra",
  "teams-pro": "Teams Pro",
};

const PLAN_CAPS = {
  "individual-go": 10,
  "individual-goat": 70,
  "individual-pro": 30,
  "individual-pro-v1": 80,
  "individual-provider": 15,
  "individual-max": 150,
  "individual-ultra": 300,
  "teams-pro": 40,
};

function qs(route, params) {
  const s = new URLSearchParams(
    Object.entries(params || {}).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]),
  ).toString();
  return s ? `${route}?${s}` : route;
}

function windowQuota(win) {
  if (!win || typeof win !== "object") return null;
  const used = toFiniteNumber(win.used, 0);
  const total = toFiniteNumber(win.cap, 0);
  if (total <= 0 && used <= 0) return null;
  const remaining = Math.max(0, total - used);
  const remainingPercentage =
    total > 0 ? Math.max(0, Math.min(100, Math.round((remaining / total) * 100))) : 100;
  return {
    used,
    total,
    remaining,
    remainingPercentage,
    isCreditBalance: false,
    unlimited: false,
    resetAt: parseResetTime(win.resetAt),
  };
}

/**
 * @param {string|null|undefined} apiKey
 * @param {object|null} proxyOptions
 */
export async function getCommandCodeUsage(apiKey, proxyOptions = null) {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "Command Code API key not available. Add a key to view usage." };
  }

  const headers = {
    Authorization: `Bearer ${apiKey.trim()}`,
    Accept: "application/json",
  };

  const get = async (route) => {
    const response = await proxyAwareFetch(
      BASE + route,
      { method: "GET", headers },
      proxyOptions,
    );
    return response;
  };

  try {
    const whoamiRes = await get(qs("/alpha/whoami", { limits: "1" }));
    if ((whoamiRes as any).status === 401 || (whoamiRes as any).status === 403) {
      return { plan: "Command Code", message: "Command Code authentication failed. Check the API key." };
    }
    if (!(whoamiRes as any).ok) {
      return { plan: "Command Code", message: `Command Code usage API error (${(whoamiRes as any).status})` };
    }
    const whoami = await (whoamiRes as any).json().catch(() => ({}));
    const orgId = whoami?.org?.id ?? null;

    const [creditsRes, subsRes] = await Promise.all([
      get(qs("/alpha/billing/credits", { orgId })),
      get(qs("/alpha/billing/subscriptions", { orgId })),
    ]);

    if ((creditsRes as any).status === 401 || (creditsRes as any).status === 403 || (subsRes as any).status === 401 || (subsRes as any).status === 403) {
      return { plan: "Command Code", message: "Command Code authentication failed. Check the API key." };
    }
    if (!(creditsRes as any).ok) {
      return { plan: "Command Code", message: `Command Code credits API error (${(creditsRes as any).status})` };
    }
    if (!(subsRes as any).ok) {
      return { plan: "Command Code", message: `Command Code subscriptions API error (${(subsRes as any).status})` };
    }

    const creditsBody = await (creditsRes as any).json().catch(() => ({}));
    const subsBody = await (subsRes as any).json().catch(() => ({}));
    const planId = subsBody?.data?.planId ?? null;
    const plan = (planId && PLAN_NAMES[planId]) || planId || "Command Code";
    const cap = planId ? (PLAN_CAPS[planId] || 0) : 0;
    const c = creditsBody?.credits || {};
    const monthlyCredits = toFiniteNumber(c.monthlyCredits, 0);
    const purchasedCredits = toFiniteNumber(c.purchasedCredits, 0);
    const freeCredits = toFiniteNumber(c.freeCredits, 0);
    const extraBalance = purchasedCredits + freeCredits;
    const remaining = monthlyCredits + extraBalance;
    const used = cap > 0 ? Math.max(0, cap - remaining) : 0;
    const total = cap > 0 ? cap : remaining;
    const remainingPercentage =
      total > 0 ? Math.max(0, Math.min(100, Math.round((remaining / total) * 100))) : 100;

    const quotas = {};
    (quotas as any).Credits = {
      used,
      total,
      remaining,
      remainingPercentage,
      monthlyCredits,
      purchasedCredits,
      freeCredits,
      extraBalance,
      isCreditBalance: false,
      unlimited: cap <= 0,
      resetAt: parseResetTime(subsBody?.data?.currentPeriodEnd),
    };

    const fiveHour = windowQuota(creditsBody?.windowLimits?.fiveHour);
    if (fiveHour) quotas["Session (5h)"] = fiveHour;
    const weekly = windowQuota(creditsBody?.windowLimits?.weekly);
    if (weekly) (quotas as any).Weekly = weekly;

    return { plan, quotas };
  } catch (error) {
    return { message: `Command Code error: ${error.message}` };
  }
}
