import { ACCOUNT_FILTER_OPTIONS, type QuotaAccountFilter } from "./utils";
import { translate } from "@/i18n/runtime";
import { Skeleton } from "@/shared/components/Loading";
import type { QuotaSourceView, QuotaStatusFilter } from "./quotaSources";

type QuotaSidebarProps = {
  accountFilter: QuotaAccountFilter;
  accountCounts: Record<QuotaAccountFilter, number>;
  onAccountFilterChange: (filter: QuotaAccountFilter) => void;
  view: QuotaSourceView;
  sourceCounts: Record<QuotaSourceView, number>;
  onViewChange: (view: QuotaSourceView) => void;
  statusFilter: QuotaStatusFilter;
  statusCounts: Partial<Record<QuotaStatusFilter, number>>;
  onStatusFilterChange: (filter: QuotaStatusFilter) => void;
  loading?: boolean;
};

const SOURCE_ITEMS: { key: QuotaSourceView; label: string; icon: string }[] = [
  { key: "all", label: "Overview", icon: "grid_view" },
  { key: "builtin", label: "Built-in providers", icon: "deployed_code" },
  { key: "browser", label: "Browser authorized", icon: "language" },
  { key: "local_agent", label: "Local agents", icon: "terminal" },
];

const STATUS_ITEMS: { key: QuotaStatusFilter; label: string }[] = [
  { key: "all", label: "All statuses" },
  { key: "critical", label: "Critical" },
  { key: "balance", label: "Balance based" },
  { key: "window", label: "Quota windows" },
  { key: "query-error", label: "Quota query errors" },
];

function filterRowClass(active: boolean): string {
  return `flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
    active ? "bg-surface-2 font-medium text-text-main" : "text-text-muted hover:bg-surface-2/60 hover:text-text-main"
  }`;
}

/**
 * Left rail of the quota page: source views and filters
 *
 * @param {QuotaSidebarProps} props component props
 * @return {JSX.Element} sidebar
 */
export default function QuotaSidebar({
  accountFilter,
  accountCounts,
  onAccountFilterChange,
  view,
  sourceCounts,
  onViewChange,
  statusFilter,
  statusCounts,
  onStatusFilterChange,
  loading = false,
}: QuotaSidebarProps) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-2.5 rounded-[14px] border border-border-subtle bg-surface p-2 shadow-[var(--shadow-soft)]">
        <div>
          <div className="px-2.5 py-1 text-[11px] font-medium text-text-subtle">
            {translate("Quota sources")}
          </div>
          <nav className="space-y-0.5">
            {SOURCE_ITEMS.map((item) => {
              const active = view === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onViewChange(item.key)}
                  aria-pressed={active}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? "bg-primary/10 text-primary"
                      : "text-text-muted hover:bg-surface-2 hover:text-text-main"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="material-symbols-outlined text-[16px]">{item.icon}</span>
                    <span className="truncate">{translate(item.label)}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] tabular-nums">
                    {loading ? <Skeleton className="h-3.5 w-5 rounded" /> : <span>{sourceCounts[item.key] ?? 0}</span>}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-border-subtle pt-2">
          <div className="px-2.5 pb-1 text-[11px] font-medium text-text-subtle">
            {translate("Account status")}
          </div>
          <div role="group" aria-label={translate("Account status")} className="space-y-0.5">
            {ACCOUNT_FILTER_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={accountFilter === option.value}
                onClick={() => onAccountFilterChange(option.value)}
                className={filterRowClass(accountFilter === option.value)}
              >
                <span>{translate(option.label)}</span>
                {loading ? (
                  <Skeleton className="h-3.5 w-5 rounded" />
                ) : (
                  <span className="text-[11px] tabular-nums text-text-subtle">{accountCounts[option.value]}</span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-border-subtle pt-2">
          <div className="px-2.5 pb-1 text-[11px] font-medium text-text-subtle">
            {translate("Quota status and type")}
          </div>
          <div className="space-y-0.5">
            {STATUS_ITEMS.map((item) => {
              const active = statusFilter === item.key;
              const count = statusCounts[item.key];
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onStatusFilterChange(item.key)}
                  aria-pressed={active}
                  className={filterRowClass(active)}
                >
                  <span>{translate(item.label)}</span>
                  {loading ? (
                    <Skeleton className="h-3.5 w-5 rounded" />
                  ) : count !== undefined ? (
                    <span
                      className={`text-[11px] tabular-nums ${
                        item.key === "critical" && count > 0 ? "text-danger" : "text-text-subtle"
                      }`}
                    >
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
