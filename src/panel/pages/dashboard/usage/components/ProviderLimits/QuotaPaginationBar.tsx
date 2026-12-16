import { translate } from "@/i18n/runtime";
import { QUOTA_VIEW_PAGE_SIZE_OPTIONS } from "./quotaSources";
import type { PageSlice } from "./quotaSources";

type QuotaPaginationBarProps = {
  slice: PageSlice<unknown>;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
};

/**
 * Single-row pagination bar shared by the source views and the account drill-down
 *
 * @param {QuotaPaginationBarProps} props component props
 * @return {JSX.Element} pagination bar
 */
export default function QuotaPaginationBar({
  slice,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: QuotaPaginationBarProps) {
  const pageNumbers = Array.from({ length: slice.totalPages }, (_, index) => index + 1);

  return (
    <div className="flex flex-col gap-2 rounded-[14px] border border-border-subtle bg-surface px-4 py-2.5 shadow-[var(--shadow-soft)] sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-3 text-xs text-text-muted">
        <span className="tabular-nums">
          {translate(`Showing ${slice.start}-${slice.end} of ${slice.total}`)}
        </span>
        <select
          value={pageSize}
          onChange={(event) => onPageSizeChange(Number(event.target.value))}
          className="h-7 rounded-lg border border-border-subtle bg-surface-2 px-2 text-xs text-text-main outline-none"
          aria-label={translate("Per page")}
        >
          {QUOTA_VIEW_PAGE_SIZE_OPTIONS.map((size) => (
            <option key={size} value={size}>
              {translate(`${size} / page`)}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onPageChange(slice.page - 1)}
          disabled={slice.page <= 1}
          className="h-7 rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs text-text-main transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {translate("Prev")}
        </button>
        {pageNumbers.length <= 7 ? (
          pageNumbers.map((pageNumber) => (
            <button
              key={pageNumber}
              type="button"
              onClick={() => onPageChange(pageNumber)}
              aria-current={pageNumber === slice.page ? "page" : undefined}
              className={`h-7 min-w-7 rounded-lg px-2 text-xs font-medium tabular-nums transition-colors ${
                pageNumber === slice.page
                  ? "bg-primary text-white"
                  : "border border-border-subtle bg-surface text-text-muted hover:text-text-main"
              }`}
            >
              {pageNumber}
            </button>
          ))
        ) : (
          <span className="px-2 text-xs tabular-nums text-text-muted">
            {translate(`Page ${slice.page} / ${slice.totalPages}`)}
          </span>
        )}
        <button
          type="button"
          onClick={() => onPageChange(slice.page + 1)}
          disabled={slice.page >= slice.totalPages}
          className="h-7 rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs text-text-main transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {translate("Next")}
        </button>
      </div>
    </div>
  );
}
