import { useCallback, useEffect, useMemo, useState } from "react";
import { translate } from "@/i18n/runtime";
import { agentToolName } from "@/shared/constants/agentTools";
import type { UsageCostDetail } from "@/shared/utils/usageMoney";
import { UsageCostCells, UsageCostHeaders } from "./UsageCostCells";

// 明细行形状（/api/agent-usage/events 的元素，不含会话正文与 prompt）
interface AgentEventRow {
  id: number;
  tool: string;
  model: string;
  timestamp: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  thinkingTokens: number;
  pricing?: UsageCostDetail | null;
  sessionId: string;
  projectPath: string;
}

// 明细窗口选项（与顶部概览周期的语义一致，但明细独立记忆）
const PERIOD_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All" },
];

const PAGE_SIZE_OPTIONS = [20, 50, 100];

// 本地数字格式化：与概览卡保持一致的千分位与成本展示
const fmt = (n: number | null | undefined) => new Intl.NumberFormat().format(n || 0);

interface AgentUsageEventsTabProps {
  refreshKey?: number;
}

/**
 * 将事件时间格式化为 MM-DD HH:mm:ss
 *
 * @param value ISO 时间字符串
 * @returns 紧凑的本地时间文本
 */
function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 本地会话明细区块：逐条事件表（时间/工具/模型/token 拆分/成本/路径/项目），
 * 支持时间窗筛选与分页。数据为壳侧只读采集的事件明细。
 *
 * @param props.refreshKey 自动刷新信号
 * @returns 本地会话明细区块
 */
export default function AgentUsageEventsTab({ refreshKey = 0 }: AgentUsageEventsTabProps) {
  const [period, setPeriod] = useState("day");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [events, setEvents] = useState<AgentEventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [currencyRevision, setCurrencyRevision] = useState(0);

  useEffect(() => {
    const refreshCurrency = () => setCurrencyRevision((revision) => revision + 1);
    window.addEventListener("orlaya:usage-cost-currency-changed", refreshCurrency);
    return () => window.removeEventListener("orlaya:usage-cost-currency-changed", refreshCurrency);
  }, []);

  // 切换时间窗或每页条数时回到第一页，避免页码越界
  const handlePeriodChange = useCallback((value: string) => {
    setPeriod(value);
    setPage(1);
  }, []);

  const handlePageSizeChange = useCallback((value: number) => {
    setPageSize(value);
    setPage(1);
  }, []);

  // 周期 / 页码 / 每页条数 / 刷新信号变化时重新拉取
  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams({
      period,
      limit: String(pageSize),
      offset: String((page - 1) * pageSize),
      withCosts: "1",
    });
    fetch(`/api/agent-usage/events?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!alive || !data) return;
        setEvents(Array.isArray(data.events) ? data.events : []);
        setTotal(Number(data.total) || 0);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [period, page, pageSize, refreshKey, currencyRevision]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageNumbers = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, index) => index + 1) as Array<number | "ellipsis">;
    }
    const pages: Array<number | "ellipsis"> = [1];
    const start = Math.max(2, page - 1);
    const end = Math.min(totalPages - 1, page + 1);
    if (start > 2) pages.push("ellipsis");
    for (let item = start; item <= end; item += 1) pages.push(item);
    if (end < totalPages - 1) pages.push("ellipsis");
    pages.push(totalPages);
    return pages;
  }, [page, totalPages]);

  return (
    <div className="uc-card uc-table-card">
      <div className="uc-filters">
        <div className="uc-period">
          {PERIOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => handlePeriodChange(option.value)}
              className={period === option.value ? "is-active" : ""}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="uc-f-total">
          {translate("Total")}: <b>{total.toLocaleString()}</b> {total === 1 ? translate("record") : translate("records")}
        </div>
      </div>

      <div className="uc-table-scroll">
        <table className="uc-det">
          <thead>
            <tr>
              <th>Timestamp</th>
              <th>Tool</th>
              <th>Model</th>
              <th style={{ textAlign: "right" }}>Input</th>
              <th style={{ textAlign: "right" }}>Cached</th>
              <th style={{ textAlign: "right" }}>Output</th>
              <UsageCostHeaders referenceOnly />
              <th>Project</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} className="uc-empty">
                  <span className="material-symbols-outlined animate-spin" style={{ fontSize: 20, marginRight: 8, verticalAlign: "middle" }}>
                    progress_activity
                  </span>
                  Loading...
                </td>
              </tr>
            ) : events.length === 0 ? (
              <tr>
                <td colSpan={8} className="uc-empty">
                  {translate("No local session usage recorded yet.")}
                </td>
              </tr>
            ) : (
              events.map((ev) => (
                <tr key={ev.id}>
                  <td className="uc-mono" style={{ color: "var(--uc-muted)" }}>
                    {formatTimestamp(ev.timestamp)}
                  </td>
                  <td>{agentToolName(ev.tool)}</td>
                  <td className="uc-mono" style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }} title={ev.model}>
                    {ev.model || "—"}
                  </td>
                  <td className="r uc-num">{fmt(ev.inputTokens)}</td>
                  <td className="r uc-num" style={{ color: "var(--uc-muted)" }}>
                    {fmt(ev.cacheReadTokens + ev.cacheCreationTokens)}
                  </td>
                  <td className="r uc-num">{fmt(ev.outputTokens)}</td>
                  <UsageCostCells pricing={ev.pricing} referenceOnly />
                  <td style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", color: "var(--uc-muted)" }} title={ev.projectPath}>
                    {ev.projectPath || "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {!loading && total > 0 && (
        <div className="uc-pager">
          <div className="left">
            <label className="uc-pg-size">
              {translate("Rows")}
              <select value={pageSize} onChange={(e) => handlePageSizeChange(Number(e.target.value))}>
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
            </label>
            <span className="info">{total.toLocaleString()} {total === 1 ? translate("record") : translate("records")} · {totalPages.toLocaleString()} {totalPages === 1 ? translate("page") : translate("pages")}</span>
          </div>
          <div className="pages">
            <button type="button" className="uc-pg" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} aria-label={translate("Previous page")}>
              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>chevron_left</span>
            </button>
            {pageNumbers.map((item, index) => (
              item === "ellipsis" ? (
                <span key={"ellipsis-" + index} className="uc-pg" style={{ cursor: "default" }}>…</span>
              ) : (
                <button
                  key={item}
                  type="button"
                  className={`uc-pg${item === page ? " is-active" : ""}`}
                  onClick={() => setPage(item)}
                >
                  {item}
                </button>
              )
            ))}
            <button type="button" className="uc-pg" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} aria-label={translate("Next page")}>
              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>chevron_right</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
