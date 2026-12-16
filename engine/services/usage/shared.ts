/**
 * Shared usage helpers (cross-provider)
 */

import { PROVIDERS } from "../../providers/index.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

// usage endpoints: single source from registry transport.usage
export const U = (id) => PROVIDERS[id]?.usage || {};

/**
 * Classify the free-text note a usage provider returns.
 *
 * Providers report very different situations through the same `message`
 * field: a genuinely unlimited account, an account without any plan, a
 * blocked credential or a failed query. The UI must not show all of them as
 * "no usage limits", so the note is mapped to a stable semantic type here.
 *
 * @param {string|null|undefined} message Provider note
 * @returns {string} One of none / unlimited / notreported / noquota / credentials / auth / parse / perrequest / metered / unavailable / unknown
 */
export function classifyQuotaNote(message) {
  if (!message) return "none";
  const msg = String(message).toLowerCase();

  // The provider states the account really has no limits
  if (/\bunlimited\b|no limits\b/.test(msg) && !/reported/.test(msg)) {
    return "unlimited";
  }
  // The provider did not report any usage limits — the information is missing,
  // which is not the same as the account being unlimited.
  if (/no usage limits reported|no limits reported|does not report/.test(msg)) {
    return "notreported";
  }
  // The account carries no plan / no quota bucket
  if (/no credit package|no credit allocation|no active|no plan|no quota data|no balance data|no rate-limit data|no subscription|no limit resets/.test(msg)) {
    return "noquota";
  }
  // Credentials are missing entirely
  if (/api key not available|access token not available|credential (is )?(missing|not available)|not connected|is not configured|usage endpoint is not configured|add a key|add credentials|re-?connect|requires? .*account session/.test(msg)) {
    return "credentials";
  }
  // Credentials exist but are rejected
  if (/forbidden|unauthorized|not authorized|access denied|authentication failed|auth(entication)? expired|invalid or expired|requires? admin|re-authorize|rejected the current token|permission/.test(msg)) {
    return "auth";
  }
  // The provider answered, but the payload could not be read
  if (/not json|unable to parse|could not parse|did not contain|missing percent|unexpected response|invalid json response|was not json|no quota data returned/.test(msg)) {
    return "parse";
  }
  // The provider meters usage per request instead of reporting a quota
  if (/usage tracked per request/.test(msg)) {
    return "perrequest";
  }
  // The provider exposes metered usage only and no quota window
  if (/metered usage only|billed by usage|usage is metered/.test(msg)) {
    return "metered";
  }
  // The query itself failed
  if (/unable to fetch|temporarily unavailable|not available$|api error|error:|failed to|usage unavailable/.test(msg)) {
    return "unavailable";
  }
  return "unknown";
}

/**
 * Parse reset date/time to ISO string
 * Handles multiple formats: Unix timestamp (ms), ISO date string, etc.
 */
export function parseResetTime(resetValue) {
  if (!resetValue) return null;

  try {
    // If it's already a Date object
    if (resetValue instanceof Date) {
      return resetValue.toISOString();
    }

    // Unix timestamps from provider APIs may be seconds or milliseconds.
    if (typeof resetValue === 'number') {
      return new Date(resetValue < 1e12 ? resetValue * 1000 : resetValue).toISOString();
    }

    // If it's a numeric string, treat it like a Unix timestamp too.
    if (typeof resetValue === 'string') {
      if (/^\d+$/.test(resetValue)) {
        const timestamp = Number(resetValue);
        return new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp).toISOString();
      }
      return new Date(resetValue).toISOString();
    }

    return null;
  } catch (error) {
    console.warn(`Failed to parse reset time: ${resetValue}`, error);
    return null;
  }
}

export function toFiniteNumber(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function normalizeCloudCodeProjectId(project) {
  if (typeof project === "string") return project.trim() || null;
  if (project && typeof project === "object" && typeof project.id === "string") {
    return project.id.trim() || null;
  }
  return null;
}

export async function fetchWithTimeout(url, opts, ms = 10000, proxyOptions = null) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ms);
  try {
    return await proxyAwareFetch(url, { ...opts, signal: controller.signal }, proxyOptions);
  } finally {
    clearTimeout(timeoutId);
  }
}
