import { translate } from "@/i18n/runtime";
import { Skeleton } from "@/shared/components/Loading";
import { matchesQuotaStatusFilter } from "./quotaSources";
import type {
  QuotaConnection,
  QuotaData,
  QuotaErrors,
} from "./types";

type QuotaSummaryBarProps = {
  connections?: QuotaConnection[];
  quotaData?: Record<string, QuotaData>;
  errors?: QuotaErrors;
  loading?: boolean;
};

/**
 * Compact quota summary: matching accounts / critical / query errors
 *
 * @param {QuotaSummaryBarProps} props component props
 * @return {JSX.Element} summary card
 */
export default function QuotaSummaryBar({
  connections = [],
  quotaData = {},
  errors = {},
  loading = false,
}: QuotaSummaryBarProps) {
  const critical = connections.filter((conn) =>
    matchesQuotaStatusFilter("critical", [conn], quotaData, errors),
  ).length;
  const queryErrors = connections.filter((conn) =>
    matchesQuotaStatusFilter("query-error", [conn], quotaData, errors),
  ).length;

  return (
    <div className="rounded-[14px] border border-border-subtle bg-surface p-3 shadow-[var(--shadow-soft)]">
      <div className="grid grid-cols-3 divide-x divide-border-subtle text-center">
        <div className="px-1">
          {loading ? (
            <Skeleton className="mx-auto my-0.5 h-6 w-8 rounded-md" />
          ) : (
            <div className="text-lg font-semibold tabular-nums text-primary">
              {connections.length}
            </div>
          )}
          <div className="mt-0.5 truncate text-[11px] text-text-muted">{translate("Matching accounts")}</div>
        </div>

        <div className="px-1">
          {loading ? (
            <Skeleton className="mx-auto my-0.5 h-6 w-8 rounded-md" />
          ) : (
            <div className={`text-lg font-semibold tabular-nums ${critical ? "text-danger" : "text-text-main"}`}>
              {critical}
            </div>
          )}
          <div className="mt-0.5 truncate text-[11px] text-text-muted">{translate("Critical")}</div>
        </div>

        <div className="px-1">
          {loading ? (
            <Skeleton className="mx-auto my-0.5 h-6 w-8 rounded-md" />
          ) : (
            <div className={`text-lg font-semibold tabular-nums ${queryErrors ? "text-warning" : "text-text-main"}`}>
              {queryErrors}
            </div>
          )}
          <div className="mt-0.5 truncate text-[11px] text-text-muted">{translate("Quota query errors")}</div>
        </div>
      </div>
    </div>
  );
}
