import { useState, useEffect, useCallback, useRef } from "react";
import type { ReactNode } from "react";
import { cn } from "@/shared/utils/cn";
import { translate } from "@/i18n/runtime";
import { AI_PROVIDERS, getProviderByAlias, DELETED_PROVIDER_ID, DELETED_PROVIDER_LABEL } from "@/shared/constants/providers";
import { formatUsageCostRatio, formatUsageMoney, type UsageCostDetail } from "@/shared/utils/usageMoney";
import { UsageCostCells, UsageCostHeaders } from "./UsageCostCells";

let providerNameCache = null;
let providerNodesCache = null;

async function fetchProviderNames(): Promise<{ providerNameCache: any; providerNodesCache: any }> {
  if (providerNameCache && providerNodesCache) {
    return { providerNameCache, providerNodesCache };
  }

  const nodesRes = await fetch("/api/provider-nodes");
  const nodesData = await nodesRes.json();
  const nodes = nodesData.nodes || [];
  providerNodesCache = {};

  for (const node of nodes) {
    providerNodesCache[node.id] = node.name;
  }

  providerNameCache = {
    ...AI_PROVIDERS,
    ...providerNodesCache
  };

  return { providerNameCache, providerNodesCache };
}

function getProviderName(providerId: any, cache: any): any {
  if (!providerId) return providerId;
  if (!cache) return providerId;

  const cached = cache[providerId];

  if (typeof cached === 'string') {
    return cached;
  }

  if (cached?.name) {
    return cached.name;
  }

  const providerConfig = getProviderByAlias(providerId) || AI_PROVIDERS[providerId];
  return providerConfig?.name || providerId;
}

/** Table timestamp: MM-DD HH:mm:ss */
const fmtTableTime = (value: any): string => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** Detail timestamp: YYYY-MM-DD HH:mm:ss */
const fmtFullTime = (value: any): string => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** Collapsible section props */
interface CollapsibleSectionProps {
  /** 区块标题 */
  title: string;
  /** 区块内容 */
  children: ReactNode;
  /** 是否默认展开 */
  defaultOpen?: boolean;
  /** 序号徽章 */
  badge?: string;
  /** Material Symbols icon name for the section */
  icon?: string;
}

function CollapsibleSection({ title, children, defaultOpen = false, badge, icon }: CollapsibleSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <div className={cn("uc-sec-block", isOpen && "open")}>
      <button type="button" onClick={() => setIsOpen(!isOpen)}>
        {badge ? <span className="uc-num-badge">{badge}</span> : null}
        {icon ? <span className="material-symbols-outlined uc-sec-ico">{icon}</span> : null}
        <span className="flex-1">{title}</span>
        <span className={cn("material-symbols-outlined uc-chev", isOpen && "is-open")} style={{ fontSize: 18 }}>
          chevron_right
        </span>
      </button>
      {isOpen && <div className="uc-body">{children}</div>}
    </div>
  );
}

/**
 * Render per-request reference cost, channel cost, discount, and savings in the detail drawer
 *
 * @param {Object} props Component props
 * @param {UsageCostDetail} props.pricing Cost detail for a single request
 * @returns {JSX.Element} Cost summary strip
 */
function RequestCostStrip({ pricing }: { pricing: UsageCostDetail }) {
  const { reference, channel, discount, savings, legacy, exchangeRate } = pricing;
  const referenceValue = reference
    ? formatUsageMoney(reference)
    : legacy
      ? formatUsageMoney(legacy)
      : translate("No reference price");
  const savingsLabel = savings && savings.amount < 0 ? translate("Extra cost") : translate("Savings");
  const savingsValue = savings
    ? formatUsageMoney({ amount: Math.abs(savings.amount), currency: savings.currency })
    : "—";
  const rateHint = exchangeRate ? `${translate("Exchange rate date")} ${exchangeRate.date}` : undefined;

  return (
    <div className="uc-token-strip" title={rateHint}>
      <div className="uc-tk">
        <label>{translate("Reference Cost")}</label>
        <div className="v">{referenceValue}</div>
      </div>
      <div className="uc-tk">
        <label>{translate("Channel Cost")}</label>
        <div className="v">{channel ? formatUsageMoney(channel) : "—"}</div>
      </div>
      <div className="uc-tk">
        <label>{translate("Channel Cost Ratio")}</label>
        <div className="v">{formatUsageCostRatio(discount)}</div>
      </div>
      <div className="uc-tk">
        <label>{savingsLabel}</label>
        <div className="v">{savingsValue}</div>
      </div>
    </div>
  );
}

/**
 * 生成简洁的分页页码序列，超长时使用省略号收敛
 *
 * @param current 当前页码
 * @param total 总页数
 * @return 页码与省略号序列
 */
function getPageNumbers(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("ellipsis");
  for (let page = start; page <= end; page += 1) pages.push(page);
  if (end < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

function getCachedTokens(tokens: any): number {
  return tokens?.cached_tokens || tokens?.cache_read_input_tokens || 0;
}

function getCacheCreationTokens(tokens: any): number {
  return tokens?.cache_creation_input_tokens || 0;
}

function getInputTokens(tokens: any): number {
  const prompt = tokens?.prompt_tokens || tokens?.input_tokens || 0;
  // Canonical storage keeps prompt cache-inclusive. Legacy Claude rows may have
  // stored prompt cache-exclusive; fall back to cache when it's larger so old
  // rows don't under-report input.
  const cache = getCachedTokens(tokens);
  return prompt < cache ? cache : prompt;
}

/**
 * 获取输出 Token 数，兼容 completion_tokens 与 output_tokens 命名
 *
 * @param {Object} tokens Token 统计对象
 * @return {number} 输出 Token 数
 */
function getOutputTokens(tokens: any): number {
  return tokens?.completion_tokens ?? tokens?.output_tokens ?? 0;
}

/**
 * 将 Date 对象格式化为 datetime-local 输入框兼容的本地时间字符串（YYYY-MM-DDTHH:mm）
 *
 * @param {Date} date 日期对象
 * @return {string} 本地日期时间字符串
 * @author wei
 * @since 2026-09-19
 */
function formatLocalDateTime(date: Date): string {
  const pad = (num: number): string => String(num).padStart(2, "0");
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `${y}-${m}-${d}T${h}:${min}`;
}

/**
 * 获取近 24 小时的默认开始与结束时间范围字符串
 *
 * @return {{startDate: string, endDate: string}} 时间范围对象
 * @author wei
 * @since 2026-09-19
 */
function getDefaultDateRange(): { startDate: string; endDate: string } {
  const now = new Date();
  const past24Hours = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return {
    startDate: formatLocalDateTime(past24Hours),
    endDate: formatLocalDateTime(now),
  };
}

/**
 * 请求详情 Tab 组件
 * 支持分页查看请求日志明细，并在第 1 页且抽屉未展开时支持静默自动刷新
 *
 * @author wei
 * @since 2026-09-16
 * @param {Object} props 组件入参
 * @param {number} [props.refreshKey=0] 外部刷新触发信号
 * @return {JSX.Element} 请求详情视图
 */
/** 请求详情筛选条件 */
interface RequestDetailsFilters {
  /** 提供商 ID */
  provider: string;
  /** 请求状态 */
  status: string;
  /** 开始时间 */
  startDate: string;
  /** 结束时间 */
  endDate: string;
}

/** 请求详情页签入参 */
interface RequestDetailsTabProps {
  /** 外部刷新触发信号 */
  refreshKey?: number;
}

export default function RequestDetailsTab({ refreshKey = 0 }: RequestDetailsTabProps = {}) {
  const [details, setDetails] = useState<any[]>([]);
  const [pagination, setPagination] = useState<any>({
    page: 1,
    pageSize: 20,
    totalItems: 0,
    totalPages: 0
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [selectedDetail, setSelectedDetail] = useState<any>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const [providers, setProviders] = useState<any[]>([]);
  const [providerNameCache, setProviderNameCache] = useState<any>(null);
  const [isLive24h, setIsLive24h] = useState<boolean>(true);
  const [filters, setFilters] = useState<RequestDetailsFilters>(() => {
    const range = getDefaultDateRange();
    return {
      provider: "",
      status: "",
      startDate: range.startDate,
      endDate: range.endDate,
    };
  });

  const filtersRef = useRef(filters);
  const isLive24hRef = useRef(isLive24h);
  const paginationRef = useRef(pagination);
  const lastRefreshKeyRef = useRef(0);
  // 记录最新的请求序列号，防止并发或时序颠倒导致旧数据覆盖新数据
  const fetchRequestIdRef = useRef(0);

  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);

  useEffect(() => {
    isLive24hRef.current = isLive24h;
  }, [isLive24h]);

  useEffect(() => {
    paginationRef.current = pagination;
  }, [pagination]);

  const fetchProviders = useCallback(() => {
    fetch("/api/usage/providers")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.providers)) {
          setProviders(data.providers);
        }
        return fetchProviderNames();
      })
      .then((cache) => {
        if (cache?.providerNameCache) {
          setProviderNameCache(cache.providerNameCache);
        }
      })
      .catch((error) => {
        console.error("Failed to fetch providers:", error);
      });
  }, []);

  /**
   * 拉取请求明细列表
   * 具备严格的 HTTP 状态校验、竞态版本防护与静默刷新容错能力
   *
   * @param {boolean} [isSilent=false] 是否静默拉取（静默拉取时不展示 loading 遮罩）
   * @param {Object} [overrideFilters=null] 覆盖使用的筛选条件（用于实时滚动窗口即时更新）
   * @param {Object} [overridePagination=null] 覆盖使用的分页参数
   * @param {number} [retryCount=0] 当前失败重试次数
   * @return {Promise<void>} 异步拉取结果
   */
  const fetchDetails = useCallback(
    (
      isSilent: boolean = false,
      overrideFilters: Partial<RequestDetailsFilters> | null = null,
      overridePagination: any = null,
      retryCount: number = 0,
    ) => {
      const activeFilters = overrideFilters ? { ...filtersRef.current, ...overrideFilters } : filtersRef.current;
      const activePagination = overridePagination ? { ...paginationRef.current, ...overridePagination } : paginationRef.current;
      // 递增生成当前请求的唯一序列号
      const currentRequestId = ++fetchRequestIdRef.current;

      const params = new URLSearchParams({
        page: activePagination.page.toString(),
        pageSize: activePagination.pageSize.toString(),
        withCosts: "1",
      });
      if (activeFilters.provider) params.append("provider", activeFilters.provider);
      if (activeFilters.status) params.append("status", activeFilters.status);

      if (isLive24hRef.current) {
        // 动态实时近 24 小时模式：使用动态计算的最新 24 小时前作为下限，不限制固定历史结束上限
        const liveStart = formatLocalDateTime(new Date(Date.now() - 24 * 60 * 60 * 1000));
        params.append("startDate", liveStart);
      } else {
        if (activeFilters.startDate) params.append("startDate", activeFilters.startDate);
        if (activeFilters.endDate) params.append("endDate", activeFilters.endDate);
      }

      return fetch(`/api/usage/request-details?${params}`)
        .then((res) => {
          if (!res.ok) {
            throw new Error(`HTTP error! status: ${res.status}`);
          }
          return res.json();
        })
        .then((data) => {
          // 若已有更新的请求发出，丢弃本次响应以避免竞态覆盖
          if (currentRequestId !== fetchRequestIdRef.current) {
            return;
          }
          // 仅在返回有效数组时才更新明细，绝不因字段缺失或异常清空现有展示数据
          if (Array.isArray(data?.details)) {
            setDetails(data.details);
            setSelectedDetail((prev: any) =>
              prev ? data.details.find((item: any) => item.id === prev.id) ?? prev : prev,
            );
          }
          if (data?.pagination && typeof data.pagination === "object") {
            setPagination((prev) => ({ ...prev, ...data.pagination }));
          }
        })
        .catch((error) => {
          // 若不是最新发起的请求，直接忽略
          if (currentRequestId !== fetchRequestIdRef.current) {
            return;
          }
          console.error("Failed to fetch request details:", error);

          // 若处于静默刷新（如前台唤醒或定时轮询），遇到网络瞬断或网关恢复期，保留界面旧数据并在 1 秒后自动重试一次
          if (isSilent && retryCount < 1) {
            setTimeout(() => {
              if (currentRequestId === fetchRequestIdRef.current) {
                // 递归重试依赖 fetchDetails 自身的闭包引用
                // pi-lens-ignore: react-hooks/immutability
                fetchDetails(true, overrideFilters, overridePagination, retryCount + 1);
              }
            }, 1000);
          }
        })
        .finally(() => {
          // 仅最新请求负责关闭非静默模式下的全局 loading 状态
          if (currentRequestId === fetchRequestIdRef.current && !isSilent) {
            setLoading(false);
          }
        });
    },
    []
  );

  useEffect(() => {
    fetchProviders();
    fetchDetails(false);
  }, [fetchProviders, fetchDetails]);

  useEffect(() => {
    const refreshCurrency = () => void fetchDetails(true);
    window.addEventListener("orlaya:usage-cost-currency-changed", refreshCurrency);
    return () => window.removeEventListener("orlaya:usage-cost-currency-changed", refreshCurrency);
  }, [fetchDetails]);

  // 监听外部刷新触发信号及前台唤醒
  useEffect(() => {
    // 仅在外部 refreshKey 真正变大时响应一次刷新，避免任何不必要的重入死循环
    if (refreshKey <= 0 || refreshKey === lastRefreshKeyRef.current) {
      return;
    }
    lastRefreshKeyRef.current = refreshKey;

    // 仅在未打开详情抽屉且处于第 1 页时静默刷新最新请求列表，避免干扰用户排查
    if (!isDrawerOpen && paginationRef.current.page === 1) {
      if (isLive24hRef.current) {
        // 动态推进输入框展示时间为最新近 24 小时，并静默拉取最新数据
        const latestRange = getDefaultDateRange();
        setFilters((prev) => ({
          ...prev,
          startDate: latestRange.startDate,
          endDate: latestRange.endDate,
        }));
        fetchDetails(true, {
          startDate: latestRange.startDate,
          endDate: latestRange.endDate,
        });
      } else {
        fetchDetails(true);
      }
    }
  }, [refreshKey, isDrawerOpen, fetchDetails]);

  const handleViewDetail = (detail: any): void => {
    setSelectedDetail(detail);
    setIsDrawerOpen(true);
  };

  const handlePageChange = (newPage: number): void => {
    setLoading(true);
    setPagination((prev) => ({ ...prev, page: newPage }));
    fetchDetails(false, null, { page: newPage });
  };

  const handlePageSizeChange = (newPageSize: number): void => {
    setLoading(true);
    setPagination((prev) => ({ ...prev, pageSize: newPageSize, page: 1 }));
    fetchDetails(false, null, { page: 1, pageSize: newPageSize });
  };

  const handleProviderChange = (e: any): void => {
    const provider = e.target.value;
    const nextFilters = { ...filters, provider };
    setFilters(nextFilters);
    setLoading(true);
    setPagination((prev) => ({ ...prev, page: 1 }));
    fetchDetails(false, nextFilters, { page: 1 });
  };

  const handleStatusChange = (e: any): void => {
    const status = e.target.value;
    const nextFilters = { ...filters, status };
    setFilters(nextFilters);
    setLoading(true);
    setPagination((prev) => ({ ...prev, page: 1 }));
    fetchDetails(false, nextFilters, { page: 1 });
  };

  const handleStartDateChange = (e: any): void => {
    const startDate = e.target.value;
    setIsLive24h(false);
    isLive24hRef.current = false;
    const nextFilters = { ...filters, startDate };
    setFilters(nextFilters);
    setLoading(true);
    setPagination((prev) => ({ ...prev, page: 1 }));
    fetchDetails(false, nextFilters, { page: 1 });
  };

  const handleEndDateChange = (e: any): void => {
    const endDate = e.target.value;
    setIsLive24h(false);
    isLive24hRef.current = false;
    const nextFilters = { ...filters, endDate };
    setFilters(nextFilters);
    setLoading(true);
    setPagination((prev) => ({ ...prev, page: 1 }));
    fetchDetails(false, nextFilters, { page: 1 });
  };

  /**
   * 重置筛选条件为近 24 小时默认值，并恢复实时滚动窗口
   */
  const handleResetFilters = (): void => {
    const range = getDefaultDateRange();
    setIsLive24h(true);
    isLive24hRef.current = true;
    const resetFilters = {
      provider: "",
      status: "",
      startDate: range.startDate,
      endDate: range.endDate,
    };
    setFilters(resetFilters);
    setLoading(true);
    setPagination((prev) => ({ ...prev, page: 1 }));
    fetchDetails(false, resetFilters, { page: 1 });
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="uc-card uc-table-card">
        {/* 表格顶部工具栏：筛选过滤与记录汇总 */}
        <div className="uc-filters">
          <select
            id="provider-filter"
            aria-label="Provider"
            value={filters.provider}
            onChange={handleProviderChange}
            className="uc-f-select"
            style={{ colorScheme: "auto", minWidth: 140 }}
          >
            <option value="">{translate("All Providers")}</option>
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.id === DELETED_PROVIDER_ID ? DELETED_PROVIDER_LABEL : provider.name}
              </option>
            ))}
          </select>

          <select
            id="status-filter"
            aria-label="Status"
            value={filters.status}
            onChange={handleStatusChange}
            className="uc-f-select"
            style={{ colorScheme: "auto", minWidth: 120 }}
          >
            <option value="">{translate("All Statuses")}</option>
            <option value="success">{translate("Success")}</option>
            <option value="error">{translate("Error")}</option>
          </select>

          <input
            id="start-date-filter"
            aria-label="Start Date"
            type="datetime-local"
            value={filters.startDate}
            onChange={handleStartDateChange}
            className="uc-f-date"
            style={{ width: 178, colorScheme: "auto" }}
          />
          <span className="uc-dot-sep" />
          <input
            id="end-date-filter"
            aria-label="End Date"
            type="datetime-local"
            value={filters.endDate}
            onChange={handleEndDateChange}
            className="uc-f-date"
            style={{ width: 178, colorScheme: "auto" }}
          />

          <button type="button" onClick={handleResetFilters} className="uc-f-btn">
            <span className="material-symbols-outlined" style={{ fontSize: 15 }}>restart_alt</span>
            {translate("Reset")}
          </button>

          {pagination.totalItems > 0 ? (
            <div className="uc-f-total">
              {translate("Total")}: <b>{pagination.totalItems.toLocaleString()}</b> {pagination.totalItems === 1 ? translate("record") : translate("records")}
            </div>
          ) : null}
        </div>

        <div className="uc-table-scroll">
          <table className="uc-det">
            <thead>
              <tr>
                <th>{translate("Timestamp")}</th>
                <th>{translate("Model")}</th>
                <th>{translate("Provider")}</th>
                <th className="r">{translate("Input Tokens")}</th>
                <th className="r">{translate("Cached")}</th>
                <th className="r">{translate("Output Tokens")}</th>
                <UsageCostHeaders />
                <th>{translate("Latency")}</th>
                <th style={{ textAlign: "center" }}>{translate("Action")}</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={9}>
                    <div className="uc-empty" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                      <span className="material-symbols-outlined animate-spin" style={{ fontSize: 18 }}>progress_activity</span>
                      {translate("Loading...")}
                    </div>
                  </td>
                </tr>
              ) : details.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <div className="uc-empty">{translate("No request details found")}</div>
                  </td>
                </tr>
              ) : (
                details.map((detail, index) => (
                  <tr key={detail.id || index}>
                    <td style={{ color: "var(--uc-muted)" }}>
                      {fmtTableTime(detail.timestamp)}
                    </td>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, maxWidth: 280 }}>
                        {detail.status === "error" && (
                          <span className="uc-badge danger">{translate("ERROR")}</span>
                        )}
                        <span className="font-mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{detail.model}</span>
                      </div>
                    </td>
                    <td>
                      <span style={{ fontWeight: 550 }}>{getProviderName(detail.provider, providerNameCache)}</span>
                    </td>
                    <td className="r font-mono">{getInputTokens(detail.tokens).toLocaleString()}</td>
                    <td className="r font-mono">{getCachedTokens(detail.tokens) > 0 ? getCachedTokens(detail.tokens).toLocaleString() : "—"}</td>
                    <td className="r font-mono">{getOutputTokens(detail.tokens).toLocaleString()}</td>
                    <UsageCostCells pricing={detail.pricing} />
                    <td>
                      <div className="uc-latency">
                        <span>TTFT <b className="uc-mono">{detail.latency?.ttft || 0} ms</b></span>
                        <span>{translate("Total")} <b className="uc-mono">{detail.latency?.total || 0} ms</b></span>
                      </div>
                    </td>
                    <td style={{ textAlign: "center" }}>
                      <button type="button" className="uc-detail-btn" onClick={() => handleViewDetail(detail)}>
                        {translate("Detail")}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {!loading && details.length > 0 && (
          <div className="uc-pager">
            <div className="left">
              <label className="uc-pg-size">
                {translate("Rows")}
                <select value={pagination.pageSize} onChange={(event) => handlePageSizeChange(Number(event.target.value))}>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </label>
              <span className="info">{pagination.totalItems.toLocaleString()} {pagination.totalItems === 1 ? translate("record") : translate("records")} · {pagination.totalPages.toLocaleString()} {pagination.totalPages === 1 ? translate("page") : translate("pages")}</span>
            </div>
            <div className="pages">
              <button
                type="button"
                className="uc-pg"
                disabled={pagination.page <= 1}
                onClick={() => handlePageChange(pagination.page - 1)}
                aria-label={translate("Previous page")}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 16 }}>chevron_left</span>
              </button>
              {getPageNumbers(pagination.page, pagination.totalPages).map((page, index) => (
                page === "ellipsis" ? (
                  <span key={"ellipsis-" + index} className="uc-pg" style={{ cursor: "default" }}>…</span>
                ) : (
                  <button
                    key={page}
                    type="button"
                    className={cn("uc-pg", page === pagination.page && "is-active")}
                    onClick={() => handlePageChange(page)}
                  >
                    {page}
                  </button>
                )
              ))}
              <button
                type="button"
                className="uc-pg"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => handlePageChange(pagination.page + 1)}
                aria-label={translate("Next page")}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 16 }}>chevron_right</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {isDrawerOpen && (
        <div className="uc-drawer-root is-open">
          <div className="uc-overlay" onClick={() => setIsDrawerOpen(false)} />
          <aside className="uc-drawer" role="dialog" aria-modal="true" aria-label={translate("Request Details")}>
            <div className="uc-drawer-head">
              <h3>{translate("Request Details")}</h3>
              {selectedDetail ? (
                <span className={cn("uc-badge", selectedDetail.status === "success" ? "ok" : "danger")}>
                  {selectedDetail.status === "success" ? translate("Success") : translate("Failed")}
                </span>
              ) : null}
              <button type="button" className="uc-drawer-close" onClick={() => setIsDrawerOpen(false)} aria-label={translate("Close")}>
                <span className="material-symbols-outlined" style={{ fontSize: 19 }}>close</span>
              </button>
            </div>
            <div className="uc-drawer-body">
              {selectedDetail && (
          <div>
            <div className="uc-meta-grid">
              <div className="uc-meta-cell">
                <label>ID</label>
                <div className="val font-mono">{selectedDetail.id}</div>
              </div>
              <div className="uc-meta-cell">
                <label>{translate("Timestamp")}</label>
                <div className="val">{fmtFullTime(selectedDetail.timestamp)}</div>
              </div>
              <div className="uc-meta-cell">
                <label>{translate("Provider")}</label>
                <div className="val">{getProviderName(selectedDetail.provider, providerNameCache)}</div>
              </div>
              <div className="uc-meta-cell">
                <label>{translate("Model")}</label>
                <div className="val font-mono">{selectedDetail.model}</div>
              </div>
              <div className="uc-meta-cell">
                <label>{translate("Status")}</label>
                <div className="val">{selectedDetail.status === "success" ? translate("Success") : translate("Failed")}</div>
              </div>
              <div className="uc-meta-cell">
                <label>{translate("Latency")}</label>
                <div className="val font-mono">TTFT {selectedDetail.latency?.ttft || 0} ms / {translate("Total")} {selectedDetail.latency?.total || 0} ms</div>
              </div>
            </div>

            <div className="uc-token-strip">
              <div className="uc-tk">
                <label>{translate("Input Tokens")}</label>
                <div className="v c-teal">{getInputTokens(selectedDetail.tokens).toLocaleString()}</div>
              </div>
              <div className="uc-tk">
                <label>{translate("Cached Tokens")}</label>
                <div className="v c-blue">{getCachedTokens(selectedDetail.tokens).toLocaleString()}</div>
              </div>
              <div className="uc-tk">
                <label>{translate("Cache Creation")}</label>
                <div className="v c-green">{getCacheCreationTokens(selectedDetail.tokens).toLocaleString()}</div>
              </div>
              <div className="uc-tk">
                <label>{translate("Output Tokens")}</label>
                <div className="v">{getOutputTokens(selectedDetail.tokens).toLocaleString()}</div>
              </div>
            </div>

            {selectedDetail.pricing && <RequestCostStrip pricing={selectedDetail.pricing} />}

            {selectedDetail.status === "error" && (
              <div className="uc-callout red">
                <div className="uc-co-head">
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>error</span>
                  <span>{translate("Request Failed")} {selectedDetail.response?.status ? "(" + selectedDetail.response.status + ")" : ""}</span>
                </div>
                <pre className="uc-code is-error">{selectedDetail.response?.error || selectedDetail.error || translate("Unknown error occurred")}</pre>
              </div>
            )}

            {selectedDetail.pxpipe && (
              <div className="uc-callout teal">
                <div className="uc-co-head">
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>auto_awesome</span>
                  <span>PXPIPE</span>
                  <span className={cn("uc-badge", selectedDetail.pxpipe.applied ? "primary" : "neutral")}>
                    {selectedDetail.pxpipe.applied ? translate("Activated") : translate("Skipped")}
                  </span>
                </div>
                {selectedDetail.pxpipe.applied ? (
                  <div className="uc-co-grid">
                    <div>
                      <label>{translate("Original (est.)")}</label>
                      <div className="v font-mono">{(selectedDetail.pxpipe.tokensBeforeEst || 0).toLocaleString()}</div>
                    </div>
                    <div>
                      <label>{translate("Compressed (est.)")}</label>
                      <div className="v font-mono">{(selectedDetail.pxpipe.tokensAfterEst || 0).toLocaleString()}</div>
                    </div>
                    <div>
                      <label>{translate("Saved")}</label>
                      <div className="v font-mono">{selectedDetail.pxpipe.savedPct || 0}%</div>
                    </div>
                    <div>
                      <label>{translate("Images")}</label>
                      <div className="v font-mono">{selectedDetail.pxpipe.imageCount || 0} ({selectedDetail.pxpipe.durationMs || 0}ms)</div>
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 12 }}>
                    {translate("Reason")}: <span className="font-mono">{selectedDetail.pxpipe.reason}</span>
                    {selectedDetail.pxpipe.detail ? " — " + selectedDetail.pxpipe.detail : ""}
                  </div>
                )}
              </div>
            )}

            <CollapsibleSection title={translate("Client Request (Input)")} badge="1" icon="download">
              <pre className="uc-code">{JSON.stringify(selectedDetail.request, null, 2)}</pre>
            </CollapsibleSection>

            {selectedDetail.providerRequest && (
              <CollapsibleSection title={translate("Provider Request (Translated)")} badge="2" icon="public">
                <pre className="uc-code">{JSON.stringify(selectedDetail.providerRequest, null, 2)}</pre>
              </CollapsibleSection>
            )}

            {selectedDetail.providerResponse && (
              <CollapsibleSection
                title={translate("Provider Response (Raw)") + (selectedDetail.status === "error" ? " [" + translate("Error Details") + "]" : "")}
                defaultOpen={selectedDetail.status === "error"}
                badge="3"
                icon="data_object"
              >
                <pre className="uc-code">
                  {typeof selectedDetail.providerResponse === "object"
                    ? JSON.stringify(selectedDetail.providerResponse, null, 2)
                    : selectedDetail.providerResponse}
                </pre>
              </CollapsibleSection>
            )}

            <CollapsibleSection title={translate("Client Response (Final)")} badge="4" icon="upload">
              {selectedDetail.status === "error" ? (
                <div>
                  <div className="uc-sub-label">
                    <span className="material-symbols-outlined" style={{ fontSize: 15 }}>warning</span>
                    {translate("Error Response")}
                  </div>
                  <pre className="uc-code is-error">{JSON.stringify(selectedDetail.response, null, 2)}</pre>
                </div>
              ) : (
                <>
                  {selectedDetail.response?.thinking && (
                    <div>
                      <div className="uc-sub-label">
                        <span className="material-symbols-outlined" style={{ fontSize: 15 }}>psychology</span>
                        {translate("Thinking Process")}
                      </div>
                      <pre className="uc-code think">{selectedDetail.response.thinking}</pre>
                    </div>
                  )}
                  <div className="uc-sub-label">{translate("Content")}</div>
                  <pre className="uc-code">{selectedDetail.response?.content || (selectedDetail.response?.redacted ? translate("[Redacted]") : translate("[No content]"))}</pre>
                </>
              )}
            </CollapsibleSection>
          </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
