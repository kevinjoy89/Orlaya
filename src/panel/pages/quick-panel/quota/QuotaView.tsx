import { quotaBarClass, quotaTone } from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils";
import { useState } from "react";
import type { QuickPanelLocale } from "../strings";
import {
  QUOTA_FILTERS,
  QUOTA_LEVEL_ORDER,
  filterQuotaItems,
  formatQuotaCountdown,
  formatQuotaPercent,
  maskAccountLabel,
  sortQuotaItems,
  type QuotaFilter,
  type QuotaItemView,
  type QuotaLevel,
  type QuotaWindowView,
} from "./model";
import { quotaText, type QuotaStringKey } from "./quotaStrings";
import {
  computeLowestRemaining,
  resolveWatchScope,
  toWatchlistItems,
} from "../watchlist/model";
import { watchlistText, type WatchlistStringKey } from "../watchlist/watchlistStrings";

export interface QuotaViewProps {
  locale: QuickPanelLocale;
  accounts: QuotaItemView[];
  filter?: QuotaFilter;
  onFilterChange?: (filter: QuotaFilter) => void;
  /** Persisted starred project ids; an empty list watches every enabled project */
  stars?: string[];
  watchlistKnown?: boolean;
  /** Toggle one project's star */
  onToggleStar?: (id: string) => void;
  /** True when the last star write failed */
  starError?: boolean;
  /** Account identities are masked unless the persisted preference is off */
  masked?: boolean;
  loading?: boolean;
  failed?: boolean;
  throttled?: boolean;
  updatedAt?: number | null;
  /** Injectable clock for deterministic countdown rendering in tests */
  now?: number;
  onReauthorize?: () => void;
}

const FILTER_KEYS: Record<QuotaFilter, QuotaStringKey> = {
  all: "filterAll",
  provider: "filterProvider",
  local: "filterLocal",
};

const LEVEL_KEYS: Record<QuotaLevel, QuotaStringKey> = {
  depleted: "statusDepleted",
  tight: "statusTight",
  auth: "statusAuth",
  attention: "statusAttention",
  normal: "statusNormal",
  unknown: "statusUnknown",
};

function describeWindow(window: QuotaWindowView, now: number, locale: QuickPanelLocale): string {
  const t = (key: QuotaStringKey, vars?: Record<string, string | number>) => quotaText(locale, key, vars);
  const countdown = formatQuotaCountdown(window.resetAt, now);
  if (window.kind === "permanent") return t("neverExpires");
  if (window.kind === "recurring") {
    return countdown ? t("resetsIn", { time: countdown }) : t("resetsNow");
  }
  if (window.kind === "one_time") {
    if (countdown) return t("expiresIn", { time: countdown });
    return window.resetAt ? t("expired") : t("expiryUnknown");
  }
  return t("resetTimeUnknown");
}

function formatUpdatedAt(timestamp: number, locale: QuickPanelLocale): string {
  try {
    return new Date(timestamp).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  } catch {
    return new Date(timestamp).toISOString().slice(11, 16);
  }
}

function QuotaWindowRow({
  window,
  locale,
  now,
}: {
  window: QuotaWindowView;
  locale: QuickPanelLocale;
  now: number;
}) {
  const t = (key: QuotaStringKey, vars?: Record<string, string | number>) => quotaText(locale, key, vars);
  const name = window.name || t("windowFallback");
  const display = window.remainingPercent === null ? null : Math.round(window.remainingPercent);
  const tone = display === null ? null : quotaTone(display);
  const percent = window.kind === "permanent" && display === null
    ? t("unlimited")
    : formatQuotaPercent(display);
  return (
    <li
      className={`qp-quota-window qp-quota-window-${window.level}`}
      data-quota-window={window.id}
      data-quota-kind={window.kind}
      data-quota-level={window.level}
    >
      <div className="qp-quota-window-head">
        <span className="qp-quota-window-name">{name}</span>
        <span className={`qp-quota-window-percent ${tone === "err" ? "text-danger" : "text-text-main"}`}>
          {window.balance && display !== null ? `${window.balance} · ` : ""}
          {display === null && window.balance ? window.balance : percent}
        </span>
      </div>
      {tone !== null ? (
        <div className="qp-quota-bar" aria-hidden="true">
          <span className={`qp-quota-bar-fill ${quotaBarClass(tone)}`} style={{ width: `${display}%` }} />
        </div>
      ) : null}
      <div className="qp-quota-window-time">{describeWindow(window, now, locale)}</div>
    </li>
  );
}

/**
 * Star toggle for one quota project.
 *
 * @param props Project id, star state, locale and the toggle callback
 * @return The star button markup
 */
export function QuotaStarButton({
  id,
  starred,
  locale,
  onToggle,
}: {
  id: string;
  starred: boolean;
  locale: QuickPanelLocale;
  onToggle?: (id: string) => void;
}) {
  const label = watchlistText(locale, starred ? "unstar" : "star");
  return (
    <button
      type="button"
      className={starred ? "qp-quota-star qp-quota-star-on" : "qp-quota-star"}
      data-quota-star={id}
      disabled={!onToggle}
      aria-pressed={starred}
      aria-label={label}
      title={label}
      onClick={() => onToggle?.(id)}
    >
      <svg width={15} height={15} viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 3.6l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8z"
          fill={starred ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

function QuotaCard({
  item,
  locale,
  masked,
  now,
  starred,
  onToggleStar,
  onReauthorize,
}: {
  item: QuotaItemView;
  locale: QuickPanelLocale;
  masked: boolean;
  now: number;
  starred: boolean;
  onToggleStar?: (id: string) => void;
  onReauthorize?: () => void;
}) {
  const t = (key: QuotaStringKey, vars?: Record<string, string | number>) => quotaText(locale, key, vars);
  const label = item.accountLabel
    ? (masked ? maskAccountLabel(item.accountLabel) : item.accountLabel)
    : null;
  return (
    <article
      className={`qp-quota-card qp-quota-card-${item.level}`}
      data-quota-id={item.id}
      data-quota-level={item.level}
      data-quota-source={item.source}
    >
      <header className="qp-quota-card-head">
        <div className="qp-quota-identity">
          <span className="qp-quota-provider">{item.providerLabel}</span>
          {label ? <span className="qp-quota-account">{label}</span> : null}
        </div>
        <QuotaStarButton
          id={item.id}
          starred={starred}
          locale={locale}
          onToggle={onToggleStar}
        />
        <span className="qp-quota-badge">{t(LEVEL_KEYS[item.level])}</span>
      </header>
      {item.authRequired ? (
        <div className="qp-quota-auth">
          <p>{t("authBody")}</p>
          <button
            type="button"
            className="qp-quota-action"
            data-quota-reauthorize="true"
            onClick={() => onReauthorize?.()}
          >
            {t("reauthorize")}
          </button>
        </div>
      ) : item.windows.length > 0 ? (
        <ul className="qp-quota-windows">
          {item.windows.map((window) => (
            <QuotaWindowRow key={window.id} window={window} locale={locale} now={now} />
          ))}
        </ul>
      ) : null}
    </article>
  );
}

/**
 * Presentational quota tab: source filter, prioritized account groups and the
 * per-window remaining ratios with reset/expiry descriptors.
 *
 * @param props Quota view state, active filter and callbacks
 * @return The rendered quota tab markup
 */
export function QuotaView({
  locale,
  accounts,
  filter,
  onFilterChange,
  stars = [],
  watchlistKnown = true,
  onToggleStar,
  starError = false,
  masked = true,
  loading = false,
  failed = false,
  throttled = false,
  updatedAt = null,
  now = Date.now(),
  onReauthorize,
}: QuotaViewProps) {
  const [innerFilter, setInnerFilter] = useState<QuotaFilter>("all");
  const activeFilter = filter ?? innerFilter;
  const t = (key: QuotaStringKey, vars?: Record<string, string | number>) => quotaText(locale, key, vars);
  const w = (key: WatchlistStringKey) => watchlistText(locale, key);

  const changeFilter = (next: QuotaFilter) => {
    if (filter === undefined) setInnerFilter(next);
    onFilterChange?.(next);
  };

  const visible = sortQuotaItems(filterQuotaItems(accounts, activeFilter));
  const showLoading = loading && accounts.length === 0;
  const starSet = new Set(stars);
  // The watch scope always covers every known project, never the active filter
  const watchScope = resolveWatchScope(toWatchlistItems(accounts), stars);
  const lowest = computeLowestRemaining(watchScope.watched);
  const lowestText =
    lowest.status === "known" ? formatQuotaPercent(lowest.percent) : w("unknownPercent");

  return (
    <section className="qp-quota" data-testid="qp-quota">
      {watchlistKnown && <div className="qp-quota-watchlist" data-testid="qp-quota-watchlist">
        <span className="qp-quota-watchlist-scope" data-testid="qp-quota-watch-scope">
          {watchScope.starredActive ? w("watchScopeStarred") : w("watchScopeDefault")}
        </span>
        <span className="qp-quota-watchlist-lowest" data-testid="qp-quota-lowest">
          {w("lowestRemaining")} <b>{lowestText}</b>
        </span>
      </div>}
      {starError ? (
        <div className="qp-quota-notice qp-quota-notice-warn" role="status" data-testid="qp-quota-star-error">
          {w("starSaveFailed")}
        </div>
      ) : null}
      <div className="qp-quota-toolbar" role="group" aria-label={t("filterLabel")}>
        {QUOTA_FILTERS.map((value) => {
          const active = value === activeFilter;
          return (
            <button
              key={value}
              type="button"
              className={active ? "qp-quota-filter qp-quota-filter-active" : "qp-quota-filter"}
              data-quota-filter={value}
              aria-pressed={active}
              onClick={() => changeFilter(value)}
            >
              {t(FILTER_KEYS[value])}
            </button>
          );
        })}
      </div>

      {failed ? (
        <div className="qp-quota-notice qp-quota-notice-warn" role="status" data-testid="qp-quota-refresh-failed">
          {t("refreshFailed")}
        </div>
      ) : null}
      {throttled ? (
        <div className="qp-quota-notice" role="status" data-testid="qp-quota-throttled">
          {t("throttled")}
        </div>
      ) : null}
      {updatedAt ? (
        <div className="qp-quota-updated" data-testid="qp-quota-updated">
          {t("updated", { time: formatUpdatedAt(updatedAt, locale) })}
        </div>
      ) : null}

      {showLoading ? (
        <div className="qp-quota-empty" data-testid="qp-quota-loading">
          <span className="qp-spinner" aria-hidden="true" />
          <p>{t("loading")}</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="qp-quota-empty" data-testid="qp-quota-empty">
          <h3>{accounts.length === 0 ? t("emptyTitle") : t("emptyFiltered")}</h3>
          {accounts.length === 0 ? <p>{t("emptyBody")}</p> : null}
        </div>
      ) : (
        <div className="qp-quota-groups">
          {QUOTA_LEVEL_ORDER.map((level) => {
            const groupItems = visible.filter((item) => item.level === level);
            if (groupItems.length === 0) return null;
            return (
              <section key={level} className="qp-quota-group" data-quota-group={level}>
                <h3 className="qp-quota-group-title">{t(LEVEL_KEYS[level])}</h3>
                {groupItems.map((item) => (
                  <QuotaCard
                    key={item.id}
                    item={item}
                    locale={locale}
                    masked={masked}
                    now={now}
                    starred={starSet.has(item.id)}
                    onToggleStar={onToggleStar}
                    onReauthorize={onReauthorize}
                  />
                ))}
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default QuotaView;
