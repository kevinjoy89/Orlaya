import { useState, useEffect, useCallback, Fragment } from "react";
import type { ReactNode } from "react";
import { translate } from "@/i18n/runtime";
import { formatUsageCostRatio, formatUsageMoney, getCompleteUsageDiscount, usageEstimate, type UsageCostGroup, type UsageCostTotals, type UsageRecordedMoney } from "@/shared/utils/usageMoney";

const fmt = (n: number): string => new Intl.NumberFormat().format(n || 0);

function fmtTime(iso: string | number | null | undefined): string {
  if (!iso) return "Never";
  const diffMins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffMins < 1440) return `${Math.floor(diffMins / 60)}h ago`;
  return new Date(iso).toLocaleDateString();
}

interface SortIconProps {
  field: string;
  currentSort: string;
  currentOrder: string;
}

function SortIcon({ field, currentSort, currentOrder }: SortIconProps) {
  if (currentSort !== field) return <span className="ml-1 opacity-25">↕</span>;
  return <span className="ml-1">{currentOrder === "asc" ? "↑" : "↓"}</span>;
}

function TokenCells({ item, isSummary = false }: { item: any; isSummary?: boolean }) {
  return (
    <>
      <td className="r">{isSummary && item.promptTokens === undefined ? "—" : fmt(item.promptTokens)}</td>
      <td className="r">{item.cachedTokens ? fmt(item.cachedTokens) : "—"}</td>
      <td className="r">{isSummary && item.completionTokens === undefined ? "—" : fmt(item.completionTokens)}</td>
      <td className="r uc-total-cell">{fmt(item.totalTokens)}</td>
    </>
  );
}

const TOKEN_COLUMNS = [
  { field: "promptTokens", label: "Input Tokens" },
  { field: "cachedTokens", label: "Cached" },
  { field: "completionTokens", label: "Output Tokens" },
  { field: "totalTokens", label: "Total Tokens" },
];

function MoneyAmounts({ amounts }: { amounts: UsageRecordedMoney[] }) {
  if (!amounts.length) return <span>—</span>;
  return amounts.map((amount, index) => (
    <span key={amount.currency ?? "unknown"} className="inline-block whitespace-nowrap">
      {index > 0 && <span className="mx-1 text-text-muted">·</span>}
      {formatUsageMoney(amount, 4)}
    </span>
  ));
}

function CostCells({ totals }: { totals: UsageCostTotals | null }) {
  const discount = getCompleteUsageDiscount(totals);
  const estimateLabel = totals?.legacy.length ? "Est. Cost" : "Reference Cost";
  return (
    <>
      <td className="r uc-num uc-cost-comparison">
        <div className="uc-cost-amount">
          <span>{translate("Channel Cost")}</span>
          <strong><MoneyAmounts amounts={totals?.channel ?? []} /></strong>
        </div>
        <div className="uc-cost-amount">
          <span>{translate(estimateLabel)}</span>
          <MoneyAmounts amounts={usageEstimate(totals)} />
        </div>
      </td>
      <td className="r uc-num uc-cost-ratio">
        {discount == null ? "—" : (
          <span className={`uc-cost-ratio-value${discount > 0 ? " is-lower" : ""}`}>
            {formatUsageCostRatio(discount)}
          </span>
        )}
      </td>
    </>
  );
}

/** 表格列定义 */
interface UsageTableColumn {
  field: string;
  label: string;
  align?: string;
}

/** 分组后的表格数据 */
interface UsageTableGroup {
  groupKey: string;
  summary: any;
  items: any[];
  [key: string]: any;
}

/** 可排序用量表格入参 */
interface UsageTableProps {
  /** 表格标题 */
  title?: string;
  toolbar?: ReactNode;
  /** 列定义 [ {field, label} ] */
  columns: UsageTableColumn[];
  /** groupDataByKey 生成的分组数据 */
  groupedData: any[];
  /** 用于排序 URL 参数的表格类型标识 */
  tableType: string;
  /** 当前排序字段 */
  sortBy: string;
  /** 当前排序方向 */
  sortOrder: string;
  /** 排序切换回调 */
  onToggleSort: (tableType: string, field: string) => void;
  /** 展开状态使用的 localStorage 键 */
  storageKey: string;
  viewMode: "tokens" | "costs";
  costGroups?: UsageCostGroup[];
  /** 渲染明细行自定义单元格（位于数值单元格之前） */
  renderDetailCells: (item: any) => ReactNode;
  /** 渲染汇总行分组标签之后的占位单元格 */
  renderSummaryCells: (group: UsageTableGroup) => ReactNode;
  /** 空状态提示 */
  emptyMessage: string;
}

/**
 * Reusable sortable usage table with expandable group rows.
 *
 * @param {object} props
 * @param {string} [props.title] - Table title
 * @param {ReactNode} [props.toolbar] - Toolbar content rendered in the card header strip
 * @param {Array} props.columns - Column definitions [{field, label}]
 * @param {Array} props.groupedData - Grouped data from groupDataByKey
 * @param {string} props.tableType - Table type key for sort URL params
 * @param {string} props.sortBy - Current sort field
 * @param {string} props.sortOrder - Current sort order
 * @param {function} props.onToggleSort - Sort toggle handler
 * @param {string} props.storageKey - localStorage key for expanded state
 * @param {function} props.renderDetailCells - Render detail row custom cells (before value cells)
 * @param {function} props.renderSummaryCells - Render summary row cells after group label (placeholder cols)
 * @param {string} props.emptyMessage - Empty state message
 */
export default function UsageTable({
  title,
  toolbar,
  columns,
  groupedData,
  tableType,
  sortBy,
  sortOrder,
  onToggleSort,
  storageKey,
  viewMode,
  costGroups,
  renderDetailCells,
  renderSummaryCells,
  emptyMessage,
}: UsageTableProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // Load expanded state from localStorage
  // 展开状态属于组件外部（localStorage）的持久化数据，挂载后需同步恢复一次，此处的同步 setState 为既有行为
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) setExpanded(new Set(JSON.parse(saved)));
    } catch (e) {
      console.error(`Failed to load ${storageKey}:`, e);
    }
  }, [storageKey]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Save expanded state to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...expanded]));
    } catch (e) {
      console.error(`Failed to save ${storageKey}:`, e);
    }
  }, [expanded, storageKey]);

  const toggleGroup = useCallback((groupKey: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);

  const showCosts = viewMode === "costs";
  const totalColSpan = columns.length + (showCosts ? 2 : TOKEN_COLUMNS.length);

  return (
    <div className="uc-card uc-table-card">
      {(toolbar || title) && (
        <div className="uc-table-toolbar">
          {toolbar ?? <h3 className="font-semibold">{title}</h3>}
        </div>
      )}
      <div className="uc-table-scroll">
        <table className={`uc-usage${showCosts ? " uc-usage-comparison" : ""}`}>
          <thead>
            <tr>
              {columns.map((col) => (
                <th
                  key={col.field}
                  className={`sortable ${col.align === "right" ? "r" : ""}`}
                  onClick={() => onToggleSort(tableType, col.field)}
                >
                  {col.label} <SortIcon field={col.field} currentSort={sortBy} currentOrder={sortOrder} />
                </th>
              ))}
              {showCosts ? (
                <>
                  <th scope="col" className="r">{translate("Cost")}</th>
                  <th scope="col" className="r" title={translate("Channel Cost Ratio")}>{translate("Ratio")}</th>
                </>
              ) : TOKEN_COLUMNS.map((col) => (
                <th
                  key={col.field}
                  className="sortable r"
                  onClick={() => onToggleSort(tableType, col.field)}
                >
                  {col.label} <SortIcon field={col.field} currentSort={sortBy} currentOrder={sortOrder} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groupedData.map((group) => (
              <Fragment key={group.groupKey}>
                {/* Group summary row */}
                <tr className="uc-grp" onClick={() => toggleGroup(group.groupKey)}>
                  <td>
                    <div className="flex items-center gap-2">
                      <span className={`uc-chev material-symbols-outlined${expanded.has(group.groupKey) ? " is-open" : ""}`}>
                        chevron_right
                      </span>
                      <span className={`font-medium ${group.summary.pending > 0 ? "text-primary" : ""}`}>
                        {group.groupKey}
                        {group.summary.pending > 0 && <span className="uc-pending-note">PENDING</span>}
                      </span>
                    </div>
                  </td>
                  {renderSummaryCells(group)}
                  {showCosts
                    ? <CostCells totals={group.summary.costTotals ?? costGroups?.find((entry) => entry.key === group.groupKey)?.totals ?? null} />
                    : <TokenCells item={group.summary} isSummary />}
                </tr>
                {/* Detail rows */}
                {expanded.has(group.groupKey) && group.items.map((item) => (
                  <tr key={`detail-${item.key}`} className="uc-det">
                    {renderDetailCells(item)}
                    {showCosts
                      ? <CostCells totals={item.costTotals ?? null} />
                      : <TokenCells item={item} />}
                  </tr>
                ))}
              </Fragment>
            ))}
            {groupedData.length === 0 && (
              <tr>
                <td colSpan={totalColSpan} className="uc-empty">
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Re-export utilities for use in UsageStats orchestrator
export { fmt, fmtTime };
