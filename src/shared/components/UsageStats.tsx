import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from "react";
import { useNavigate, useSearchParams as useRouterSearchParams } from "react-router";
import { FREE_PROVIDERS, AI_PROVIDERS } from "@/shared/constants/providers";
import { CardSkeleton, Skeleton } from "@/shared/components/Loading";

// Module-level SWR cache so revisiting Usage renders immediately without spinners
const TOPOLOGY_META_TTL_MS = 60 * 1000;
const usageStatsCache = new Map<string, any>();
const usageChartCache = new Map<string, any[]>();
let topologyMetaCache: {
  providers: any[];
  providerNodes: any[];
  localClients: Array<{ id: string; connected?: boolean; requests?: number }>;
  fetchedAt: number;
} | null = null;

// Unified skeleton shown only on cold start before any cached stats exist
function UsageStatsSkeleton() {
  return (
    <div className="uc-view">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <CardSkeleton />
        <CardSkeleton />
        <CardSkeleton />
        <CardSkeleton />
      </div>
      <div className="uc-topo-grid">
        <div className="uc-card uc-topo-card p-5">
          <Skeleton className="mb-4 h-5 w-44" />
          <Skeleton className="h-[220px] w-full" />
        </div>
        <div className="uc-card uc-recent-card p-5">
          <Skeleton className="mb-4 h-5 w-32" />
          <div className="flex flex-col gap-3">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-3/4" />
          </div>
        </div>
      </div>
      <div className="uc-card p-5">
        <Skeleton className="mb-4 h-5 w-40" />
        <Skeleton className="h-[230px] w-full" />
      </div>
    </div>
  );
}

// Keep providers without serviceKinds (default LLM) or with "llm" in serviceKinds
function isLLMProvider(id) {
  const p = AI_PROVIDERS[id];
  if (!p?.serviceKinds) return true;
  return p.serviceKinds.includes("llm");
}
import OverviewCards from "@/panel/pages/dashboard/usage/components/OverviewCards";
import UsageTable, { fmt, fmtTime } from "@/panel/pages/dashboard/usage/components/UsageTable";
import { useUsageCostSummary } from "@/panel/pages/dashboard/usage/components/useUsageCostSummary";
import { translate } from "@/i18n/runtime";
// Lazy-load: keeps @xyflow/react and recharts out of the initial bundle
const ProviderTopology = lazy(() => import("@/panel/pages/dashboard/usage/components/ProviderTopology"));
const UsageChart = lazy(() => import("@/panel/pages/dashboard/usage/components/UsageChart"));
const ProviderBarChart = lazy(() => import("@/panel/pages/dashboard/usage/components/ProviderBarChart"));
const TopModelsChart = lazy(() => import("@/panel/pages/dashboard/usage/components/TopModelsChart"));

function timeAgo(timestamp: string | number) {
  const diff = Math.floor((Date.now() - new Date(timestamp).getTime()) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

// Auto-update time display every second without re-rendering parent
function TimeAgo({ timestamp }: { timestamp: string | number }) {
  const [, setTick] = useState(0);
  
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  
  return <>{timeAgo(timestamp)}</>;
}

function RecentRequests({ requests = [] }: { requests?: any[] }) {
  return (
    <div className="uc-card uc-recent-card">
      <div className="uc-recent-head">
        <div className="uc-sec-title" style={{ marginBottom: 0 }}>
          <span className="material-symbols-outlined">schedule</span>
          {translate("Recent requests")}
        </div>
      </div>

      {!requests.length ? (
        <div className="uc-empty flex flex-1 items-center justify-center">
          {translate("No requests yet")}
        </div>
      ) : (
        <div className="uc-recent-list custom-scrollbar">
          {requests.slice(0, 8).map((r, i) => {
            const ok = !r.status || r.status === "ok" || r.status === "success";
            return (
              <div key={i} className="uc-rq">
                <span className={`uc-rq-st ${ok ? "ok" : "err"}`} />
                <span className="uc-rq-m" title={r.model}>{r.model}</span>
                <span className="uc-rq-io uc-num">
                  <span className="up">{fmt(r.promptTokens)}↑</span>{" "}
                  <span className="dn">{fmt(r.completionTokens)}↓</span>
                </span>
                <span className="uc-rq-when uc-num">
                  <TimeAgo timestamp={r.timestamp} />
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function sortData(dataMap: any, pendingMap: any = {}, sortBy: string, sortOrder: string) {
  return Object.entries((dataMap || {}) as Record<string, any>)
    .map(([key, data]) => {
      const totalTokens = (data.promptTokens || 0) + (data.completionTokens || 0);
      return { ...data, key, totalTokens, pending: pendingMap[key] || 0 };
    })
    .sort((a, b) => {
      let valA = a[sortBy];
      let valB = b[sortBy];
      if (typeof valA === "string") valA = valA.toLowerCase();
      if (typeof valB === "string") valB = valB.toLowerCase();
      if (valA < valB) return sortOrder === "asc" ? -1 : 1;
      if (valA > valB) return sortOrder === "asc" ? 1 : -1;
      return 0;
    });
}

function getGroupKey(item: any, keyField: string) {
  switch (keyField) {
    case "rawModel": return item.rawModel || "Unknown Model";
    case "accountName": return item.accountName || `Account ${item.connectionId?.slice(0, 8)}...` || "Unknown Account";
    case "keyName": return item.apiKeyMasked ? `${item.keyName} (${item.apiKeyMasked})` : item.keyName || "Unknown Key";
    case "endpoint": return item.endpoint || "Unknown Endpoint";
    default: return item[keyField] || "Unknown";
  }
}

function groupDataByKey(data: any, keyField: string) {
  if (!Array.isArray(data)) return [];
  const groups = {};
  data.forEach((item) => {
    const gk = getGroupKey(item, keyField);
    if (!groups[gk]) {
      groups[gk] = {
        groupKey: gk,
        summary: { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0, lastUsed: null, pending: 0 },
        items: [],
      };
    }
    const s = groups[gk].summary;
    s.requests += item.requests || 0;
    s.promptTokens += item.promptTokens || 0;
    s.completionTokens += item.completionTokens || 0;
    s.cachedTokens += item.cachedTokens || 0;
    s.totalTokens += item.totalTokens || 0;
    s.pending += item.pending || 0;
    if (item.lastUsed && (!s.lastUsed || new Date(item.lastUsed) > new Date(s.lastUsed))) {
      s.lastUsed = item.lastUsed;
    }
    groups[gk].items.push(item);
  });
  return Object.values(groups);
}

const MODEL_COLUMNS = [
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const ACCOUNT_COLUMNS = [
  { field: "accountName", label: "Account" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const API_KEY_COLUMNS = [
  { field: "keyName", label: "API Key Name" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const ENDPOINT_COLUMNS = [
  { field: "endpoint", label: "Endpoint" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const TABLE_OPTIONS = [
  { value: "model", label: "Usage by Model" },
  { value: "account", label: "Usage by Account" },
  { value: "apiKey", label: "Usage by API Key" },
  { value: "endpoint", label: "Usage by Endpoint" },
];

const PERIODS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All" },
];

// 组件入参：周期可由父容器受控（hidePeriodSelector 时由外部传入）
interface UsageStatsProps {
  period?: string;
  setPeriod?: (value: string) => void;
  hidePeriodSelector?: boolean;
  refreshKey?: number;
}

export default function UsageStats({
  period: periodProp,
  setPeriod: setPeriodProp,
  hidePeriodSelector = false,
  refreshKey = 0,
}: UsageStatsProps = {}) {
  const navigate = useNavigate();
  const [searchParams] = useRouterSearchParams();

  const sortBy = searchParams.get("sortBy") || "rawModel";
  const sortOrder = searchParams.get("sortOrder") || "asc";

  const [periodLocal, setPeriodLocal] = useState("day");
  const period = periodProp ?? periodLocal;
  const setPeriod = setPeriodProp ?? setPeriodLocal;
  const [viewMode, setViewMode] = useState<"tokens" | "costs">("costs");
  const usageCostSummary = useUsageCostSummary("gateway", period, refreshKey);

  const [stats, setStats] = useState<any>(() => usageStatsCache.get(period) ?? null);
  const [loading, setLoading] = useState<boolean>(() => !usageStatsCache.has(period));
  const [fetching, setFetching] = useState(false);
  const [tableView, setTableView] = useState("model");
  const [providers, setProviders] = useState<any[]>(() => topologyMetaCache?.providers ?? []);
  const [providerNodes, setProviderNodes] = useState<any[]>(() => topologyMetaCache?.providerNodes ?? []);
  const [localClients, setLocalClients] = useState<Array<{ id: string; connected?: boolean; requests?: number }>>(
    () => topologyMetaCache?.localClients ?? []
  );
  // Shared chart rows for both KPI sparkline and UsageChart (eliminates duplicate /api/usage/chart request)
  const [chartRows, setChartRows] = useState<any[] | null>(() => usageChartCache.get(period) ?? null);
  const sparkSeries = useMemo(
    () => (Array.isArray(chartRows) ? chartRows.map((d: any) => d.requests || 0) : []),
    [chartRows]
  );
  const hasLoadedStats = useRef<boolean>(usageStatsCache.has(period));
  const activeStatsReqRef = useRef<number>(0);

  // Chart series refreshes with the same period scope as the stats
  useEffect(() => {
    let cancelled = false;
    const cachedChart = usageChartCache.get(period);
    if (cachedChart) {
      setChartRows(cachedChart);
    }
    fetch(`/api/usage/chart?period=${period}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((rows) => {
        if (!cancelled && Array.isArray(rows)) {
          usageChartCache.set(period, rows);
          setChartRows(rows);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [period, refreshKey]);

  // Fetch topology metadata and usage labels without scanning local CLI tools
  useEffect(() => {
    if (topologyMetaCache && Date.now() - topologyMetaCache.fetchedAt < TOPOLOGY_META_TTL_MS) {
      return;
    }
    let cancelled = false;
    Promise.all([
      fetch("/api/providers").then((r) => r.ok ? r.json() : null),
      fetch("/api/provider-nodes").then((r) => r.ok ? r.json() : null),
      fetch("/api/agent-usage/summary?period=all").then((r) => r.ok ? r.json() : null),
    ])
      .then(([d, nodesData, agentSummary]) => {
        if (cancelled) return;
        const rawNodes = nodesData?.nodes || [];
        setProviderNodes(rawNodes);

        // 收集自定义节点名称映射
        const nodeNameMap = {};
        for (const node of rawNodes) {
          if (node.id && node.name) {
            nodeNameMap[node.id] = node.name;
          }
        }
        const seen = new Set();
        const unique = (d?.connections || []).filter((c) => {
          if (c.isActive === false) return false;
          if (!isLLMProvider(c.provider)) return false;
          if (AI_PROVIDERS[c.provider]?.hidden) return false;
          if (seen.has(c.provider)) return false;
          seen.add(c.provider);
          return true;
        }).map((c) => ({
          ...c,
          nodeName: nodeNameMap[c.provider] || null,
        }));
        const noAuthProviders = Object.values(FREE_PROVIDERS)
          .filter((p) => p.noAuth && !p.hidden && !seen.has(p.id) && isLLMProvider(p.id))
          .map((p) => ({ provider: p.id, name: p.name }));
        const nextProviders = [...unique, ...noAuthProviders];
        setProviders(nextProviders);

        // Build the local client list from recorded usage only
        const usageByTool: Record<string, number> = {};
        if (Array.isArray(agentSummary?.byTool)) {
          for (const row of agentSummary.byTool) {
            if (row?.key) usageByTool[String(row.key).toLowerCase()] = Number(row.requests || 0);
          }
        }
        const clientMap = new Map<string, { id: string; connected: boolean; requests: number }>();
        for (const [toolId, reqs] of Object.entries(usageByTool)) {
          if (reqs > 0) clientMap.set(toolId, { id: toolId, connected: false, requests: reqs });
        }
        const sortedClients = [...clientMap.values()].sort(
          (a, b) => b.requests - a.requests
        );
        setLocalClients(sortedClients);

        topologyMetaCache = {
          providers: nextProviders,
          providerNodes: rawNodes,
          localClients: sortedClients,
          fetchedAt: Date.now(),
        };
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  /**
   * 拉取使用统计聚合数据
   *
   * @param {boolean} isSilent 是否静默拉取（静默刷新时不展示全局骨架屏）
   * @return {Promise<void>} 异步拉取结果
   */
  const fetchStatsData = useCallback((isSilent = false) => {
    const reqId = ++activeStatsReqRef.current;
    const cached = usageStatsCache.get(period);

    if (cached && !isSilent) {
      hasLoadedStats.current = true;
      setStats(cached);
      setLoading(false);
      setFetching(true);
    } else if (!isSilent && !hasLoadedStats.current) {
      setLoading(true);
    } else {
      setFetching(true);
    }

    return fetch(`/api/usage/stats?period=${period}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (reqId !== activeStatsReqRef.current) return;
        if (data) {
          hasLoadedStats.current = true;
          usageStatsCache.set(period, data);
          setStats((prev) => ({ ...prev, ...data }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (reqId !== activeStatsReqRef.current) return;
        setLoading(false);
        setFetching(false);
      });
  }, [period]);

  // Fetch filtered stats when the selected period changes
  useEffect(() => {
    fetchStatsData(false);
  }, [fetchStatsData]);

  // 监听外部刷新信号（前台唤醒或定时轮询），静默拉取最新统计
  useEffect(() => {
    if (refreshKey > 0) {
      fetchStatsData(true);
    }
  }, [refreshKey, fetchStatsData]);

  // SSE connection - real-time updates for activeRequests + recentRequests only
  useEffect(() => {
    const es = new EventSource("/api/usage/stream");

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        // Always merge only real-time fields, never overwrite full stats from REST
        setStats((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activeRequests: data.activeRequests,
            recentRequests: data.recentRequests,
            errorProvider: data.errorProvider,
            pending: data.pending,
          };
        });
        if (hasLoadedStats.current) setLoading(false);
      } catch (err) {
        console.error("[SSE CLIENT] parse error:", err);
      }
    };

    es.onerror = () => setLoading(false);

    return () => es.close();
  }, []);

  const toggleSort = useCallback((tableType, field) => {
    const params = new URLSearchParams(searchParams.toString());
    if (params.get("sortBy") === field) {
      params.set("sortOrder", params.get("sortOrder") === "asc" ? "desc" : "asc");
    } else {
      params.set("sortBy", field);
      params.set("sortOrder", "asc");
    }
    navigate(`?${params.toString()}`, { replace: true, preventScrollReset: true });
  }, [searchParams, navigate]);

  // Compute active table data
  const activeTableConfig = useMemo(() => {
    if (!stats) return null;
    switch (tableView) {
      case "model": {
        const pendingMap = stats.pending?.byModel || {};
        return {
          columns: MODEL_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byModel, pendingMap, sortBy, sortOrder), "rawModel"),
          storageKey: "usage-stats:expanded-models",
          emptyMessage: "No usage recorded yet.",
          renderSummaryCells: (group) => {
            const providerSet = new Set(
              (group.items || []).map((item) => item.provider).filter(Boolean)
            );
            const providerText =
              providerSet.size === 1
                ? [...providerSet][0]
                : providerSet.size > 1
                  ? translate(`${providerSet.size} providers`)
                  : "—";
            return (
              <>
                <td className="text-text-muted">{providerText}</td>
                <td className="text-right">{fmt(group.summary.requests)}</td>
                <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
              </>
            );
          },
          renderDetailCells: (item) => (
            <>
              <td className={`font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.rawModel}</td>
              <td className=""><span className={`uc-badge ${item.pending > 0 ? "primary" : "neutral"}`}>{item.provider}</span></td>
              <td className="text-right">{fmt(item.requests)}</td>
              <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "account": {
        const pendingMap = {};
        if (stats?.pending?.byAccount) {
          Object.entries((stats.byAccount || {}) as Record<string, any>).forEach(([accountKey, data]) => {
            const connPending = stats.pending.byAccount[data.connectionId];
            if (connPending) {
              const modelKey = data.provider ? `${data.rawModel} (${data.provider})` : data.rawModel;
              pendingMap[accountKey] = connPending[modelKey] || 0;
            }
          });
        }
        return {
          columns: ACCOUNT_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byAccount, pendingMap, sortBy, sortOrder), "accountName"),
          storageKey: "usage-stats:expanded-accounts",
          emptyMessage: "No account-specific usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="text-text-muted">—</td>
              <td className="text-text-muted">—</td>
              <td className="text-right">{fmt(group.summary.requests)}</td>
              <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className={`font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.accountName || `Account ${item.connectionId?.slice(0, 8)}...`}</td>
              <td className={`font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.rawModel}</td>
              <td className=""><span className={`uc-badge ${item.pending > 0 ? "primary" : "neutral"}`}>{item.provider}</span></td>
              <td className="text-right">{fmt(item.requests)}</td>
              <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "apiKey": {
        return {
          columns: API_KEY_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byApiKey, {}, sortBy, sortOrder), "keyName"),
          storageKey: "usage-stats:expanded-apikeys",
          emptyMessage: "No API key usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="text-text-muted">—</td>
              <td className="text-text-muted">—</td>
              <td className="text-right">{fmt(group.summary.requests)}</td>
              <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className="font-medium font-mono text-xs">{item.apiKeyMasked || item.keyName}</td>
              <td className="">{item.rawModel}</td>
              <td className=""><span className="uc-badge neutral">{item.provider}</span></td>
              <td className="text-right">{fmt(item.requests)}</td>
              <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "endpoint":
      default: {
        return {
          columns: ENDPOINT_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byEndpoint, {}, sortBy, sortOrder), "endpoint"),
          storageKey: "usage-stats:expanded-endpoints",
          emptyMessage: "No endpoint usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="text-text-muted">—</td>
              <td className="text-text-muted">—</td>
              <td className="text-right">{fmt(group.summary.requests)}</td>
              <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className="font-medium font-mono text-sm">{item.endpoint}</td>
              <td className="">{item.rawModel}</td>
              <td className=""><span className="uc-badge neutral">{item.provider}</span></td>
              <td className="text-right">{fmt(item.requests)}</td>
              <td className="text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
    }
  }, [stats, tableView, sortBy, sortOrder]);

  const costGroups = tableView === "model" ? usageCostSummary?.byModel
    : tableView === "account" ? usageCostSummary?.byAccount
    : tableView === "apiKey" ? usageCostSummary?.byApiKey : usageCostSummary?.byEndpoint;
  const costGroupedData = useMemo(() => {
    const tokenGroups: any[] = activeTableConfig?.groupedData ?? [];
    const costSortFields = new Set(["rawModel", "accountName", "keyName", "endpoint", "provider", "requests", "lastUsed"]);
    const costSortBy = costSortFields.has(sortBy) ? sortBy : "requests";
    const costSortOrder = costSortBy === sortBy ? sortOrder : "desc";
    const covered = new Set<string>();
    const rows = (costGroups ?? []).map((group) => {
      const tokenItems = tokenGroups.filter((tokenGroup) => tableView === "model"
        ? group.models?.includes(tokenGroup.groupKey) || group.key === tokenGroup.groupKey
        : group.key === tokenGroup.groupKey).flatMap((tokenGroup) => {
          covered.add(tokenGroup.groupKey);
          return tokenGroup.items;
        });
      const fallbackMask = group.label.match(/\(([^()]+)\)$/)?.[1] ?? null;
      const resolvedApiKeyMask = tokenItems.find((token) => token.apiKeyMasked)?.apiKeyMasked ??
        (tableView === "apiKey" && fallbackMask && fallbackMask !== "No API Key" ? fallbackMask : null);
      const metadata = { rawModel: group.key, accountName: group.label, keyName: group.label,
        apiKeyMasked: resolvedApiKeyMask, endpoint: group.key };
      const items = (group.items ?? []).map((item) => {
        const live = tokenItems.find((token) => token.rawModel === item.model &&
          (token.provider === item.provider || token.provider === item.providerLabel));
        return { ...metadata, key: item.key, rawModel: item.model, provider: item.providerLabel || item.provider,
          apiKeyMasked: live?.apiKeyMasked ?? resolvedApiKeyMask,
          requests: item.totals.requests, lastUsed: item.lastUsed, pending: live?.pending || 0, costTotals: item.totals };
      });
      for (const token of tokenItems) {
        if (token.pending > 0 && !items.some((item) => item.rawModel === token.rawModel &&
          (item.provider === token.provider || group.items?.some((cost) => cost.key === item.key && cost.provider === token.provider)))) {
          items.push({ ...token, costTotals: null });
        }
      }
      const providerLabels = [...new Set(items.map((item) => item.provider).filter(Boolean))];
      const groupProvider = providerLabels.length === 1 ? providerLabels[0] : providerLabels.join(", ");
      return { ...metadata, key: group.key, groupKey: group.key, provider: groupProvider,
        requests: group.totals.requests, lastUsed: group.lastUsed,
        summary: { requests: group.totals.requests,
          pending: items.reduce((sum, item) => sum + item.pending, 0), lastUsed: group.lastUsed, costTotals: group.totals },
        items: sortData(Object.fromEntries(items.map((item) => [item.key, item])),
          Object.fromEntries(items.map((item) => [item.key, item.pending])), costSortBy, costSortOrder) };
    });
    for (const group of tokenGroups) {
      if (!covered.has(group.groupKey) && group.summary.pending > 0) rows.push({ ...group, key: group.groupKey });
    }
    return sortData(Object.fromEntries(rows.map((row) => [row.key, row])), {}, costSortBy, costSortOrder);
  }, [costGroups, activeTableConfig, tableView, sortBy, sortOrder]);

  if (loading && !stats) return <UsageStatsSkeleton />;
  if (!stats) return <div className="text-text-muted">Failed to load usage statistics.</div>;

  const recentErrorCount = typeof stats?.errorCount === "number"
    ? stats.errorCount
    : (stats?.recentRequests || []).filter((r: { status?: string }) => r.status === "error").length;

  return (
    <div className="uc-view">
      {/* Period selector (hidden when controlled by parent) */}
      {!hidePeriodSelector && (
        <div className="flex w-full items-center gap-2 sm:w-auto sm:self-end">
          <div className="uc-period">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                onClick={() => setPeriod(p.value)}
                disabled={fetching}
                className={period === p.value ? "is-active" : ""}
              >
                {p.label}
              </button>
            ))}
          </div>
          {fetching && (
            <span className="material-symbols-outlined animate-spin" style={{ fontSize: 16, color: "var(--uc-muted)" }}>progress_activity</span>
          )}
        </div>
      )}

      {/* Overview cards */}
      <OverviewCards stats={stats} sparkData={sparkSeries} costSummary={usageCostSummary} />

      {/* Provider topology + Recent Requests */}
      <div className="uc-topo-grid">
        <div className="uc-card uc-topo-card">
          <div className="uc-topo-head">
            <span className="uc-sec-title" style={{ marginBottom: 0 }}>
              <span className="material-symbols-outlined">account_tree</span>
              {translate("Realtime topology · request flow")}
            </span>
          </div>
          <Suspense fallback={null}>
            <ProviderTopology
              providers={providers}
              clients={localClients}
              activeRequests={stats.activeRequests || []}
              lastProvider={stats.recentRequests?.[0]?.provider || ""}
              errorProvider={stats.errorProvider || ""}
              byProvider={stats.byProvider || {}}
            />
          </Suspense>
          <div className="uc-topo-legend">
            <span><i className="uc-lg-dot" style={{ background: "var(--uc-success)" }} />{translate("Normal")}</span>
            <span><i className="uc-lg-dot" style={{ background: "var(--uc-brand-400)" }} />{translate("Active (electric edge)")}</span>
            <span><i className="uc-lg-dot" style={{ background: "var(--uc-danger)" }} />{translate("Error")}</span>
            <span className="uc-topo-summary">
              {translate("Active requests")} <b>{(stats.activeRequests || []).length}</b>
              <span className="uc-topo-summary-sep">·</span>
              {translate("Errors")} <b className="is-error">{recentErrorCount}</b>
            </span>
          </div>
        </div>
        <RecentRequests requests={stats.recentRequests || []} />
      </div>

      {/* Reuse pre-fetched rows for token and request trends */}
      <Suspense fallback={null}>
        <UsageChart period={period} refreshKey={refreshKey} externalData={chartRows} costSummary={usageCostSummary} />
      </Suspense>

      {/* Provider and model breakdown charts */}
      {(stats.byProvider || stats.byModel) && (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <Suspense fallback={null}>
            <ProviderBarChart
              byProvider={stats.byProvider}
              providerNodes={providerNodes}
            />
          </Suspense>
          <Suspense fallback={null}>
            <TopModelsChart byModel={stats.byModel} />
          </Suspense>
        </div>
      )}

      {/* Table with dropdown selector — toolbar lives inside the card header strip */}
      {activeTableConfig && (
      <UsageTable
        title=""
        toolbar={
          <div className="flex items-center gap-2">
            <select
              value={tableView}
              onChange={(e) => {
                setTableView(e.target.value);
              }}
              className="uc-select"
              style={{ colorScheme: "auto" }}
            >
              {TABLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <div className="uc-seg">
                <button type="button" onClick={() => setViewMode("costs")} className={viewMode === "costs" ? "is-active" : ""}>
                  {translate("Costs")}
                </button>
                <button type="button" onClick={() => setViewMode("tokens")} className={viewMode === "tokens" ? "is-active" : ""}>
                  {translate("Tokens")}
                </button>
              </div>
          </div>
        }
        columns={activeTableConfig.columns}
        groupedData={viewMode === "costs" ? costGroupedData : activeTableConfig.groupedData}
        tableType={tableView}
        sortBy={sortBy}
        sortOrder={sortOrder}
        onToggleSort={toggleSort}
        storageKey={activeTableConfig.storageKey}
        viewMode={viewMode}
        costGroups={costGroups}
        renderSummaryCells={activeTableConfig.renderSummaryCells}
        renderDetailCells={activeTableConfig.renderDetailCells}
        emptyMessage={activeTableConfig.emptyMessage}
      />
      )}
    </div>  );
}
