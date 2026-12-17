// Freshness wording for the quick panel footer.
//
// The footer always answers two questions: when did the data last arrive, and
// is the panel currently fetching. A failed refresh must keep the previous
// successful timestamp visible instead of replacing it with the failure time.

export type QuickPanelFreshness = "never" | "justNow" | "secondsAgo" | "minutesAgo" | "hoursAgo";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * Coarse freshness bucket for the last successful update.
 *
 * A timestamp in the future is treated as just now: clock skew must never
 * produce a negative age in the footer.
 *
 * @param updatedAt Last successful update timestamp, or null before any success
 * @param now Current timestamp
 * @return The freshness bucket used to pick the localized wording
 */
export function quickPanelFreshness(
  updatedAt: number | null | undefined,
  now: number,
): QuickPanelFreshness {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return "never";
  const age = now - updatedAt;
  if (age < 10_000) return "justNow";
  if (age < MINUTE_MS) return "secondsAgo";
  if (age < HOUR_MS) return "minutesAgo";
  return "hoursAgo";
}

/**
 * Format the last successful update as a wall clock time.
 *
 * @param updatedAt Last successful update timestamp, or null
 * @param locale Active panel locale
 * @return The localized time, or an empty string before any successful update
 */
export function formatQuickPanelUpdatedAt(
  updatedAt: number | null | undefined,
  locale: string,
): string {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return "";
  try {
    return new Date(updatedAt).toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return new Date(updatedAt).toISOString().slice(11, 19);
  }
}

/**
 * @param updatedAt Last successful update timestamp, or null
 * @param now Current timestamp
 * @return Whole seconds since the last successful update, floored at zero
 */
export function quickPanelAgeSeconds(
  updatedAt: number | null | undefined,
  now: number,
): number | null {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return null;
  return Math.max(0, Math.floor((now - updatedAt) / 1000));
}
