import { translate } from "@/i18n/runtime";
import QuotaRing from "./QuotaRing";
import {
  formatResetTimeDisplay,
  getRemainingPercentage,
  isCreditBalanceQuota,
} from "./utils";
import type { QuotaRow, QuotaUsageSummary } from "./types";

type QuotaDialPanelProps = {
  quotas?: QuotaRow[];
  message?: string;
  noteType?: string;
  clientOffline?: boolean;
  usageSummary?: QuotaUsageSummary;
  providerName?: string;
  error?: string;
  loading?: boolean;
  layout?: "default" | "rings" | "row";
  preferBars?: boolean;
  showCachedLabel?: boolean;
  amountFirst?: boolean;
  timeKind?: "reset" | "explicit-reset" | "expiry" | "credit-cycle" | "token-expiry";
  onHideQuota?: (row: QuotaRow) => void;
};

// Ring order of the window quotas in the row layout: session, weekly, MCP, credits
function rowRingOrder(name = ""): number {
  const lower = name.toLowerCase();
  if (lower.startsWith("session")) return 0;
  if (lower.startsWith("weekly")) return 1;
  if (lower.startsWith("mcp")) return 2;
  if (lower === "credits") return 3;
  return 99;
}

/**
 * Quota dial panel: the main ring shows the tightest quota and the rest render as thin bars,
 * or renders multiple compact rings side-by-side when layout is "rings"
 *
 * @param {QuotaDialPanelProps} props component props
 * @return {JSX.Element} quota panel
 */
export default function QuotaDialPanel({
  quotas = [],
  message,
  noteType,
  clientOffline = false,
  usageSummary,
  providerName,
  error,
  loading,
  layout = "default",
  preferBars = false,
  showCachedLabel = false,
  amountFirst = false,
  timeKind = "reset",
  onHideQuota,
}: QuotaDialPanelProps) {
  if (loading) {
    return (
      <div className="flex items-center justify-center gap-3 py-6">
        <span className="material-symbols-outlined text-[24px] animate-spin text-text-muted">
          progress_activity
        </span>
      </div>
    );
  }

  if (error) {
    if (layout === "row") {
      return (
        <div className="flex items-start gap-1.5 text-xs text-danger">
          <span className="material-symbols-outlined shrink-0 text-[15px]">error</span>
          <span className="leading-relaxed">{translate(error)}</span>
        </div>
      );
    }
    return (
      <div className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2.5">
        <div className="flex items-start gap-2">
          <span className="material-symbols-outlined text-[16px] text-danger">
            error
          </span>
          <p className="text-xs leading-relaxed text-danger">{translate(error)}</p>
        </div>
      </div>
    );
  }

  const rows = Array.isArray(quotas) ? quotas : [];
  const balances = rows.filter((row: QuotaRow) => isCreditBalanceQuota(row));
  const limits = rows.filter((row: QuotaRow) => !isCreditBalanceQuota(row));

  const renderRowBalances = () => {
    if (balances.length === 0) return null;
    const primary = balances[0];
    const secondary = balances.slice(1);
    const primaryCurrency = getBalanceCurrency(primary);
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-2xl font-semibold leading-tight tracking-tight text-text-main tabular-nums">
            {formatBalanceAmount(primary.remaining ?? primary.total ?? 0)}
          </span>
          {primaryCurrency && (
            <span className="text-xs font-medium text-text-muted">{primaryCurrency}</span>
          )}
          <span className="text-xs text-text-subtle">
            · {getBalanceLabel(primary, balances.length === 1)}
          </span>
        </div>
        {secondary.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs tabular-nums">
            {secondary.map((row: QuotaRow, index: number) => (
              <span
                key={`${row.name || "balance"}-${index + 1}`}
                className="inline-flex items-baseline gap-1.5"
              >
                <span className="text-text-subtle">{getBalanceLabel(row, false)}</span>
                <span className="font-medium text-text-muted">
                  {formatBalanceAmount(row.remaining ?? row.total ?? 0)}
                </span>
              </span>
            ))}
          </div>
        )}
      </div>
    );
  };

  // Row layout: balance sits flush left with its sub-ledger on a wrap-safe line below;
  // when usage packs or rate windows coexist with a balance, render both without hiding packs
  if (layout === "row" && balances.length > 0 && limits.length === 0) {
    return renderRowBalances();
  }

  const renderDefaultBalances = () => {
    if (balances.length === 0) return null;
    const primary = balances[0];
    const secondary = balances.slice(1);
    const primaryAmount = primary.remaining ?? primary.total ?? 0;
    const primaryCurrency = getBalanceCurrency(primary);
    const isSingle = balances.length === 1;
    const secondaryGridClass =
      secondary.length === 1
        ? "grid-cols-1"
        : secondary.length === 2
          ? "grid-cols-2"
          : "grid-cols-3";

    return (
      <div className="flex flex-col gap-3 px-1 py-3.5">
        <div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[28px] font-semibold leading-none tracking-tight text-text-main tabular-nums">
              {formatBalanceAmount(primaryAmount)}
            </span>
            {primaryCurrency && (
              <span className="text-[13px] font-medium text-text-muted">
                {primaryCurrency}
              </span>
            )}
          </div>
          <div className="mt-1 text-[11px] text-text-muted">
            {getBalanceLabel(primary, isSingle)}
          </div>
        </div>

        {secondary.length > 0 && (
          <div className={`grid ${secondaryGridClass} gap-2 border-t border-black/5 pt-2.5 dark:border-white/5`}>
            {secondary.map((row: QuotaRow, index: number) => {
              const amount = row.remaining ?? row.total ?? 0;
              const currency = getBalanceCurrency(row);
              return (
                <div
                  key={`${row.name || "balance"}-${index + 1}`}
                  className={`min-w-0 rounded-lg bg-surface-2 py-2 ${secondary.length >= 3 ? "px-2" : "px-2.5"}`}
                >
                  <div className="truncate text-[10px] text-text-muted">
                    {getBalanceLabel(row, false)}
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-1 tabular-nums">
                    <span className={`${secondary.length >= 3 ? "text-[13px]" : "text-sm"} truncate font-semibold text-text-main`}>
                      {formatBalanceAmount(amount)}
                    </span>
                    {currency && (
                      <span className="shrink-0 text-[10px] font-medium text-text-muted">
                        {currency}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  // Balance rows carry an amount, not a quota ceiling — render them as numbers
  if (layout !== "row" && balances.length > 0 && limits.length === 0) {
    return renderDefaultBalances();
  }

  if (limits.length === 0) {
    if (message) {
      const usageLine = formatUsageSummary(usageSummary);
      if (layout === "row") {
        return (
          <div className="space-y-1">
            <p className="text-xs leading-relaxed text-text-muted">
              {providerName ? `${providerName}：` : ""}
              {noteSentence(noteType)}
            </p>
            {usageLine ? (
              <p className="text-[11px] tabular-nums text-text-subtle">{usageLine}</p>
            ) : null}
          </div>
        );
      }
      return (
        <div className="rounded-lg bg-surface-2 px-3 py-3">
          <p className="text-xs leading-relaxed text-text-muted">
            {providerName ? `${providerName}：` : ""}
            {noteSentence(noteType)}
          </p>
          {usageLine ? (
            <p className="mt-2 text-[11px] leading-relaxed text-text-muted">
              {usageLine}
            </p>
          ) : null}
        </div>
      );
    }
    if (clientOffline) {
      return (
        <div className={`${layout === "row" ? "py-1 text-left" : "py-6 text-center"} text-xs text-text-muted`}>
          {translate("WorkBuddy is not running; open the WorkBuddy app and refresh")}
        </div>
      );
    }
    return (
      <div className={`${layout === "row" ? "py-1 text-left" : "py-6 text-center"} text-xs text-text-muted`}>
        {translate("No quota data available")}
      </div>
    );
  }

  // Row layout: a few windows render as inline rings, many rows as a thin bar grid
  if (layout === "row") {
    const ordered = limits
      .slice()
      .sort((a: QuotaRow, b: QuotaRow) => rowRingOrder(a.name) - rowRingOrder(b.name));

    const hasCreditCount = (row: QuotaRow): boolean =>
      !row.name?.toLowerCase().startsWith("mcp") &&
      ((Number(row.actualTotal) > 0 && row.actualRemaining !== undefined) ||
        (Number(row.total) >= (amountFirst && timeKind !== "reset" ? 1 : 1000) && row.remaining !== undefined));

    const getRowSubLabelParts = (row: QuotaRow): { primary: string; resetLabel?: string } => {
      const hasActual =
        Boolean(row.name?.toLowerCase().startsWith("mcp")) && Number(row.actualTotal) > 0;
      if (hasActual) return { primary: `${row.actualUsed ?? 0} / ${row.actualTotal}` };
      if (Number(row.actualTotal) > 0 && row.actualRemaining !== undefined) {
        const packLabel = Number(row.packCount) > 1
          ? translate("{count} packs").replace("{count}", String(row.packCount))
          : undefined;
        return {
          primary: `${formatActualCreditCount(row.actualRemaining)} / ${formatActualCreditCount(row.actualTotal)}`,
          resetLabel: amountFirst && packLabel && row.resetAt
            ? `${packLabel} · ${formatCompactResetTime(row.resetAt)}`
            : packLabel || (row.resetAt ? formatCompactResetTime(row.resetAt) : undefined),
        };
      }
      const hasCount = Number(row.total) >= (amountFirst && timeKind !== "reset" ? 1 : 1000) && row.remaining !== undefined;
      if (hasCount) {
        const formatCount =
          timeKind === "expiry" || timeKind === "credit-cycle"
            ? formatActualCreditCount
            : formatCompactCount;
        return {
          primary: `${formatCount(row.remaining)} / ${formatCount(row.total)}`,
          resetLabel: row.resetAt ? formatCompactResetTime(row.resetAt) : undefined,
        };
      }
      return {
        primary: row.resetAt ? formatCompactResetTime(row.resetAt) : translate("Not triggered"),
      };
    };

    const renderRowSubLabelContent = (parts: { primary: string; resetLabel?: string; expiringAmount?: string }) => (
      <>
        {parts.primary && <span className="whitespace-nowrap">{parts.primary}</span>}
        {parts.resetLabel ? (
          <span className="whitespace-nowrap">{timeKind === "reset" && "· "}{parts.resetLabel}</span>
        ) : null}
        {parts.expiringAmount && <span className="whitespace-nowrap">{parts.expiringAmount}</span>}
      </>
    );

    const getRowDisplay = (row: QuotaRow) => {
      const name = row.name ? translate(row.name) : "";
      const subLabel = getRowSubLabelParts(row);
      const showAmount = amountFirst && hasCreditCount(row);
      const isCycle = timeKind === "explicit-reset" || (timeKind === "credit-cycle" &&
        (row.id === "credit_group_plan_base" || (row.windowMinutes ?? 0) > 0));
      const isExpiry = timeKind === "expiry" || timeKind === "token-expiry" || (timeKind === "credit-cycle" && !isCycle &&
        (row.windowMinutes === 0 || row.id === "credit_group_benefit"));
      const expiryInFuture = row.resetAt && new Date(row.resetAt).getTime() > Date.now();
      const expiringAmount = isExpiry && expiryInFuture && row.expiringRemaining !== undefined
        ? translate("{count} credits expiring").replace("{count}", formatActualCreditCount(row.expiringRemaining))
        : undefined;
      const approximateExpiry = timeKind === "expiry" && expiringAmount && row.expiringRemaining !== undefined
        ? translate("Approx. {count} credits").replace("{count}", formatActualCreditCount(row.expiringRemaining))
        : undefined;
      const isStartPlan = row.id?.startsWith("start-plan:");
      const amount = timeKind === "expiry" || timeKind === "credit-cycle"
        ? translate("{amount} credits").replace("{amount}", subLabel.primary)
        : subLabel.primary;
      return {
        primary: showAmount ? amount : name,
        secondary: isStartPlan
          ? {
              primary: showAmount ? name : "",
              resetLabel: row.resetAt ? `${translate("Expires At")} ${formatCompactResetTime(row.resetAt, true)}` : undefined,
            }
          : timeKind !== "reset"
          ? {
              primary: timeKind === "explicit-reset" ? "" : Number(row.packCount) > 1
                ? `${name} · ${translate("{count} packs").replace("{count}", String(row.packCount))}`
                : name,
              resetLabel: row.resetAt
                ? `${translate(isExpiry ? (expiryInFuture ? "Next expiration" : "Expires At") : isCycle ? "Reset time" : "Quota time")} ${formatCompactResetTime(row.resetAt, true)}${approximateExpiry ? ` · ${approximateExpiry}` : ""}`
                : timeKind === "explicit-reset"
                  ? translate("Not triggered")
                  : undefined,
              expiringAmount: approximateExpiry ? undefined : expiringAmount,
            }
          : showAmount
            ? { primary: name, resetLabel: subLabel.resetLabel }
            : subLabel,
        showAmount,
      };
    };

    const limitsNode =
      (preferBars || ordered.length > 3) ? (
        <div className="@container">
          <div className={`grid grid-cols-1 gap-x-6 gap-y-3 ${
            ordered.length >= 2 ? "@[400px]:grid-cols-2" : ""
          } ${ordered.length >= 3 ? "@[600px]:grid-cols-3" : ""}`}>
            {ordered.map((row: QuotaRow, index) => {
              const percent = getRemainingPercentage(row);
              const rowTone = percent > 70 ? "ok" : percent >= 30 ? "warn" : "err";
              const { primary, secondary, showAmount } = getRowDisplay(row);
              const showCached = showCachedLabel && index === 0;
              const metaParts = showAmount || hasCreditCount(row) || row.resetAt || showCached ? secondary : null;
              return (
                <div key={row.name} className="group min-w-0">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span
                      className={`truncate text-text-main ${showAmount ? "font-semibold tabular-nums" : "font-medium"}`}
                      title={primary}
                    >
                      {primary}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`font-semibold tabular-nums ${rowTone === "err" ? "text-danger" : "text-text-main"}`}
                      >
                        {percent}%
                      </span>
                      {onHideQuota && (
                        <button
                          type="button"
                          onClick={() => onHideQuota(row)}
                          className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                          title={translate("Hide this quota row")}
                          aria-label={translate("Hide this quota row")}
                        >
                          <span className="material-symbols-outlined text-[14px] text-text-subtle hover:text-text-main">
                            close
                          </span>
                        </button>
                      )}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
                    <span
                      className={cnBar(rowTone)}
                      style={{ display: "block", width: `${percent}%`, height: "100%" }}
                    />
                  </div>
                  {metaParts && timeKind === "token-expiry" ? (
                    <div
                      className="mt-1 flex min-w-0 items-center gap-x-1 whitespace-nowrap text-[11px] leading-tight tabular-nums text-text-subtle"
                      title={[metaParts.primary, metaParts.resetLabel].filter(Boolean).join(" · ")}
                    >
                      <span className="min-w-0 truncate">{metaParts.primary}</span>
                      {metaParts.resetLabel && <span className="shrink-0">· {metaParts.resetLabel}</span>}
                    </div>
                  ) : metaParts ? (
                    <div
                      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-tight tabular-nums text-text-subtle"
                      title={timeKind !== "reset" ? secondary.resetLabel : row.resetAt ? formatResetTimeDisplay(row.resetAt) || "" : ""}
                    >
                      {renderRowSubLabelContent(metaParts)}
                      {showCached && (
                        <span className="whitespace-nowrap">
                          {(metaParts.primary || metaParts.resetLabel) && "· "}{translate("Cached")}
                        </span>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : (() => {
        const detailRows = ordered.flatMap((row: QuotaRow) =>
          Array.isArray(row.usageDetails) ? row.usageDetails : [],
        );
        const creditSummaryRow = ordered.find(
          (row: QuotaRow) => row.monthlyCredits !== undefined || row.extraBalance !== undefined,
        );
        // Large token ratios paired with timestamps need wider columns before switching to 3-across
        const hasDetailedSubLabel = ordered.some(
          (row: QuotaRow) => hasCreditCount(row) && Boolean(row.resetAt),
        );
        const gridCols =
          ordered.length >= 3
            ? hasDetailedSubLabel
              ? "@[600px]:grid-cols-3 @[320px]:grid-cols-2"
              : "@[460px]:grid-cols-3 @[300px]:grid-cols-2"
            : ordered.length === 2
              ? "@[320px]:grid-cols-2"
              : "";

        return (
          <div className="@container space-y-2">
            <div className={`grid grid-cols-1 gap-4 ${gridCols}`}>
              {ordered.map((row: QuotaRow) => {
                const percent = getRemainingPercentage(row);
                const ringTone = percent > 70 ? "ok" : percent >= 30 ? "warn" : "err";
                const { primary, secondary, showAmount } = getRowDisplay(row);
                return (
                  <div key={row.name} className="flex min-w-0 items-center gap-3">
                    <QuotaRing percent={percent} tone={ringTone} size={44} stroke={10} />
                    <div className="min-w-0 flex-1">
                      <div
                        className={`truncate text-xs text-text-main ${showAmount ? "font-semibold tabular-nums" : "font-medium"}`}
                        title={primary}
                      >
                        {primary}
                      </div>
                      <div
                        className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-tight tabular-nums text-text-muted"
                        title={timeKind !== "reset" ? secondary.resetLabel : row.resetAt ? formatResetTimeDisplay(row.resetAt) || "" : ""}
                      >
                        {renderRowSubLabelContent(secondary)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {detailRows.length > 0 && (
              <div className="text-xs text-text-muted">
                {translate("MCP details")}：
                {detailRows.map((detail) => `${translate(detail.name)} ${detail.usage}`).join(" · ")}
              </div>
            )}
            {creditSummaryRow && (
              <div className="flex flex-wrap items-center gap-x-4 text-xs tabular-nums text-text-muted">
                {creditSummaryRow.monthlyCredits !== undefined && (
                  <span>
                    {translate("Monthly credits")}: ${Number(creditSummaryRow.monthlyCredits).toFixed(2)}
                  </span>
                )}
                {Number(creditSummaryRow.extraBalance) > 0 && (
                  <span>
                    {translate("Extra balance")}: ${Number(creditSummaryRow.extraBalance).toFixed(2)}
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })();

    if (balances.length > 0) {
      return (
        <div className="space-y-3">
          {renderRowBalances()}
          {limitsNode}
        </div>
      );
    }
    return limitsNode;
  }

  if (layout === "rings") {
    const ringOrder = (name = "") => {
      const lower = name.toLowerCase();
      if (lower.startsWith("session")) return 0;
      if (lower.startsWith("weekly")) return 1;
      if (lower.startsWith("mcp")) return 2;
      if (lower === "credits") return 3;
      return 99;
    };
    const orderedLimits = limits.slice().sort((a: QuotaRow, b: QuotaRow) => ringOrder(a.name) - ringOrder(b.name));
    const gridCols = orderedLimits.length === 1 ? "grid-cols-1" : orderedLimits.length === 2 ? "grid-cols-2" : "grid-cols-3";
    const detailRows = orderedLimits.flatMap((row: QuotaRow) =>
      Array.isArray(row.usageDetails) ? row.usageDetails : []
    );
    const creditSummaryRow = orderedLimits.find(
      (row: QuotaRow) => row.monthlyCredits !== undefined || row.extraBalance !== undefined
    );
    const hasBottomBar = detailRows.length > 0 || Boolean(creditSummaryRow);

    const ringsNode = (
      <div className={hasBottomBar ? "px-2 pt-3 pb-0" : "px-2 py-3"}>
        <div className={`grid ${gridCols} gap-2`}>
          {orderedLimits.map((row: QuotaRow) => {
            const percent = getRemainingPercentage(row);
            const ringTone = percent > 70 ? "ok" : percent >= 30 ? "warn" : "err";
            const isMcp = Boolean(row.name?.toLowerCase().startsWith("mcp"));
            const hasActual = isMcp && Number(row.actualTotal) > 0;
            const compactReset = row.resetAt ? formatCompactResetTime(row.resetAt) : "";
            const fullReset = row.resetAt ? formatResetTimeDisplay(row.resetAt) : "";
            const subLabel = hasActual
              ? `${row.actualUsed ?? 0} / ${row.actualTotal}`
              : compactReset || translate("Not triggered");
            const subTitle =
              hasActual && fullReset
                ? `${translate("Reset")} ${fullReset}`
                : row.remaining !== undefined && Number(row.total) > 0
                  ? fullReset
                    ? `$${Number(row.remaining).toFixed(2)} / $${Number(row.total)} · ${fullReset}`
                    : `$${Number(row.remaining).toFixed(2)} / $${Number(row.total)}`
                  : fullReset || subLabel;

            return (
              <div
                key={row.name}
                className="flex min-w-0 flex-col items-center text-center"
              >
                <QuotaRing percent={percent} tone={ringTone} size={58} stroke={6} />
                <div className="mt-1.5 w-full truncate text-[11px] font-medium text-text-main" title={row.name}>
                  {row.name ? translate(row.name) : ""}
                </div>
                {subLabel ? (
                  <div
                    className="mt-0.5 w-full truncate text-[10px] tabular-nums text-text-muted"
                    title={subTitle}
                  >
                    {subLabel}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {detailRows.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1 border-t border-black/5 py-2.5 dark:border-white/5">
            <span className="text-[10px] text-text-muted">
              {translate("MCP details")}:
            </span>
            {detailRows.map((detail) => (
              <span
                key={detail.name}
                className="inline-flex items-center gap-1 rounded border border-black/10 bg-surface-2 px-1.5 py-0.5 text-[10px] tabular-nums text-text-muted dark:border-white/10"
              >
                <span>{translate(detail.name)}</span>
                <span className="font-medium text-text-main">{detail.usage}</span>
              </span>
            ))}
          </div>
        )}

        {creditSummaryRow && (
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5 border-t border-black/5 py-2.5 text-[10px] tabular-nums dark:border-white/5">
            {creditSummaryRow.monthlyCredits !== undefined && (
              <span className="inline-flex items-center gap-1 rounded border border-black/10 bg-surface-2 px-1.5 py-0.5 text-text-muted dark:border-white/10">
                <span>{translate("Monthly credits")}:</span>
                <span className="font-medium text-text-main">
                  ${Number(creditSummaryRow.monthlyCredits).toFixed(2)}
                </span>
              </span>
            )}
            {Number(creditSummaryRow.extraBalance) > 0 && (
              <span className="inline-flex items-center gap-1 rounded border border-black/10 bg-surface-2 px-1.5 py-0.5 text-text-muted dark:border-white/10">
                <span>{translate("Extra balance")}:</span>
                <span className="font-medium text-text-main">
                  ${Number(creditSummaryRow.extraBalance).toFixed(2)}
                </span>
              </span>
            )}
          </div>
        )}
      </div>
    );

    if (balances.length > 0) {
      return (
        <div className="divide-y divide-black/5 dark:divide-white/5">
          {renderDefaultBalances()}
          {ringsNode}
        </div>
      );
    }
    return ringsNode;
  }

  const sorted = limits
    .slice()
    .sort((a: QuotaRow, b: QuotaRow) => getRemainingPercentage(a) - getRemainingPercentage(b));
  const hero = sorted[0];
  const rest = sorted.slice(1);
  const heroPercent = getRemainingPercentage(hero);
  const tone = heroPercent > 70 ? "ok" : heroPercent >= 30 ? "warn" : "err";

  const defaultLimitsNode = (
    <div className="flex items-center gap-4 px-3 py-4">
      <QuotaRing percent={heroPercent} tone={tone} size={84} stroke={9} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold text-text-main">
          {hero.name}
        </div>
        {hero.resetAt && (
          <div className="mt-0.5 text-[11px] text-text-subtle">
            {translate("Reset")} {formatResetTimeDisplay(hero.resetAt)}
          </div>
        )}
        {rest.length > 0 && (
          <div className="mt-2.5 flex flex-col gap-2">
            {rest.map((row: QuotaRow) => {
              const percent = getRemainingPercentage(row);
              const rowTone =
                percent > 70 ? "ok" : percent >= 30 ? "warn" : "err";
              return (
                <div
                  key={row.name}
                  className="grid grid-cols-[minmax(56px,auto)_1fr_38px] items-center gap-2"
                >
                  <span className="truncate text-[11px] text-text-muted">
                    {row.name}
                  </span>
                  <span className="h-1.5 overflow-hidden rounded-full bg-surface-3">
                    <span
                      className={cnBar(rowTone)}
                      style={{ display: "block", width: `${Math.max(2, percent)}%`, height: "100%" }}
                    />
                  </span>
                  <span className="text-right text-[11px] font-medium tabular-nums text-text-main">
                    {percent}%
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  if (balances.length > 0) {
    return (
      <div className="divide-y divide-black/5 dark:divide-white/5">
        {renderDefaultBalances()}
        {defaultLimitsNode}
      </div>
    );
  }

  return defaultLimitsNode;
}

/**
 * Compose the metered usage line shown under a provider note: range,
 * requests, input/output tokens and spend
 *
 * @param {QuotaUsageSummary|undefined} usageSummary Totals from the usage API
 * @return {string|null} Display line, or null when no totals are available
 */
function formatUsageSummary(usageSummary?: QuotaUsageSummary): string | null {
  if (!usageSummary) return null;
  const num = (value?: number) => Number(value || 0).toLocaleString();
  const parts: string[] = [];
  if (usageSummary.range) parts.push(String(usageSummary.range));
  parts.push(`${num(usageSummary.requests)} ${translate("requests")}`);
  parts.push(
    `${num(usageSummary.inputTokens)} + ${num(usageSummary.outputTokens)} ${translate("tokens")}`
  );
  const usd = Number(usageSummary.usd || 0);
  if (usd > 0) parts.push(`$${usd.toFixed(2)}`);
  return parts.join(" · ");
}

/**
 * Note sentence: localized description for a semantic note type
 * (the provider's raw message stays in the title attribute)
 *
 * @param {string} noteType semantic type returned by the usage API
 * @return {string} localized description
 */
function noteSentence(noteType: string): string {
  if (noteType === "unlimited") return translate("This account has no usage limits");
  if (noteType === "notreported") return translate("The provider did not report usage limits");
  if (noteType === "metered") return translate("Billing is metered and no quota window is exposed");
  if (noteType === "noquota") return translate("No quota data was found for this account");
  if (noteType === "credentials") return translate("Credentials are missing, so the quota cannot be queried");
  if (noteType === "auth") return translate("The credentials were rejected or access is not allowed");
  if (noteType === "parse") return translate("The provider response could not be parsed");
  if (noteType === "perrequest") return translate("Usage is metered per request instead of a quota");
  if (noteType === "unavailable") return translate("The quota query failed");
  return translate("No quota information available");
}

/**
 * Progress bar fill color by remaining ratio
 *
 * @param {"ok" | "warn" | "err"} tone semantic color
 * @return {string} Tailwind background class
 */
function cnBar(tone: "ok" | "warn" | "err"): string {
  if (tone === "err") return "bg-danger";
  if (tone === "warn") return "bg-warning";
  return "bg-success";
}

/**
 * Format reset timestamp into a compact label for multi-ring cards:
 * same-day shows "Reset HH:mm", cross-day shows "MM-DD HH:mm"
 *
 * @param {string} resetAt ISO timestamp string
 * @return {string} compact reset time label
 */
function formatCompactResetTime(resetAt: string, showDate = false): string {
  const date = new Date(resetAt);
  if (Number.isNaN(date.getTime())) {
    return formatResetTimeDisplay(resetAt);
  }
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay && !showDate) {
    return `${translate("Reset")} ${hhmm}`;
  }
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hhmm}`;
}

/**
 * Format a numeric balance while keeping sub-cent precision when non-zero beyond 2 decimals
 *
 * @param {unknown} amount Raw balance value
 * @return {string} Formatted decimal string
 */
function formatBalanceAmount(amount: unknown): string {
  const num = Number(amount);
  if (!Number.isFinite(num)) return "0.00";
  if (Math.abs(num) > 0 && Number(num.toFixed(2)) !== Number(num.toFixed(4))) {
    return num.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  }
  return num.toFixed(2);
}

/**
 * Resolve currency unit for a credit-balance row
 *
 * @param {QuotaRow} row Normalized quota row
 * @return {string} Currency label
 */
function getBalanceCurrency(row: QuotaRow): string {
  const unit = row.currency || (/[(]([^)]+)[)]/.exec(String(row.name || ""))?.[1] ?? "");
  return unit.toLowerCase() === "points" ? translate("points") : unit;
}

function formatCompactCount(value: unknown): string {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "0";
  if (num >= 1_000_000) {
    const m = num / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (num >= 1_000) {
    const k = num / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, "")}K`;
  }
  return String(Math.round(num));
}

/**
 * Format raw credit counts without compact K/M suffix or locale-dependent grouping
 *
 * @param {unknown} value Raw numeric credit value
 * @return {string} Plain decimal string representation
 */
function formatActualCreditCount(value: unknown): string {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "0";
  // Strip binary float noise without rounding away fractional credits or compacting large values
  const normalized = Number(num.toPrecision(14));
  if (!Number.isFinite(normalized) || normalized <= 0) return "0";
  if (Number.isInteger(normalized)) return String(normalized);
  return normalized.toFixed(6).replace(/\.?0+$/, "") || "0";
}

/**
 * Resolve localized label for a credit-balance row
 *
 * @param {QuotaRow} row Normalized quota row
 * @param {boolean} isSingleBalance Whether this card only displays a single balance row
 * @return {string} Localized label
 */
function getBalanceLabel(row: QuotaRow, isSingleBalance: boolean): string {
  const name = String(row.name || "").trim();
  if (name === "Points" && row.currency?.toLowerCase() === "points") return translate("Account balance");
  if (!name || (isSingleBalance && (/^Balance\s*\(/i.test(name) || name === "Credits"))) {
    return translate("Account balance");
  }
  return translate(name);
}
