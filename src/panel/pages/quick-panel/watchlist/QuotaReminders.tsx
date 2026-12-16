/**
 * Overview quota reminder block.
 *
 * Renders below the trend and above the ranking: at most three projects that
 * need attention, one compressed line when the watch scope is healthy, and
 * nothing when the scope has no comparable data.
 */
import { formatQuotaPercent } from "../quota/model";
import type { QuickPanelLocale } from "../strings";
import {
  buildOverviewReminders,
  type OverviewReminders,
  type ReminderInput,
} from "./reminders";
import { watchlistText, type WatchlistStringKey } from "./watchlistStrings";

export interface QuotaRemindersProps {
  locale: QuickPanelLocale;
  /** All known projects, unfiltered by the watch scope */
  items: ReminderInput[];
  /** Persisted starred project ids */
  stars: string[];
  /** Precomputed reminders; recomputed from items and stars when omitted */
  reminders?: OverviewReminders;
  /** Open the full quota page in the quick panel */
  onOpenQuota?: () => void;
}

/**
 * Presentational quota reminder block for the overview tab.
 *
 * @param props Locale, projects, stars and the quota page handoff
 * @return The reminder markup, or an empty render when there is no data
 */
export function QuotaReminders({
  locale,
  items,
  stars,
  reminders,
  onOpenQuota,
}: QuotaRemindersProps) {
  const t = (key: WatchlistStringKey, vars?: Record<string, string | number>) =>
    watchlistText(locale, key, vars);
  const resolved = reminders || buildOverviewReminders(items, stars);
  if (resolved.mode === "hidden") return null;

  const lowestText =
    resolved.lowest.status === "known"
      ? formatQuotaPercent(resolved.lowest.percent)
      : t("unknownPercent");

  return (
    <section
      className="qp-quota-reminders"
      data-testid="qp-quota-reminders"
      data-reminder-mode={resolved.mode}
      aria-label={t("remindersTitle")}
    >
      {resolved.mode === "healthy" ? (
        <p className="qp-quota-reminders-healthy" data-testid="qp-quota-reminders-healthy">
          <span className="qp-quota-reminders-healthy-dot" aria-hidden="true" />
          {t("healthyLine", { count: resolved.summary?.count ?? resolved.watchedCount })}
          <span className="qp-quota-reminders-sep" aria-hidden="true">
            ·
          </span>
          <span>
            {t("remindersLowest")} <b>{lowestText}</b>
          </span>
        </p>
      ) : (
        <>
          <div className="qp-quota-reminders-head">
            <h3>{t("remindersTitle")}</h3>
            <span className="qp-quota-reminders-lowest">
              {t("remindersLowest")} <b>{lowestText}</b>
            </span>
          </div>
          <ul className="qp-quota-reminders-list">
            {resolved.entries.map((entry) => (
              <li
                key={entry.id}
                className={`qp-quota-reminder qp-quota-reminder-${entry.level}`}
                data-quota-reminder={entry.id}
                data-reminder-level={entry.level}
              >
                <span className="qp-quota-reminder-name">
                  {entry.providerLabel}
                  {entry.accountLabel ? (
                    <span className="qp-quota-reminder-account"> {entry.accountLabel}</span>
                  ) : null}
                </span>
                <span className="qp-quota-reminder-percent">
                  {formatQuotaPercent(entry.worstPercent)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <button
        type="button"
        className="qp-quota-reminders-open qp-link"
        data-testid="qp-quota-reminders-open"
        onClick={() => onOpenQuota?.()}
      >
        {t("openQuota")} ↗
      </button>
    </section>
  );
}

export default QuotaReminders;
