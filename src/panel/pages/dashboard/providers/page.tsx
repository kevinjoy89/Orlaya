import { useState, useEffect, useMemo } from "react";
import PropTypes from "prop-types";
import { useLocation, useNavigate, useSearchParams as useRouterSearchParams } from "react-router";
import {
  CardSkeleton,
  Button,
  Modal,
  AddCustomEmbeddingModal,
} from "@/shared/components";
import ProviderIcon from "@/shared/components/ProviderIcon";
import ProviderPrototype from "./prototype/ProviderPrototype";
import {
  FREE_PROVIDERS,
  FREE_TIER_PROVIDERS,
  OAUTH_PROVIDERS,
  WEB_COOKIE_PROVIDERS,
  MEDIA_PROVIDER_KINDS,
  getProvidersByKind,
} from "@/shared/constants/providers";
import { Link } from "react-router";
import { useNotificationStore, type NotificationToastApi } from "@/store/notificationStore";
import { useHeaderSearchStore } from "@/store/headerSearchStore";
import ModelAvailabilityBadge from "./components/ModelAvailabilityBadge";
import AddCompatibleModal from "./components/AddCompatibleModal";
import ProviderTile from "./components/ProviderTile";
import { translate } from "@/i18n/runtime";
import {
  STATUS_FILTER_OPTIONS,
  matchesStatusFilter,
  computeProviderStats,
} from "./utils";

// 服务类型筛选项：同一供应商可以提供多种服务，页面按类型切换而不拆分入口
// 标签统一取自 MEDIA_PROVIDER_KINDS，只有合并展示的检索类需要单独定义
const SERVICE_KIND_ORDER = [
  "llm",
  "image",
  "imageToText",
  "video",
  "tts",
  "stt",
  "music",
  "embedding",
  "web",
  "systemone",
];
const SERVICE_KIND_TABS = SERVICE_KIND_ORDER.map((id) => {
  if (id === "web") return { id, label: "Web Fetch & Search" };
  if (id === "llm") return { id, label: "General" };
  return {
    id,
    label: MEDIA_PROVIDER_KINDS.find((kind) => kind.id === id)?.label || id,
  };
});

// Count every supported credential type on the same card
const ALL_AUTH_TYPES = ["oauth", "apikey", "api_key", "access_token", "free", "cookie"];

const BATCH_TESTS = [
  ["oauth", "Test all OAuth connections"],
  ["free", "Test all Free connections"],
  ["apikey", "Test all API Key connections"],
];

/**
 * Describe the sign-in method or free plan without grouping the catalog
 * @param id Built-in provider identifier
 * @return Localized catalog hint
 */
function catalogHint(id: string) {
  if (id in WEB_COOKIE_PROVIDERS) return translate("Cookie");
  if (id in FREE_PROVIDERS) return translate("Free");
  if (id in FREE_TIER_PROVIDERS) return translate("Free Tier");
  if (id in OAUTH_PROVIDERS) return "OAuth";
  return translate("API Key");
}

export default function ProvidersPage() {
  const prototypeParams = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  if (prototypeParams.get("prototype") === "1") return <ProviderPrototype />;
  return <ProvidersPageContent />;
}

function ProvidersPageContent() {
  const navigate = useNavigate();
  const location = useLocation();
  // 分类写进 URL（selectKind 已做），这里同步读回来，刷新/返回不会丢分类
  const [searchParams] = useRouterSearchParams();
  const [activeKind, setActiveKind] = useState(() => searchParams?.get("kind") || "llm");
  const [connections, setConnections] = useState([]);
  const [providerNodes, setProviderNodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState<"catalog" | "openai" | "anthropic" | "embedding" | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [testingMode, setTestingMode] = useState(null);
  const [testResults, setTestResults] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const notify = useNotificationStore() as unknown as NotificationToastApi;
  const searchQuery = useHeaderSearchStore((s) => (s as any).query);
  const setSearchQuery = useHeaderSearchStore((s) => (s as any).setQuery);
  const registerSearch = useHeaderSearchStore((s) => (s as any).register);
  const unregisterSearch = useHeaderSearchStore((s) => (s as any).unregister);

  useEffect(() => {
    registerSearch("Search providers...");
    return () => unregisterSearch();
  }, [registerSearch, unregisterSearch]);

  // 服务类型由 URL 的 kind 参数决定；历史前进/后退时从 location 同步一次
  useEffect(() => {
    const kind = new URLSearchParams(location.search).get("kind");
    if (SERVICE_KIND_TABS.some((tab) => tab.id === kind)) setActiveKind(kind);
  }, [location.search]);

  const selectKind = (kind) => {
    setActiveKind(kind);
    navigate(`/dashboard/providers?kind=${kind}`, { replace: true, preventScrollReset: true });
  };

  const matchSearch = (name) => {
    if (!searchQuery.trim()) return true;
    if (!name) return false;
    return name.toLowerCase().includes(searchQuery.trim().toLowerCase());
  };

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [connectionsRes, nodesRes] = await Promise.all([
          fetch("/api/providers"),
          fetch("/api/provider-nodes"),
        ]);
        const connectionsData = await connectionsRes.json();
        const nodesData = await nodesRes.json();
        if (connectionsRes.ok)
          setConnections(connectionsData.connections || []);
        if (nodesRes.ok) setProviderNodes(nodesData.nodes || []);
      } catch (error) {
        console.log("Error fetching data:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  // Toggle all connections for a provider on/off. authType may be a single
  // string or an array (kiro counts oauth + api_key/apikey together).
  const handleToggleProvider = async (providerId, authType, newActive) => {
    const authTypes = Array.isArray(authType) ? authType : [authType];
    const matches = (c) =>
      c.provider === providerId && authTypes.includes(c.authType);
    const providerConns = connections.filter(matches);
    const previousState = new Map(providerConns.map((c) => [c.id, c.isActive]));
    setConnections((prev) =>
      prev.map((c) => (matches(c) ? { ...c, isActive: newActive } : c)),
    );
    const results = await Promise.allSettled(
      providerConns.map((c) =>
        fetch(`/api/providers/${c.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isActive: newActive }),
        }),
      ),
    );
    // Roll back the optimistic update for connections the server rejected
    const failedIds = providerConns
      .filter((c, index) => {
        const result = results[index];
        return result.status === "rejected" || !result.value.ok;
      })
      .map((c) => c.id);
    if (failedIds.length === 0) return;
    setConnections((prev) =>
      prev.map((c) =>
        failedIds.includes(c.id)
          ? { ...c, isActive: previousState.get(c.id) }
          : c,
      ),
    );
    notify.error(`Failed to update ${failedIds.length} connection(s)`);
  };

  const handleBatchTest = async (mode, providerId = null) => {
    if (testingMode) return;
    setTestingMode(mode === "provider" ? providerId : mode);
    setTestResults(null);
    try {
      const res = await fetch("/api/providers/test-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, providerId }),
      });
      const data = await res.json();
      setTestResults(data);
      if (data.summary) {
        const { passed, failed, total } = data.summary;
        if (failed === 0) (notify as any).success(`All ${total} tests passed`);
        else (notify as any).warning(`${passed}/${total} passed, ${failed} failed`);
      }
    } catch (error) {
      setTestResults({ error: "Test request failed" });
      (notify as any).error("Provider test failed");
    } finally {
      setTestingMode(null);
    }
  };

  /**
   * Reveal a new endpoint even when previous filters would hide it
   * @param node Saved endpoint returned by the gateway
   */
  const handleCreated = async (node) => {
    setProviderNodes((prev) => [...prev, node]);
    setStatusFilter("all");
    setSearchQuery("");
    setAdding(null);

    // Merge only this endpoint to preserve pending toggles on existing cards
    try {
      const response = await fetch("/api/providers");
      if (!response.ok) throw new Error("Failed to fetch connections");
      const { connections: saved } = await response.json();
      const created = saved.filter((connection) => connection.provider === node.id);
      if (created.length) setConnections((prev) => [...prev, ...created]);
    } catch {
      notify.error(translate("Failed to fetch connections"));
    }
  };

  const catalog = useMemo(() => {
    const kinds = activeKind === "web" ? ["webSearch", "webFetch"] : [activeKind];
    const entries = kinds.flatMap((kind) => getProvidersByKind(kind, { includeHidden: true }));
    return Array.from(new Map(entries.map((entry) => [entry.id, entry])).values())
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [activeKind]);

  const configured = new Set(connections.map((c) => c.provider));
  const custom = providerNodes.filter((node) =>
    activeKind === "embedding" ? node.type === "custom-embedding"
      : activeKind === "llm" && ["openai-compatible", "anthropic-compatible"].includes(node.type),
  );
  const visible = [...custom, ...catalog.filter((p) => configured.has(p.id))]
    .filter((provider) => matchSearch(provider.name))
    .map((provider) => ({
      provider,
      stats: computeProviderStats(connections, provider.id, ALL_AUTH_TYPES),
    }))
    .filter(({ provider, stats }) => matchesStatusFilter(statusFilter, stats, provider.noAuth));

  const matches = catalog.filter((provider) =>
    !provider.hidden && provider.name.toLowerCase().includes(catalogQuery.trim().toLowerCase()),
  );

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex items-center gap-3">
        {/* Service kind tabs: mirrors the usage page's "data source" segment bar.
            min-w-0 + flex-1 let the strip yield to the status select and scroll
            internally; scrollbar-hide keeps WebKit from re-showing the bar. */}
        <div className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto scrollbar-hide rounded-xl bg-black/[0.04] p-1 dark:bg-white/[0.06]">
          {SERVICE_KIND_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeKind === tab.id}
              onClick={() => selectKind(tab.id)}
              className={
                activeKind === tab.id
                  ? "shrink-0 rounded-lg bg-surface px-2 py-1.5 text-xs font-medium text-text-main shadow-sm"
                  : "shrink-0 rounded-lg px-2 py-1.5 text-xs text-text-muted transition-colors hover:text-text-main"
              }
            >
              {tab.label}
            </button>
          ))}
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="ml-auto h-8 w-16 shrink-0 rounded-lg border border-black/10 bg-black/[0.02] px-2 text-xs text-text-main outline-none transition-colors hover:bg-black/5 dark:border-white/10 dark:bg-white/[0.03] dark:hover:bg-white/10"
          aria-label="Filter providers by connection status"
        >
          {STATUS_FILTER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {activeKind === "llm" && connections.length > 0 && (
          <>
            <ModelAvailabilityBadge />
            {BATCH_TESTS.map(([mode, label]) => (
              <Button key={mode} size="sm" variant="ghost" icon="play_arrow"
                disabled={!!testingMode} onClick={() => handleBatchTest(mode)}>
                {translate(testingMode === mode ? "Testing..." : label)}
              </Button>
            ))}
          </>
        )}
        <Button size="sm" icon="add" className="ml-auto" onClick={() => {
          setCatalogQuery("");
          setAdding("catalog");
        }}>
          {translate("Add Provider")}
        </Button>
      </div>
      {visible.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border py-8 text-center text-sm text-text-muted">
          {translate(searchQuery.trim() || statusFilter !== "all"
            ? "No providers match your search or filters" : "No providers configured yet")}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {visible.map(({ provider, stats }) => (
            <ProviderTile key={provider.id} providerId={provider.id} provider={provider}
              kind={activeKind} stats={stats} isCustom={provider.type === "custom-embedding"}
              onToggle={(active) => handleToggleProvider(provider.id, ALL_AUTH_TYPES, active)}
            />
          ))}
        </div>
      )}

      <Modal isOpen={adding === "catalog"} onClose={() => setAdding(null)}
        title={translate("Add Provider")} icon="add" size="xl" className="pa-modal">
        <div className="flex flex-col gap-3">
          <input type="search" autoFocus value={catalogQuery}
            aria-label={translate("Search providers...")} placeholder={translate("Search providers...")}
            className="rounded-lg border border-border bg-bg px-3 py-2 text-sm"
            onChange={(event) => setCatalogQuery(event.target.value)} />
          {activeKind === "llm" && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" icon="add" onClick={() => setAdding("openai")}>
                {translate("Add OpenAI Compatible")}
              </Button>
              <Button size="sm" variant="secondary" icon="add" onClick={() => setAdding("anthropic")}>
                {translate("Add Anthropic Compatible")}
              </Button>
            </div>
          )}
          {activeKind === "embedding" && (
            <Button size="sm" icon="add" onClick={() => setAdding("embedding")}>
              {translate("Add Custom Embedding")}
            </Button>
          )}
          {matches.length === 0 && (
            <p className="py-4 text-center text-sm text-text-muted">{translate("No providers match your search")}</p>
          )}
          <div className="grid max-h-[48vh] gap-1 overflow-y-auto sm:grid-cols-2">
            {matches.map((provider) => (
              <Link key={provider.id} to={`/dashboard/providers/${provider.id}?kind=${activeKind}`}
                className="flex min-w-0 items-center gap-2 rounded-lg p-2 hover:bg-bg-alt">
                <ProviderIcon providerId={provider.id} size={22} alt="" />
                <span className="truncate text-sm">{provider.name}</span>
                <span className="ml-auto shrink-0 text-xs text-text-muted">
                  {catalogHint(provider.id)}
                </span>
              </Link>
            ))}
          </div>
        </div>
      </Modal>
      {(adding === "openai" || adding === "anthropic") && (
        <AddCompatibleModal variant={adding} isOpen onClose={() => setAdding(null)}
          onCreated={handleCreated} />
      )}
      {adding === "embedding" && (
        <AddCustomEmbeddingModal isOpen onClose={() => setAdding(null)}
          onCreated={handleCreated} />
      )}

      {/* Test Results Modal */}
      <Modal
        isOpen={!!testResults}
        onClose={() => setTestResults(null)}
        title={translate("Test Results")}
        subtitle={translate("Live probe of every connection in this group")}
        icon="monitor_heart"
        className="pa-modal"
        footer={
          <Button variant="ghost" size="sm" onClick={() => setTestResults(null)}>
            {translate("Close")}
          </Button>
        }
      >
        {testResults && <ProviderTestResultsView results={testResults} />}
      </Modal>
    </div>
  );
}

function ProviderTestResultsView({ results }: any) {
  if (results.error && !results.results) {
    return (
      <div className="pa-empty-state">
        <span className="pa-empty-ico is-danger">
          <span className="material-symbols-outlined">error</span>
        </span>
        <p className="pa-empty-title">{translate("Test failed")}</p>
        <p className="pa-empty-desc">{results.error}</p>
      </div>
    );
  }

  const { summary, mode } = results;
  const items = results.results || [];
  const modeLabel =
    {
      oauth: "OAuth",
      free: "Free",
      apikey: "API Key",
      provider: "Provider",
      all: "All",
    }[mode] || mode;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {summary && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="pa-field-label" style={{ margin: 0 }}>
            {modeLabel} {translate("Test")}
          </span>
          <span className="pa-tag-sm pa-tag-green">
            {summary.passed} {translate("passed")}
          </span>
          {summary.failed > 0 && (
            <span className="pa-tag-sm pa-tag-rose">
              {summary.failed} {translate("failed")}
            </span>
          )}
          <span className="pa-hint" style={{ margin: 0, marginLeft: "auto" }}>
            {summary.total} {translate("tested")}
          </span>
        </div>
      )}
      <div className="pa-test-list">
        {items.map((r, i) => (
          <div key={r.connectionId || i} className="pa-test-row">
            <span
              className={`material-symbols-outlined pa-test-ico ${r.valid ? "is-ok" : "is-error"}`}
            >
              {r.valid ? "check_circle" : "error"}
            </span>
            <div className="pa-test-main">
              <span className="pa-test-name">{r.connectionName}</span>
              <span className="pa-test-provider">({r.provider})</span>
            </div>
            {r.latencyMs !== undefined && (
              <span className="pa-test-latency">{r.latencyMs}ms</span>
            )}
            <span
              className={`pa-tag-sm ${r.valid ? "pa-tag-green" : "pa-tag-rose"}`}
            >
              {r.valid ? "OK" : r.diagnosis?.type || "ERROR"}
            </span>
          </div>
        ))}
      </div>
      {items.length === 0 && (
        <div className="pa-empty-state" style={{ padding: "26px 16px" }}>
          <p className="pa-empty-desc" style={{ margin: 0 }}>
            {translate("No active connections found for this group.")}
          </p>
        </div>
      )}
    </div>
  );
}

ProviderTestResultsView.propTypes = {
  results: PropTypes.shape({
    mode: PropTypes.string,
    results: PropTypes.array,
    summary: PropTypes.shape({
      total: PropTypes.number,
      passed: PropTypes.number,
      failed: PropTypes.number,
    }),
    error: PropTypes.string,
  }).isRequired,
};
