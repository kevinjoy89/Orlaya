// Pure formatting and clipboard helpers for the routing page.
import { formatCompactNumber } from "@/shared/utils/formatCompactNumber";
import type { QuickPanelLocale } from "./strings";
import { routingText } from "./routingStrings";

const EM_DASH = "—";

/**
 * Format the final success ratio as a percentage.
 *
 * @param rate Ratio in the 0..1 range, or null when the period has no requests
 * @return The percentage text, or an em dash for an unknown rate
 */
export function formatSuccessRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return EM_DASH;
  const pct = Math.max(0, Math.min(1, rate)) * 100;
  if (pct >= 100) return "100%";
  if (pct <= 0) return "0%";
  return `${pct.toFixed(2)}%`;
}

/**
 * Format a request duration.
 *
 * @param durationMs Duration in milliseconds, or null when unknown
 * @return A compact duration label, or an em dash when unknown
 */
export function formatDuration(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) return EM_DASH;
  const ms = Math.max(0, Math.round(durationMs));
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/**
 * Format a prompt+completion token total with the shared compact units.
 *
 * @param totalTokens Total token count
 * @return The token label with the Token unit
 */
export function formatTokenCount(totalTokens: number): string {
  const safe = Number.isFinite(totalTokens) ? Math.max(0, Math.floor(totalTokens)) : 0;
  return `${formatCompactNumber(safe)} Token`;
}

/**
 * Describe how long ago a request happened in the active locale.
 *
 * @param timestamp ISO timestamp of the request
 * @param nowMs Current time in milliseconds
 * @param locale Active UI locale
 * @return The relative age, or an empty string for an invalid timestamp
 */
export function formatRelativeTime(timestamp: string, nowMs: number, locale: QuickPanelLocale): string {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return "";
  const diff = Math.max(0, nowMs - parsed);
  if (diff < 5000) return routingText(locale, "justNow");
  if (diff < 60_000) return routingText(locale, "secondsAgo", { count: Math.max(1, Math.floor(diff / 1000)) });
  if (diff < 3_600_000) return routingText(locale, "minutesAgo", { count: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return routingText(locale, "hoursAgo", { count: Math.floor(diff / 3_600_000) });
  return routingText(locale, "daysAgo", { count: Math.floor(diff / 86_400_000) });
}

interface CopyEnvironment {
  clipboard?: { writeText?: (text: string) => Promise<void> };
  document?: Document;
}

/**
 * Copy a sanitized HTTP(S) API address. Any query string, fragment, embedded
 * credential or non-HTTP scheme is rejected/stripped so a key can never reach
 * the clipboard through this helper.
 *
 * @param address Candidate API base address
 * @param env Optional clipboard/document overrides for tests
 * @return True when the sanitized address was written to the clipboard
 */
export async function copyRoutingAddress(address: string, env: CopyEnvironment = {}): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(String(address ?? "").trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  parsed.search = "";
  parsed.hash = "";
  const safe = parsed.toString();

  const clipboard = env.clipboard ?? (typeof navigator !== "undefined" ? (navigator as any).clipboard : undefined);
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(safe);
      return true;
    } catch {
      return false;
    }
  }

  const doc = env.document ?? (typeof document !== "undefined" ? document : undefined);
  if (!doc || typeof doc.createElement !== "function" || typeof doc.execCommand !== "function") return false;
  try {
    const textarea = doc.createElement("textarea");
    textarea.value = safe;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    doc.body?.appendChild(textarea);
    textarea.select();
    const copied = doc.execCommand("copy");
    textarea.remove();
    return Boolean(copied);
  } catch {
    return false;
  }
}
