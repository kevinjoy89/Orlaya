import { translate } from "@/i18n/runtime";
import type { QuotaData, QuotaRawState } from "./types";

type ResetCreditItem = NonNullable<NonNullable<QuotaRawState["resetCredits"]>["credits"]>[number];

type CodexResetCreditsBarProps = {
  quota?: QuotaData | null;
  disabled?: boolean;
  loading?: boolean;
  onUseCredit?: () => void;
  onViewDetails?: () => void;
};

/**
 * Extract the available Codex reset credit count from a quota payload
 *
 * @param {QuotaData | null | undefined} quota Quota entry for a Codex connection
 * @return {number} Non-negative available reset credit count
 */
export function getCodexResetCreditCount(quota: QuotaData | null | undefined): number {
  const value = quota?.raw?.resetCredits?.availableCount;
  const count = typeof value === "number" ? value : Number(value);
  return Number.isFinite(count) ? Math.max(0, count) : 0;
}

/**
 * Pick the earliest non-expired reset credit timestamp from a Codex quota payload
 *
 * @param {QuotaData | null | undefined} quota Quota entry for a Codex connection
 * @return {string | null} ISO timestamp of the earliest usable reset credit, or null
 */
export function getCodexResetCreditExpiry(quota: QuotaData | null | undefined): string | null {
  const resetCredits = quota?.raw?.resetCredits;
  if (!resetCredits) return null;

  const credits: ResetCreditItem[] = Array.isArray(resetCredits.credits)
    ? resetCredits.credits
    : [];
  if (credits.length > 0) {
    const now = Date.now();
    const candidates = credits
      .filter((credit) => {
        const status = String(credit?.status || "unknown").toLowerCase();
        return status === "available" || status === "active" || status === "unknown";
      })
      .map((credit) => {
        const ts = credit?.expiresAt ? new Date(credit.expiresAt).getTime() : Number.NaN;
        return { ts, expiresAt: credit?.expiresAt || null };
      })
      .filter((item): item is { ts: number; expiresAt: string } =>
        Boolean(item.expiresAt) && Number.isFinite(item.ts) && item.ts > now,
      )
      .sort((a, b) => a.ts - b.ts);
    if (candidates[0]?.expiresAt) return candidates[0].expiresAt;
  }

  if (typeof resetCredits.expiresAt === "string" && resetCredits.expiresAt.trim()) {
    const ts = new Date(resetCredits.expiresAt).getTime();
    if (Number.isFinite(ts) && ts > Date.now()) {
      return resetCredits.expiresAt;
    }
  }
  return null;
}

/**
 * Format a Codex reset credit expiry timestamp using the active UI locale
 *
 * @param {string | null | undefined} value ISO timestamp string
 * @return {string | null} Compact localized date-time string, or null when invalid
 */
export function formatCodexResetCreditExpiry(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;

  const lang = typeof document !== "undefined" ? document.documentElement?.lang || undefined : undefined;
  const includeYear = date.getFullYear() !== new Date().getFullYear();
  return date.toLocaleString(lang, {
    ...(includeYear ? { year: "numeric" } : {}),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * Compact footer bar under Codex quota windows showing available reset credits,
 * earliest expiry time, auto-use reminder, and manual consume trigger
 *
 * @param {CodexResetCreditsBarProps} props Component props
 * @return {JSX.Element} Reset credits summary bar
 */
export default function CodexResetCreditsBar({
  quota,
  disabled = false,
  loading = false,
  onUseCredit,
  onViewDetails,
}: CodexResetCreditsBarProps) {
  const count = getCodexResetCreditCount(quota);
  const expiryIso = count > 0 ? getCodexResetCreditExpiry(quota) : null;
  const formattedExpiry = formatCodexResetCreditExpiry(expiryIso);
  const countLabel =
    count === 1
      ? translate("1 reset credit")
      : translate("{count} reset credits").replace("{count}", String(count));
  const hasDetails = count > 0 || (quota?.raw?.resetCredits?.credits?.length ?? 0) > 0;

  return (
    <div
      data-testid="codex-reset-credits-bar"
      className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-border-subtle/70 pt-2 text-[11px] leading-tight text-text-muted"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="material-symbols-outlined shrink-0 text-[14px] text-text-subtle">
          restart_alt
        </span>
        {hasDetails && onViewDetails ? (
          <button
            type="button"
            onClick={onViewDetails}
            className="font-medium text-text-main transition-colors hover:text-primary hover:underline"
            title={translate("View reset credit details")}
          >
            {countLabel}
          </button>
        ) : (
          <span className="font-medium text-text-main">{countLabel}</span>
        )}
        {count > 0 && formattedExpiry && (
          <span className="whitespace-nowrap tabular-nums">
            · {translate("Valid until {time}").replace("{time}", formattedExpiry)}
          </span>
        )}
        {count > 0 && (
          <span className="whitespace-nowrap">
            · {translate("Not used automatically")}
          </span>
        )}
      </div>

      {count > 0 && onUseCredit && (
        <button
          type="button"
          onClick={onUseCredit}
          disabled={disabled || loading}
          aria-label={translate("Use 1")}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-border-subtle bg-surface-2 px-2.5 text-[11px] font-medium text-text-main transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading && (
            <span className="material-symbols-outlined animate-spin text-[12px]">
              progress_activity
            </span>
          )}
          <span>{translate("Use 1")}</span>
        </button>
      )}
    </div>
  );
}
