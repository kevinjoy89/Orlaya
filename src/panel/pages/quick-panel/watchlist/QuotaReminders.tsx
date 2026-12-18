/**
 * Overview quota reminder block.
 *
 * Renders below the trend and above the ranking: at most three projects that
 * need attention, one compressed line when the watch scope is healthy, and
 * nothing when the scope has no comparable data.
 */
import { useEffect, useState } from "react";
import { formatQuotaCountdown, formatQuotaPercent } from "../quota/model";
import type { QuickPanelLocale } from "../strings";
import {
  buildOverviewReminders,
  type OverviewReminders,
  type ReminderInput,
} from "./reminders";
import { watchlistText, type WatchlistStringKey } from "./watchlistStrings";

/** Interval at which the mounted reminder block refreshes its countdowns */
export const REMINDER_TICK_MS = 60_000;

export interface QuotaRemindersProps {
  locale: QuickPanelLocale;
  /** All known projects, unfiltered by the watch scope */
  items: ReminderInput[];
  /** Persisted starred project ids */
  stars: string[];
  /** Precomputed reminders; recomputed from items and stars when omitted */
  reminders?: OverviewReminders;
  /** Fixed clock for deterministic countdowns; the block ticks itself when omitted */
  now?: number;
  /** Open the full quota page in the quick panel */
  onOpenQuota?: () => void;
}

export interface QuotaRemindersViewProps extends QuotaRemindersProps {
  now: number;
}

type Translate = (key: WatchlistStringKey) => string;

/**
 * Schedule one callback per minute so mounted countdowns keep counting down.
 *
 * @param onTick Callback invoked on every tick
 * @return Cleanup that cancels the scheduled ticks
 */
export function scheduleReminderTick(onTick: () => void): () => void {
  const timer = setInterval(onTick, REMINDER_TICK_MS);
  return () => clearInterval(timer);
}

function reminderCountdown(entry: ReminderInput, nowMs: number, t: Translate): string {
  if (entry.level === "auth") return t("authRequired");
  if (entry.level === "unknown") return "—";
  return formatQuotaCountdown(entry.windowResetAt, nowMs) ?? "—";
}

function reminderName(entry: ReminderInput): string {
  const providerLabel = typeof entry.providerLabel === "string" ? entry.providerLabel.trim() : "";
  const windowName = typeof entry.windowName === "string" ? entry.windowName.trim() : "";
  return [providerLabel, windowName].filter(Boolean).join(" · ");
}

function reminderBarWidth(percent: number | null): string {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return "0%";
  return `${Math.max(0, Math.min(100, percent))}%`;
}

/**
 * Presentational quota reminder block for the overview tab.
 *
 * @param props Locale, projects, stars, the current time and the quota page handoff
 * @return The reminder markup, or an empty render when there is no data
 */
export function QuotaRemindersView({
  locale,
  items,
  stars,
  reminders,
  now,
  onOpenQuota,
}: QuotaRemindersViewProps) {
  const t = (key: WatchlistStringKey, vars?: Record<string, string | number>) =>
    watchlistText(locale, key, vars);
  const resolved = reminders || buildOverviewReminders(items, stars);
  if (resolved.mode === "hidden") return null;

  const lowestText =
    resolved.lowest.status === "known"
      ? formatQuotaPercent(resolved.lowest.percent)
      : t("unknownPercent");
  const healthy = resolved.mode === "healthy";
  const titleKey: WatchlistStringKey = healthy ? "remindersHealthyTitle" : "remindersTitle";

  return (
    <section
      className="qp-quota-reminders"
      data-testid="qp-quota-reminders"
      data-reminder-mode={resolved.mode}
      aria-label={t(titleKey)}
    >
      <div className="qp-quota-reminders-head">
        <h3>{t(titleKey)}</h3>
        <button
          type="button"
          className="qp-quota-reminders-open qp-link"
          data-testid="qp-quota-reminders-open"
          onClick={() => onOpenQuota?.()}
        >
          {t("viewAll")} ›
        </button>
      </div>
      {healthy ? (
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
        <ul className="qp-quota-reminders-list">
          {resolved.entries.map((entry) => (
            <li
              key={entry.id}
              className={`qp-quota-reminder qp-quota-reminder-${entry.level}`}
              data-quota-reminder={entry.id}
              data-reminder-level={entry.level}
            >
              <span className="qp-quota-reminder-name">{reminderName(entry)}</span>
              <span className="qp-quota-reminder-track" aria-hidden="true">
                <span
                  className="qp-quota-reminder-fill"
                  style={{ width: reminderBarWidth(entry.worstPercent) }}
                />
              </span>
              <span className="qp-quota-reminder-percent">
                {formatQuotaPercent(entry.worstPercent)}
              </span>
              <span className="qp-quota-reminder-reset">
                {reminderCountdown(entry, now, t)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Quota reminder block that refreshes its countdowns every minute while mounted.
 *
 * @param props Locale, projects, stars, an optional fixed clock and the quota page handoff
 * @return The reminder markup, or an empty render when there is no data
 */
export function QuotaReminders(props: QuotaRemindersProps) {
  const [, setTick] = useState(0);
  const fixedNow =
    typeof props.now === "number" && Number.isFinite(props.now) ? props.now : null;
  useEffect(() => {
    if (fixedNow !== null) return;
    return scheduleReminderTick(() => setTick((value) => value + 1));
  }, [fixedNow]);
  return <QuotaRemindersView {...props} now={fixedNow ?? Date.now()} />;
}

export default QuotaReminders;
