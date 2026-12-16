import { useState, useEffect, useMemo } from "react";
import PropTypes from "prop-types";
import { useLocation, useNavigate, useSearchParams as useRouterSearchParams } from "react-router";
import {
  CardSkeleton,
  Button,
  Modal,
  AddCustomEmbeddingModal,
} from "@/shared/components";
import { OAUTH_PROVIDERS, APIKEY_PROVIDERS } from "@/shared/constants/config";
import {
  FREE_PROVIDERS,
  FREE_TIER_PROVIDERS,
  OPENAI_COMPATIBLE_PREFIX,
  ANTHROPIC_COMPATIBLE_PREFIX,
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

// 非语言模型视图不区分认证方式，切换启用状态时需要覆盖全部类型
const ALL_AUTH_TYPES = ["oauth", "apikey", "api_key", "free", "cookie"];

const APIKEY_INITIAL_VISIBLE = 20;

export default function ProvidersPage() {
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
  const [showAllApikey, setShowAllApikey] = useState(false);
  const [showAddCompatibleModal, setShowAddCompatibleModal] = useState(false);
  const [showAddAnthropicCompatibleModal, setShowAddAnthropicCompatibleModal] =
    useState(false);
  const [testingMode, setTestingMode] = useState(null);
  const [testResults, setTestResults] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const notify = useNotificationStore() as unknown as NotificationToastApi;
  const searchQuery = useHeaderSearchStore((s) => (s as any).query);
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

  const sortByPriority = (entries, authType) =>
    [...entries].sort(([ka, a], [kb, b]) => {
      const pa = a.priority ?? 999;
      const pb = b.priority ?? 999;
      if (pa !== pb) return pa - pb;
      const sa = getProviderStats(ka, authType);
      const sb = getProviderStats(kb, authType);
      const ca = sa.connected > 0 ? 1 : 0;
      const cb = sb.connected > 0 ? 1 : 0;
      if (ca !== cb) return cb - ca;
      return (a.name || "").localeCompare(b.name || "");
    });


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

  const getProviderStats = (providerId, authType) =>
    computeProviderStats(connections, providerId, authType);

  const matchStatus = (stats, isNoAuth) =>
    matchesStatusFilter(statusFilter, stats, isNoAuth);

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

  const compatibleProviders = providerNodes
    .filter((node) => node.type === "openai-compatible")
    .map((node) => ({
      id: node.id,
      name: node.name || "OpenAI Compatible",
      color: "#10A37F",
      textIcon: "OC",
      apiType: node.apiType,
    }))
    .filter(
      (p) => matchSearch(p.name) && matchStatus(getProviderStats(p.id, "apikey"), false),
    );

  const anthropicCompatibleProviders = providerNodes
    .filter((node) => node.type === "anthropic-compatible")
    .map((node) => ({
      id: node.id,
      name: node.name || "Anthropic Compatible",
      color: "#D97757",
      textIcon: "AC",
    }))
    .filter(
      (p) => matchSearch(p.name) && matchStatus(getProviderStats(p.id, "apikey"), false),
    );

  // Dual-auth providers (oauth + apikey) store API keys as authType "apikey"
  // (and sometimes "api_key"). Card stats must count both so totals match detail.
  // kiro has no authModes in registry but accepts both (headless uses "api_key").
  const dualAuthTypes = (info, key) => {
    if (key === "kiro") return ["oauth", "apikey", "api_key"];
    const modes = info?.authModes;
    // Free-tier and API-key providers default to supporting apikey even when the
    // registry entry omits authModes (e.g. cloudflare-ai, byteplus, ollama,
    // vertex) — otherwise their apikey connections are invisible on the grid card.
    if (!Array.isArray(modes)) {
      return key in FREE_TIER_PROVIDERS || key in APIKEY_PROVIDERS
        ? ["oauth", "apikey", "api_key"]
        : "oauth";
    }
    if (!modes.includes("apikey")) return "oauth";
    return ["oauth", "apikey", "api_key"];
  };

  const oauthEntries = sortByPriority(
    Object.entries(OAUTH_PROVIDERS).filter(
      ([key, info]) =>
        !info.hidden &&
        matchSearch(info.name) &&
        matchStatus(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth),
    ),
    "oauth",
  );
  const freeEntries = Object.entries(FREE_PROVIDERS)
    .filter(
      ([key, info]) =>
        !info.hidden &&
        matchSearch(info.name) &&
        matchStatus(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth),
    )
    .sort(([, a], [, b]) => (b.noAuth ? 1 : 0) - (a.noAuth ? 1 : 0));
  // Free Tier cards may be oauth-only (e.g. kimchi) or dual-auth, so count via
  // dualAuthTypes per provider instead of a fixed "apikey" — otherwise oauth
  // connections are invisible here (mismatch with the detail page).
  const freeTierEntries = Object.entries(FREE_TIER_PROVIDERS)
    .filter(
      ([key, info]) =>
        !info.hidden &&
        matchSearch(info.name) &&
        (info.serviceKinds ?? ["llm"]).includes("llm") &&
        matchStatus(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth),
    )
    .sort(([ka, a], [kb, b]) => {
      const pa = a.priority ?? 999;
      const pb = b.priority ?? 999;
      if (pa !== pb) return pa - pb;
      const noAuthDiff = (b.noAuth ? 1 : 0) - (a.noAuth ? 1 : 0);
      if (noAuthDiff !== 0) return noAuthDiff;
      const ca = getProviderStats(ka, dualAuthTypes(a, ka)).connected > 0 ? 0 : 1;
      const cb = getProviderStats(kb, dualAuthTypes(b, kb)).connected > 0 ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return (a.name || "").localeCompare(b.name || "");
    });
  // API Key: connected providers first, then alphabetical by name
  const apikeyEntries = Object.entries(APIKEY_PROVIDERS)
    .filter(
      ([key, info]) =>
        !info.hidden &&
        (info.serviceKinds ?? ["llm"]).includes("llm") &&
        matchSearch(info.name) &&
        matchStatus(getProviderStats(key, "apikey"), info.noAuth),
    )
    .sort(([ka, a], [kb, b]) => {
      const ca = getProviderStats(ka, "apikey").total > 0 ? 0 : 1;
      const cb = getProviderStats(kb, "apikey").total > 0 ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return (a.name || "").localeCompare(b.name || "");
    });
  const isApikeySearching = !!searchQuery.trim() || statusFilter !== "all";
  const visibleApikeyEntries =
    isApikeySearching || showAllApikey
      ? apikeyEntries
      : apikeyEntries.slice(0, APIKEY_INITIAL_VISIBLE);
  const hiddenApikeyCount = apikeyEntries.length - APIKEY_INITIAL_VISIBLE;

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const hasAnyResult =
    oauthEntries.length > 0 ||
    freeEntries.length > 0 ||
    freeTierEntries.length > 0 ||
    apikeyEntries.length > 0 ||
    compatibleProviders.length > 0 ||
    anthropicCompatibleProviders.length > 0;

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

      {activeKind !== "llm" ? (
        <KindProvidersView
          kind={activeKind}
          statusFilter={statusFilter}
          connections={connections}
          providerNodes={providerNodes}
          loading={loading}
          onToggle={(providerId, active) =>
            handleToggleProvider(providerId, ALL_AUTH_TYPES, active)
          }
        />
      ) : (
        <>
      {!hasAnyResult && (
        <div className="text-center py-8 border border-dashed border-border rounded-xl">
          <span className="material-symbols-outlined text-[32px] text-text-muted mb-2">
            search_off
          </span>
          <p className="text-text-muted text-sm">
            No providers match your search or filters
          </p>
        </div>
      )}

      {/* Custom Providers (OpenAI/Anthropic Compatible) — dynamic */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-[15px] font-semibold flex items-center gap-2 leading-tight">
            Custom Providers (OpenAI/Anthropic Compatible){" "}
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-3 px-1.5 text-[11px] font-medium tabular-nums text-text-muted">
              {compatibleProviders.length + anthropicCompatibleProviders.length}
            </span>
          </h2>
          <div className="grid grid-cols-1 gap-2 sm:flex sm:w-auto">
            <Button
              size="sm"
              icon="add"
              onClick={() => setShowAddAnthropicCompatibleModal(true)}
              className="w-full sm:w-auto"
            >
              Add Anthropic Compatible
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon="add"
              onClick={() => setShowAddCompatibleModal(true)}
              className="w-full !bg-white !text-black hover:!bg-gray-100 sm:w-auto"
            >
              Add OpenAI Compatible
            </Button>
          </div>
        </div>
        {compatibleProviders.length === 0 &&
        anthropicCompatibleProviders.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-2 border border-dashed border-border rounded-xl text-text-muted text-sm">
            <span className="material-symbols-outlined text-[18px]">extension</span>
            <span>No custom providers — use buttons above to add OpenAI/Anthropic compatible endpoints</span>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4">
            {[...compatibleProviders, ...anthropicCompatibleProviders].map(
              (info) => (
                <ProviderTile
                  key={info.id}
                  providerId={info.id}
                  provider={info}
                  kind={activeKind}
                  stats={getProviderStats(info.id, "apikey")}
                  onToggle={(active) =>
                    handleToggleProvider(info.id, "apikey", active)
                  }
                />
              ),
            )}
          </div>
        )}
      </div>

      {/* OAuth Providers */}
      {oauthEntries.length > 0 && (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-[15px] font-semibold flex items-center gap-2 leading-tight">
            OAuth Providers
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-3 px-1.5 text-[11px] font-medium tabular-nums text-text-muted">
              {oauthEntries.length}
            </span>
          </h2>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <ModelAvailabilityBadge />
            <button
              onClick={() => handleBatchTest("oauth")}
              disabled={!!testingMode}
              className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors sm:w-auto sm:py-1.5 ${
                testingMode === "oauth"
                  ? "bg-primary/20 border-primary/40 text-primary animate-pulse"
                  : "bg-bg border-border text-text-muted hover:text-text-main hover:border-primary/40"
              }`}
              title="Test all OAuth connections"
              aria-label="Test all OAuth connections"
            >
              <span
                className={`material-symbols-outlined text-[14px]${testingMode === "oauth" ? " animate-spin" : ""}`}
              >
                play_arrow
              </span>
              {testingMode === "oauth" ? "Testing..." : "Test All"}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4">
          {oauthEntries.map(([key, info]) => {
            const authTypes = dualAuthTypes(info, key);
            return (
              <ProviderTile
                key={key}
                providerId={key}
                provider={info}
                kind={activeKind}
                stats={getProviderStats(key, authTypes)}
                onToggle={(active) => handleToggleProvider(key, authTypes, active)}
              />
            );
          })}
        </div>
      </div>
      )}

      {/* Free Tier Providers */}
      {(freeEntries.length > 0 || freeTierEntries.length > 0) && (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-[15px] font-semibold flex items-center gap-2 leading-tight">
            Free Tier Providers
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-3 px-1.5 text-[11px] font-medium tabular-nums text-text-muted">
              {freeEntries.length + freeTierEntries.length}
            </span>
          </h2>
          <button
            onClick={() => handleBatchTest("free")}
            disabled={!!testingMode}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors sm:w-auto sm:py-1.5 ${
              testingMode === "free"
                ? "bg-primary/20 border-primary/40 text-primary animate-pulse"
                : "bg-bg border-border text-text-muted hover:text-text-main hover:border-primary/40"
            }`}
            title="Test all Free connections"
            aria-label="Test all Free provider connections"
          >
            <span
              className={`material-symbols-outlined text-[14px]${testingMode === "free" ? " animate-spin" : ""}`}
            >
              play_arrow
            </span>
            {testingMode === "free" ? "Testing..." : "Test All"}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4">
          {freeEntries.map(([key, info]) => {
            // Dual-auth (e.g. kiro): count/toggle oauth + apikey/api_key so the
            // card total matches the provider detail page.
            const freeAuthTypes = dualAuthTypes(info, key);
            return (
              <ProviderTile
                key={key}
                providerId={key}
                provider={info}
                kind={activeKind}
                stats={getProviderStats(key, freeAuthTypes)}
                onToggle={(active) =>
                  handleToggleProvider(key, freeAuthTypes, active)
                }
              />
            );
          })}
          {freeTierEntries.map(([key, info]) => {
            const freeAuthTypes = dualAuthTypes(info, key);
            return (
              <ProviderTile
                key={key}
                providerId={key}
                provider={info}
                kind={activeKind}
                stats={getProviderStats(key, freeAuthTypes)}
                onToggle={(active) => handleToggleProvider(key, freeAuthTypes, active)}
              />
            );
          })}
        </div>
      </div>
      )}

      {/* API Key Providers — fixed list */}
      {apikeyEntries.length > 0 && (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-[15px] font-semibold flex items-center gap-2 leading-tight">
            API Key Providers{" "}
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-3 px-1.5 text-[11px] font-medium tabular-nums text-text-muted">
              {apikeyEntries.length}
            </span>
          </h2>
          <button
            onClick={() => handleBatchTest("apikey")}
            disabled={!!testingMode}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors sm:w-auto sm:py-1.5 ${
              testingMode === "apikey"
                ? "bg-primary/20 border-primary/40 text-primary animate-pulse"
                : "bg-bg border-border text-text-muted hover:text-text-main hover:border-primary/40"
            }`}
            title="Test all API Key connections"
            aria-label="Test all API Key connections"
          >
            <span
              className={`material-symbols-outlined text-[14px]${testingMode === "apikey" ? " animate-spin" : ""}`}
            >
              play_arrow
            </span>
            {testingMode === "apikey" ? "Testing..." : "Test All"}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4">
          {visibleApikeyEntries.map(([key, info]) => (
            <ProviderTile
              key={key}
              providerId={key}
              provider={info}
              kind={activeKind}
              stats={getProviderStats(key, "apikey")}
              onToggle={(active) => handleToggleProvider(key, "apikey", active)}
            />
          ))}
        </div>
        {!isApikeySearching && !showAllApikey && hiddenApikeyCount > 0 && (
          <button
            onClick={() => setShowAllApikey(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-primary/40 px-3 py-2.5 text-sm font-medium text-primary transition-colors hover:border-primary hover:bg-primary/5"
          >
            <span className="material-symbols-outlined text-[16px]">expand_more</span>
            {`Show all ${apikeyEntries.length} providers`}
          </button>
        )}
      </div>
      )}
        </>
      )}

      {/* Web Cookie Providers — use browser subscription cookie instead of API key */}
      {/* <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            Web Cookie Providers{" "}
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {Object.entries(WEB_COOKIE_PROVIDERS).map(([key, info]) => (
            <ApiKeyProviderCard
              key={key}
              providerId={key}
              provider={info}
              stats={getProviderStats(key, "apikey")}
              authType="apikey"
              onToggle={(active) => handleToggleProvider(key, "apikey", active)}
            />
          ))}
        </div>
      </div> */}

      <AddCompatibleModal
        variant="openai"
        isOpen={showAddCompatibleModal}
        onClose={() => setShowAddCompatibleModal(false)}
        onCreated={(node) => {
          setProviderNodes((prev) => [...prev, node]);
          setShowAddCompatibleModal(false);
        }}
      />
      <AddCompatibleModal
        variant="anthropic"
        isOpen={showAddAnthropicCompatibleModal}
        onClose={() => setShowAddAnthropicCompatibleModal(false)}
        onCreated={(node) => {
          setProviderNodes((prev) => [...prev, node]);
          setShowAddAnthropicCompatibleModal(false);
        }}
      />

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

/**
 * 按服务类型展示供应商列表，语言模型以外的类型共用这个视图
 *
 * @param {object} props 组件入参
 * @param {string} props.kind 服务类型 id
 * @param {string} props.statusFilter 连接状态筛选值
 * @param {Array} props.connections 全部连接记录
 * @param {Array} props.providerNodes 自定义供应商节点
 * @param {boolean} props.loading 是否加载中
 * @param {Function} props.onToggle 启用/禁用回调
 * @return {JSX.Element} 服务类型视图
 */
function KindProvidersView({ kind, statusFilter, connections, providerNodes, loading, onToggle }: any) {
  const [showAddCustomEmbedding, setShowAddCustomEmbedding] = useState(false);
  const [createdNodes, setCreatedNodes] = useState([]);

  const providers = useMemo(() => {
    const kinds = kind === "web" ? ["webSearch", "webFetch"] : [kind];
    const seen = new Set();
    return kinds
      .flatMap((item) => getProvidersByKind(item))
      .filter((provider) => {
        if (seen.has(provider.id)) return false;
        seen.add(provider.id);
        return true;
      });
  }, [kind]);

  // 自定义嵌入节点不在注册表里，只有 embedding 类型需要合并进来
  const customProviders = useMemo(() => {
    if (kind !== "embedding") return [];
    return [...providerNodes, ...createdNodes]
      .filter((node) => node.type === "custom-embedding")
      .map((node) => ({
        id: node.id,
        name: node.name || "Custom Embedding",
        color: "#6366F1",
        textIcon: "CE",
      }));
  }, [kind, providerNodes, createdNodes]);

  const kindLabel = SERVICE_KIND_TABS.find((tab) => tab.id === kind)?.label || kind;

  // 与语言模型视图共用同一个状态筛选：noAuth 供应商永远算 active
  const matchesStatus = (provider) => {
    const conns = connections.filter((c) => c.provider === provider.id);
    const allDisabled = conns.length > 0 && conns.every((c) => c.isActive === false);
    return matchesStatusFilter(
      statusFilter ?? "all",
      { total: conns.length, allDisabled },
      !!provider.noAuth,
    );
  };

  const visibleProviders = providers.filter(matchesStatus);
  const visibleCustomProviders = customProviders.filter(matchesStatus);

  if (loading) {
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4">
        <CardSkeleton />
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {kind === "embedding" && (
        <div className="flex items-center justify-end">
          <Button
            size="sm"
            icon="add"
            onClick={() => setShowAddCustomEmbedding(true)}
          >
            Add Custom Embedding
          </Button>
        </div>
      )}

      {visibleProviders.length === 0 && visibleCustomProviders.length === 0 ? (
        <div className="text-center py-8 border border-dashed border-border rounded-xl text-text-muted text-sm">
          No providers support <strong>{kindLabel}</strong> yet.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4">
          {visibleProviders.map((provider) => (
            <ProviderTile
              key={provider.id}
              providerId={provider.id}
              provider={provider}
              kind={kind}
              isNoAuth={!!provider.noAuth}
              stats={computeProviderStats(connections, provider.id, ALL_AUTH_TYPES)}
              onToggle={(active) => onToggle(provider.id, active)}
            />
          ))}
          {visibleCustomProviders.map((provider) => (
            <ProviderTile
              key={provider.id}
              providerId={provider.id}
              provider={provider}
              kind={kind}
              isCustom
              stats={computeProviderStats(connections, provider.id, ALL_AUTH_TYPES)}
              onToggle={(active) => onToggle(provider.id, active)}
            />
          ))}
        </div>
      )}

      {kind === "embedding" && (
        <AddCustomEmbeddingModal
          isOpen={showAddCustomEmbedding}
          onClose={() => setShowAddCustomEmbedding(false)}
          onCreated={(node) => {
            setCreatedNodes((prev) => [...prev, node]);
            setShowAddCustomEmbedding(false);
          }}
        />
      )}
    </div>
  );
}

KindProvidersView.propTypes = {
  kind: PropTypes.string.isRequired,
  statusFilter: PropTypes.string,
  connections: PropTypes.array.isRequired,
  providerNodes: PropTypes.array.isRequired,
  loading: PropTypes.bool,
  onToggle: PropTypes.func,
};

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
