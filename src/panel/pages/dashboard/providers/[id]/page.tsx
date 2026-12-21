import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate, useParams, useSearchParams as useRouterSearchParams } from "react-router";
import { Link } from "react-router";
import { getProviderIconSrc, markProviderIconMissing } from "@/shared/utils/providerIcon";
import { Card, Button, Modal, Select, CardSkeleton, OAuthModal, KiroOAuthWrapper, CursorAuthModal, ZedAuthModal, XiaomiMimoAuthModal, IFlowCookieModal, GitLabAuthModal, Toggle, EditConnectionModal, NoAuthProxyCard, ConfirmModal, ProviderInfoCard } from "@/shared/components";
import { OAUTH_PROVIDERS, APIKEY_PROVIDERS, FREE_PROVIDERS, FREE_TIER_PROVIDERS, WEB_COOKIE_PROVIDERS, getProviderAlias, isOpenAICompatibleProvider, isAnthropicCompatibleProvider, MEDIA_PROVIDER_KINDS } from "@/shared/constants/providers";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { getThinkingLevels } from "engine/providers/thinkingLevels.js";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { translate } from "@/i18n/runtime";
import { fetchSuggestedModels } from "@/shared/utils/providerModelsFetcher";
import { getProviderCustomModelRows } from "@/shared/utils/providerCustomModels";
import { getBuiltInModelsFetchCapability } from "@/shared/utils/providerModelsSupport";
import ModelRow from "./ModelRow";
import CompatibleModelsSection from "./CompatibleModelsSection";
import ConnectionRow from "./ConnectionRow";
import AddApiKeyModal from "./AddApiKeyModal";
import EditCompatibleNodeModal from "./EditCompatibleNodeModal";
import AddCustomModelModal from "./AddCustomModelModal";
import FetchModelsModal from "./FetchModelsModal";
import BulkImportCodexModal from "./BulkImportCodexModal";
import BulkImportGrokCliModal from "./BulkImportGrokCliModal";
import CustomConfigCard from "./CustomConfigCard";
import ModelsCard from "../components/ModelsCard";
import { KIND_EXAMPLE_CONFIG } from "./components/exampleShared";
import { EmbeddingExampleCard } from "./components/EmbeddingExampleCard";
import { TtsExampleCard } from "./components/TtsExampleCard";
import { SttExampleCard } from "./components/SttExampleCard";
import { GenericExampleCard } from "./components/GenericExampleCard";
import AutoPingScheduleModal from "./AutoPingScheduleModal";
import { getScheduleSlotLabels } from "@/shared/services/quotaPingSchedule";
import { computeProviderStats, resolveProviderStatus } from "../utils";
import { cn } from "@/shared/utils/cn";
import "./provider-aurora.css";
import ProviderPrototype from "../prototype/ProviderPrototype";
import "./provider-aurora-extra.css";
import "./provider-aurora-light.css";

const ONE_BY_ONE_DELAY_MS = 1000;

const AUTO_PING_SETTINGS_KEYS = {
  claude: "claudeAutoPing",
  codex: "codexAutoPing",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// One tab in the aurora detail workbench (connections / models / settings)
function DetailTab({ id, icon, label, count, active, onSelect }: any) {
  return (
    <button
      onClick={() => onSelect(id)}
      role="tab"
      aria-selected={active}
      className={cn("pa-tab", active && "is-active")}
    >
      <span className="material-symbols-outlined text-[15px]">{icon}</span>
      {label}
      {typeof count === "number" && (
        <span className="pa-tab-count">
          {count}
        </span>
      )}
    </button>
  );
}

export default function ProviderDetailPage() {
  return <ProviderDetailContent />;
}

function ProviderDetailContent() {
  const prototypeParams = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  if (prototypeParams.get("prototype") === "1") return <ProviderPrototype detail />;
  const params = useParams();
  const navigate = useNavigate();
  // 分类入口带 ?kind=<tab>：合并后的单一供应商页靠它保持分区
  const [searchParams] = useRouterSearchParams();
  const providerId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { getCaps } = useModelCaps();
  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [providerNode, setProviderNode] = useState(null);
  const [proxyPools, setProxyPools] = useState([]);
  // Pool chosen in the settings tab; applied to every connection on demand
  const [defaultProxyPoolId, setDefaultProxyPoolId] = useState("");
  const [showOAuthModal, setShowOAuthModal] = useState(false);
  const [showXiaomiMimoModal, setShowXiaomiMimoModal] = useState(false);
  const [showIFlowCookieModal, setShowIFlowCookieModal] = useState(false);
  const [showAddApiKeyModal, setShowAddApiKeyModal] = useState(false);
  const [addConnectionError, setAddConnectionError] = useState("");
  const [showBulkImportCodex, setShowBulkImportCodex] = useState(false);
  const [showBulkImportGrokCli, setShowBulkImportGrokCli] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showEditNodeModal, setShowEditNodeModal] = useState(false);
  const [showBulkProxyModal, setShowBulkProxyModal] = useState(false);
  const [selectedConnection, setSelectedConnection] = useState(null);
  const [modelAliases, setModelAliases] = useState({});
  const [customModels, setCustomModels] = useState([]);
  const [capsOverrides, setCapsOverrides] = useState<Record<string, any>>({});
  const [headerImgError, setHeaderImgError] = useState(false);
  const [modelTestResults, setModelTestResults] = useState({});
  const [modelsTestError, setModelsTestError] = useState("");
  const [testingModelIds, setTestingModelIds] = useState(() => new Set());
  const [showAddCustomModel, setShowAddCustomModel] = useState(false);
  const [editingModel, setEditingModel] = useState<any>(null);
  const [showFetchModelsModal, setShowFetchModelsModal] = useState(false);
  const [selectedConnectionIds, setSelectedConnectionIds] = useState([]);
  const [bulkUpdatingProxy, setBulkUpdatingProxy] = useState(false);
  const [bulkProxyChoice, setBulkProxyChoice] = useState("__rotate__");
  const [providerStrategy, setProviderStrategy] = useState(null);
  const [providerStickyLimit, setProviderStickyLimit] = useState("");
  const [thinkingMode, setThinkingMode] = useState("auto");
  const [autoPing, setAutoPing] = useState({ enabled: false, connections: {}, schedules: {} });
  const [scheduleConnection, setScheduleConnection] = useState(null);
  const [suggestedModels, setSuggestedModels] = useState([]);
  const [liveModels, setLiveModels] = useState([]);
  // Live-catalog fetch warning/error (surfaced for zed only; cursor behavior unchanged).
  const [liveModelsError, setLiveModelsError] = useState(null);
  const [kiloFreeModels, setKiloFreeModels] = useState([]);
  const [disabledModelIds, setDisabledModelIds] = useState([]);
  const [deletedModelIds, setDeletedModelIds] = useState([]);
  const [confirmState, setConfirmState] = useState(null);
  const [showAgRiskModal, setShowAgRiskModal] = useState(false);
  const [oneByOneRunning, setOneByOneRunning] = useState(false);
  const [oneByOneStopping, setOneByOneStopping] = useState(false);
  const [oneByOneCurrentConnectionId, setOneByOneCurrentConnectionId] = useState(null);
  const [oneByOneResults, setOneByOneResults] = useState({});
  const [oneByOneSummary, setOneByOneSummary] = useState(null);
  const stopOneByOneRef = useRef(false);
  const [connectionQuery, setConnectionQuery] = useState("");
  const [connectionFilter, setConnectionFilter] = useState("all");
  const [modelQuery, setModelQuery] = useState("");
  const { copied, copy } = useCopyToClipboard();

  const AG_RISK_STORAGE_KEY = "ag_risk_confirmed";

  const openOAuthConnection = () => {
    setShowOAuthModal(true);
  };

  const triggerOAuthConnection = () => {
    if (providerId === "antigravity" && typeof window !== "undefined") {
      const confirmed = window.localStorage.getItem(AG_RISK_STORAGE_KEY) === "true";
      if (!confirmed) {
        setShowAgRiskModal(true);
        return;
      }
    }
    // Xiaomi Desktop: auto-import local credentials first, OAuth as fallback
    if (providerId === "xiaomi-mimo") {
      setShowXiaomiMimoModal(true);
      return;
    }
    if (isOAuth) {
      openOAuthConnection();
      return;
    }
    setAddConnectionError("");
    setShowAddApiKeyModal(true);
  };

  const triggerApiKeyConnection = () => {
    setAddConnectionError("");
    setShowAddApiKeyModal(true);
  };

  const triggerAddConnection = () => {
    if (isOAuth) {
      triggerOAuthConnection();
      return;
    }
    triggerApiKeyConnection();
  };

  const handleAgRiskConfirm = () => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(AG_RISK_STORAGE_KEY, "true");
    }
    setShowAgRiskModal(false);
    if (isOAuth) {
      openOAuthConnection();
      return;
    }
    triggerApiKeyConnection();
  };

  const providerInfo = providerNode
    ? {
        id: providerNode.id,
        name: providerNode.name || (providerNode.type === "anthropic-compatible" ? "Anthropic Compatible" : "OpenAI Compatible"),
        color: providerNode.type === "anthropic-compatible" ? "#D97757" : "#10A37F",
        textIcon: providerNode.type === "anthropic-compatible" ? "AC" : "OC",
        apiType: providerNode.apiType,
        baseUrl: providerNode.baseUrl,
        type: providerNode.type,
      }
    : (OAUTH_PROVIDERS[providerId] || APIKEY_PROVIDERS[providerId] || FREE_PROVIDERS[providerId] || FREE_TIER_PROVIDERS[providerId] || WEB_COOKIE_PROVIDERS[providerId]);
  const authModes = providerInfo?.authModes || [];
  const isOAuth = !!OAUTH_PROVIDERS[providerId] || !!FREE_PROVIDERS[providerId] || authModes.includes("oauth");
  const supportsApiKeyAuth = !!APIKEY_PROVIDERS[providerId] || authModes.includes("apikey");
  const isFreeNoAuth = !!FREE_PROVIDERS[providerId]?.noAuth;
  const deletedSet = useMemo(() => new Set(deletedModelIds), [deletedModelIds]);
  const staticModels = getModelsByProviderId(providerId).filter((m) => !deletedSet.has(m.id));
  const models = ((providerId === "cursor" || providerId === "zed") && liveModels.length > 0
    ? liveModels
    : staticModels).filter((m) => !deletedSet.has(m.id));
  const providerAlias = getProviderAlias(providerId);
  
  const isOpenAICompatible = isOpenAICompatibleProvider(providerId);
  const isAnthropicCompatible = isAnthropicCompatibleProvider(providerId);
  const isCompatible = isOpenAICompatible || isAnthropicCompatible;
  // 同一供应商可以同时提供多种服务；语言模型沿用现有渲染，其余类型逐类展示配置与调用示例
  const serviceKinds = isCompatible ? ["llm"] : providerInfo?.serviceKinds ?? ["llm"];
  const mediaServiceKinds = serviceKinds.filter(
    (kind) => kind !== "llm" && !providerInfo?.hiddenKinds?.includes(kind),
  );
  // 入口分类：列表页点进来时带 ?kind=<tab>；直达（无参数）保持全量，兼容旧链接/外部跳转。
  // 合并前每个分类是独立页面，合并后必须靠它把不相关区块藏起来，否则同一页会堆满所有媒体能力
  const requestedKind = searchParams?.get("kind") || null;
  // 语言模型区只在「语言模型」入口（或直达）展示
  const showLlmSection = !requestedKind || requestedKind === "llm";
  // 媒体区只展示当前入口对应的一类
  // 指定分类（含 llm）时只留该分类的媒体区块——llm 入口的 filter 结果为空，媒体区整块不出
  const visibleMediaKinds = !requestedKind
    ? mediaServiceKinds
    : mediaServiceKinds.filter((kind) => kind === requestedKind);
  const hasDualAuthModes = !isCompatible && isOAuth && supportsApiKeyAuth;
  const oauthConnectionLabel =
    providerId === "xai" ? "Grok Build OAuth"
    : providerId === "grok-cli" ? "Grok CLI Device Login"
    : providerId === "kimi" ? "Kimi Coding OAuth"
    : "OAuth";
  const apiKeyConnectionLabel =
    providerId === "xai" ? "xAI API Key"
    : providerId === "kimi" ? "Kimi API Key"
    : (providerId === "qoder" || providerId === "qoder-cn") ? "PAT"
    : "API Key";
  // Resolve suffix "(level)" for a model when a thinking level is picked and the model supports it.
  const resolveThinkingSuffix = (modelId) => {
    if (!thinkingMode || thinkingMode === "auto") return null;
    const levels = getThinkingLevels(providerId, modelId);
    return levels && levels.includes(thinkingMode) ? thinkingMode : null;
  };
  const providerStorageAlias = isCompatible ? providerId : providerAlias;
  // Union of levels across this provider's reasoning models — drives the level picker options.
  // Include custom models too (e.g. manually added gpt-5.6-sol → max).
  const providerThinkingLevels = (() => {
    const set = new Set<string>();
    const seen = new Set<string>();
    const addLevels = (modelId) => {
      if (!modelId || seen.has(modelId)) return;
      seen.add(modelId);
      const lv = getThinkingLevels(providerId, modelId);
      if (lv) lv.forEach((l) => { if (l !== "none") set.add(l); });
    };
    for (const m of models) addLevels(m.id);
    for (const m of kiloFreeModels) addLevels(m.id);
    for (const entry of customModels) {
      if (entry.providerAlias !== providerStorageAlias) continue;
      if ((entry.kind || entry.type || "llm") !== "llm") continue;
      addLevels(entry.id);
    }
    return set.size ? ["auto", ...[...set]] : null;
  })();
  const providerDisplayAlias = isCompatible
    ? (providerNode?.prefix || providerId)
    : providerAlias;

  const fetchDisabledModels = useCallback(async () => {
    try {
      const res = await fetch(`/api/models/disabled?providerAlias=${encodeURIComponent(providerStorageAlias)}`, { cache: "no-store" });
      const data = await res.json();
      if (res.ok) setDisabledModelIds(data.ids || []);
    } catch (error) {
      console.log("Error fetching disabled models:", error);
    }
  }, [providerStorageAlias]);

  const fetchDeletedModels = useCallback(async () => {
    try {
      const res = await fetch(`/api/models/deleted?providerAlias=${encodeURIComponent(providerStorageAlias)}`, { cache: "no-store" });
      const data = await res.json();
      if (res.ok) setDeletedModelIds(data.ids || []);
    } catch (error) {
      console.log("Error fetching deleted models:", error);
    }
  }, [providerStorageAlias]);

  const handleDeleteBuiltInModel = async (modelId) => {
    try {
      const res = await fetch("/api/models/deleted", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerAlias: providerStorageAlias, ids: [modelId] }),
      });
      if (res.ok) {
        await Promise.all([fetchDeletedModels(), fetchDisabledModels()]);
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
      }
    } catch (error) {
      console.log("Error deleting built-in model:", error);
    }
  };

  const handleDisableModel = async (modelId) => {
    try {
      const res = await fetch("/api/models/disabled", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerAlias: providerStorageAlias, ids: [modelId] }),
      });
      if (res.ok) await fetchDisabledModels();
    } catch (error) {
      console.log("Error disabling model:", error);
    }
  };

  const handleEnableModel = async (modelId) => {
    try {
      const res = await fetch(`/api/models/disabled?providerAlias=${encodeURIComponent(providerStorageAlias)}&id=${encodeURIComponent(modelId)}`, { method: "DELETE" });
      if (res.ok) await fetchDisabledModels();
    } catch (error) {
      console.log("Error enabling model:", error);
    }
  };

  const handleDisableAll = async (ids) => {
    if (!ids.length) return;
    setConfirmState({
      title: "Disable All Models",
      subtitle: "Every model of this provider stops accepting requests",
      message: `Disable all ${ids.length} model(s)?`,
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch("/api/models/disabled", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ providerAlias: providerStorageAlias, ids }),
          });
          if (res.ok) await fetchDisabledModels();
        } catch (error) {
          console.log("Error disabling all models:", error);
        }
      }
    });
  };

  const handleEnableAll = async () => {
    try {
      const res = await fetch(`/api/models/disabled?providerAlias=${encodeURIComponent(providerStorageAlias)}`, { method: "DELETE" });
      if (res.ok) await fetchDisabledModels();
    } catch (error) {
      console.log("Error enabling all models:", error);
    }
  };

  // Define callbacks BEFORE the useEffect that uses them
  const fetchAliases = useCallback(async () => {
    try {
      const res = await fetch("/api/models/alias");
      const data = await res.json();
      if (res.ok) {
        setModelAliases(data.aliases || {});
      }
    } catch (error) {
      console.log("Error fetching aliases:", error);
    }
  }, []);

  const fetchCustomModels = useCallback(async () => {
    try {
      const res = await fetch("/api/models/custom", { cache: "no-store" });
      const data = await res.json();
      if (res.ok) {
        setCustomModels(data.models || []);
        setCapsOverrides(data.capsOverrides || {});
      }
    } catch (error) {
      console.log("Error fetching custom models:", error);
    }
  }, []);

  // Fetch free models from Kilo API for kilocode provider
  useEffect(() => {
    if (providerId !== "kilocode") return;
    fetch("/api/providers/kilo/free-models")
      .then((res) => res.json())
      .then((data) => { if (data.models?.length) setKiloFreeModels(data.models); })
      .catch(() => {});
  }, [providerId]);

  const fetchConnections = useCallback(async () => {
    try {
      const [connectionsRes, nodesRes, proxyPoolsRes, settingsRes] = await Promise.all([
        fetch("/api/providers", { cache: "no-store" }),
        fetch("/api/provider-nodes", { cache: "no-store" }),
        fetch("/api/proxy-pools?isActive=true", { cache: "no-store" }),
        fetch("/api/settings", { cache: "no-store" }),
      ]);
      const connectionsData = await connectionsRes.json();
      const nodesData = await nodesRes.json();
      const proxyPoolsData = await proxyPoolsRes.json();
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      if (connectionsRes.ok) {
        const filtered = (connectionsData.connections || []).filter(c => c.provider === providerId);
        setConnections(filtered);
      }
      if (proxyPoolsRes.ok) {
        setProxyPools(proxyPoolsData.proxyPools || []);
      }
      // Load per-provider strategy override
      const override = (settingsData.providerStrategies || {})[providerId] || {};
      setProviderStrategy(override.fallbackStrategy || null);
      setProviderStickyLimit(override.stickyRoundRobinLimit != null ? String(override.stickyRoundRobinLimit) : "1");
      // Load per-provider thinking config
      const thinkingCfg = (settingsData.providerThinking || {})[providerId] || {};
      setThinkingMode(thinkingCfg.mode || "auto");
      const autoPingSettingsKey = AUTO_PING_SETTINGS_KEYS[providerId];
      const apCfg = autoPingSettingsKey ? settingsData[autoPingSettingsKey] || {} : {};
      setAutoPing({ enabled: apCfg.enabled === true, connections: apCfg.connections || {}, schedules: apCfg.schedules || {} });
      if (nodesRes.ok) {
        let node = (nodesData.nodes || []).find((entry) => entry.id === providerId) || null;

        // Newly created compatible nodes can be briefly unavailable on one worker.
        // Retry a few times before showing "Provider not found".
        if (!node && isCompatible) {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            const retryRes = await fetch("/api/provider-nodes", { cache: "no-store" });
            if (!retryRes.ok) continue;
            const retryData = await retryRes.json();
            node = (retryData.nodes || []).find((entry) => entry.id === providerId) || null;
            if (node) break;
          }
        }

        setProviderNode(node);
      }
    } catch (error) {
      console.log("Error fetching connections:", error);
    } finally {
      setLoading(false);
    }
  }, [providerId, isCompatible]);

  const handleUpdateNode = async (formData) => {
    try {
      const res = await fetch(`/api/provider-nodes/${providerId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      const data = await res.json();
      if (res.ok) {
        setProviderNode(data.node);
        await fetchConnections();
        setShowEditNodeModal(false);
      }
    } catch (error) {
      console.log("Error updating provider node:", error);
    }
  };

  const saveProviderStrategy = async (strategy, stickyLimit) => {
    try {
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      const current = settingsData.providerStrategies || {};

      // Build override: null strategy means remove override, use global
      const override = {};
      if (strategy) (override as any).fallbackStrategy = strategy;
      if (strategy === "round-robin" && stickyLimit !== "") {
        (override as any).stickyRoundRobinLimit = Number(stickyLimit) || 3;
      }

      const updated = { ...current };
      if (Object.keys(override).length === 0) {
        delete updated[providerId];
      } else {
        updated[providerId] = override;
      }

      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerStrategies: updated }),
      });
    } catch (error) {
      console.log("Error saving provider strategy:", error);
    }
  };

  const handleRoundRobinToggle = (enabled) => {
    const strategy = enabled ? "round-robin" : null;
    const sticky = enabled ? (providerStickyLimit || "1") : providerStickyLimit;
    if (enabled && !providerStickyLimit) setProviderStickyLimit("1");
    setProviderStrategy(strategy);
    saveProviderStrategy(strategy, sticky);
  };

  const handleStickyLimitChange = (value) => {
    setProviderStickyLimit(value);
    saveProviderStrategy("round-robin", value);
  };

  const saveThinkingConfig = async (mode) => {
    try {
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      const current = settingsData.providerThinking || {};
      const updated = { ...current };
      if (!mode || mode === "auto") {
        delete updated[providerId];
      } else {
        updated[providerId] = { mode };
      }
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerThinking: updated }),
      });
    } catch (error) {
      console.log("Error saving thinking config:", error);
    }
  };

  const handleThinkingModeChange = (mode) => {
    setThinkingMode(mode);
    saveThinkingConfig(mode);
  };

  const saveAutoPing = async (next) => {
    const autoPingSettingsKey = AUTO_PING_SETTINGS_KEYS[providerId];
    if (!autoPingSettingsKey) return;

    setAutoPing(next);
    try {
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [autoPingSettingsKey]: next }),
      });
    } catch (error) {
      console.log("Error saving auto-ping config:", error);
    }
  };

  const handleSaveAutoPing = (connectionId, { reactive, schedule }: any) => {
    saveAutoPing({
      ...autoPing,
      connections: { ...autoPing.connections, [connectionId]: reactive },
      schedules: { ...autoPing.schedules, [connectionId]: schedule },
    });
  };

  useEffect(() => {
    fetchConnections();
    fetchAliases();
    fetchCustomModels();
    fetchDisabledModels();
    fetchDeletedModels();
  }, [fetchConnections, fetchAliases, fetchCustomModels, fetchDisabledModels, fetchDeletedModels]);

  // Live per-connection catalogs (cursor, zed): the static registry carries
  // no usable list, so resolve from the active connection. Fires only when
  // the provider id or connection list changes — no polling, no loop.
  // Cursor path is statement-identical to before; zed adds error surfacing.
  useEffect(() => {
    const isLiveCatalog = providerId === "cursor" || providerId === "zed";
    if (!isLiveCatalog) {
      setLiveModels([]);
      return;
    }

    const connection = connections.find((item) => item.isActive !== false);
    if (!connection?.id) {
      setLiveModels([]);
      if (providerId === "zed") setLiveModelsError(null);
      return;
    }

    let cancelled = false;
    if (providerId === "zed") setLiveModelsError(null);
    fetch(`/api/providers/${connection.id}/models`, { cache: "no-store" })
      .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => null) }))
      .then(({ ok, data }: any) => {
        if (cancelled) return;
        if (ok && Array.isArray(data?.models) && data.models.length > 0) {
          setLiveModels(data.models);
          if (providerId === "zed" && data?.warning) setLiveModelsError(translate(data.warning));
          return;
        }
        if (providerId === "zed") {
          setLiveModels([]);
          setLiveModelsError(translate(data?.warning || data?.error || "Zed returned no live models."));
        }
      })
      .catch(() => {
        if (!cancelled && providerId === "zed") {
          setLiveModels([]);
          setLiveModelsError(translate("Failed to reach the Zed model catalog."));
        }
      });

    return () => { cancelled = true; };
  }, [providerId, connections]);

  // Fetch suggested models from provider's public API (if configured)
  useEffect(() => {
    const fetcher = (OAUTH_PROVIDERS[providerId] || APIKEY_PROVIDERS[providerId] || FREE_PROVIDERS[providerId] || FREE_TIER_PROVIDERS[providerId])?.modelsFetcher;
    if (!fetcher) return;
    fetchSuggestedModels(fetcher).then(setSuggestedModels);
  }, [providerId]);

  const handleSetAlias = async (modelId, alias, providerAliasOverride = providerAlias) => {
    const fullModel = `${providerAliasOverride}/${modelId}`;
    try {
      const res = await fetch("/api/models/alias", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: fullModel, alias }),
      });
      if (res.ok) {
        await fetchAliases();
      } else {
        const data = await res.json();
        alert(data.error || "Failed to set alias");
      }
    } catch (error) {
      console.log("Error setting alias:", error);
    }
  };

  const handleDeleteAlias = async (alias) => {
    try {
      const res = await fetch(`/api/models/alias?alias=${encodeURIComponent(alias)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchAliases();
      }
    } catch (error) {
      console.log("Error deleting alias:", error);
    }
  };

  // `transport` pins a realtime STT dispatch marker (shared whitelist
  // STT_TRANSPORT_META); the API only honours it on type "stt" records.
  const handleAddCustomModel = async (modelId, type = "llm", providerAliasOverride = providerStorageAlias, caps: any = null, transport: any = null) => {
    try {
      const res = await fetch("/api/models/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerAlias: providerAliasOverride, id: modelId, type, ...(caps ? { caps } : {}), ...(transport ? { transport } : {}) }),
      });
      if (res.ok) {
        await Promise.all([fetchCustomModels(), fetchDeletedModels()]);
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
      } else {
        const data = await res.json();
        alert(data.error || "Failed to add custom model");
      }
    } catch (error) {
      console.log("Error adding custom model:", error);
    }
  };

  const handleDeleteCustomModel = async (modelId, type = "llm", providerAliasOverride = providerStorageAlias) => {
    try {
      const params = new URLSearchParams({ providerAlias: providerAliasOverride, id: modelId, type });
      const res = await fetch(`/api/models/custom?${params}`, { method: "DELETE" });
      if (res.ok) {
        await fetchCustomModels();
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
      }
    } catch (error) {
      console.log("Error deleting custom model:", error);
    }
  };

  // Batch-import selected models returned by FetchModelsModal into customModels
  const handleBatchImportModels = async (selectedModels: any[]) => {
    if (!Array.isArray(selectedModels) || selectedModels.length === 0) return;
    const payload = selectedModels.map((model) => ({
      providerAlias: providerStorageAlias,
      id: model.id,
      type: model.type || "llm",
      name: model.name || model.id,
      ...(model.caps ? { caps: model.caps } : {}),
    }));
    const res = await fetch("/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ models: payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || "Failed to import selected models");
    }
    await Promise.all([fetchCustomModels(), fetchDeletedModels()]);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
  };

  // Update capabilities (vision / reasoning / stt + transport) for custom or built-in models
  const handleUpdateModelCapabilities = async (model: any, caps: any, transport: any = null) => {
    if (!model?.id) return;
    const nextType = caps?.stt ? "stt" : "llm";
    const ctxNum = Number(caps?.contextWindow);
    const outNum = Number(caps?.maxOutput);
    try {
      const res = await fetch("/api/models/custom", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerAlias: providerStorageAlias,
          id: model.id,
          previousType: model.previousType || model.type || "llm",
          type: nextType,
          name: model.name || model.id,
          isBuiltIn: model.isBuiltIn === true,
          caps: {
            vision: Boolean(caps?.vision),
            reasoning: Boolean(caps?.reasoning),
            ...(Number.isFinite(ctxNum) && ctxNum > 0 ? { contextWindow: Math.floor(ctxNum) } : {}),
            ...(Number.isFinite(outNum) && outNum > 0 ? { maxOutput: Math.floor(outNum) } : {}),
          },
          ...(nextType === "stt" && transport ? { transport } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data?.error || "Failed to update model capabilities");
        return;
      }
      await fetchCustomModels();
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
    } catch (err: any) {
      // A failed request must not leave the user staring at a dialog that
      // silently did nothing.
      alert(err?.message || "Failed to update model capabilities");
    }
  };

  const handleRunOneByOneTest = async () => {
    if (oneByOneRunning || connections.length === 0) return;

    const queuedState = Object.fromEntries(
      connections.map((connection) => [connection.id, { state: "queued", error: null }]),
    );

    stopOneByOneRef.current = false;
    setOneByOneRunning(true);
    setOneByOneStopping(false);
    setOneByOneCurrentConnectionId(null);
    setOneByOneResults(queuedState);
    setOneByOneSummary({ total: connections.length, completed: 0, passed: 0, failed: 0, stopped: false });

    let passed = 0;
    let failed = 0;

    try {
      for (let index = 0; index < connections.length; index += 1) {
        if (stopOneByOneRef.current) {
          setOneByOneSummary({
            total: connections.length,
            completed: index,
            passed,
            failed,
            stopped: true,
          });
          break;
        }

        const connection = connections[index];
        setOneByOneCurrentConnectionId(connection.id);
        setOneByOneResults((prev) => ({
          ...prev,
          [connection.id]: { state: "testing", error: null },
        }));

        try {
          const res = await fetch(`/api/providers/${connection.id}/test`, { method: "POST" });
          const data = await res.json();
          const valid = !!data.valid;

          if (valid) {
            passed += 1;
          } else {
            failed += 1;
          }

          setOneByOneResults((prev) => ({
            ...prev,
            [connection.id]: {
              state: valid ? "success" : "failed",
              error: valid ? null : (data.error || null),
            },
          }));
        } catch (error) {
          failed += 1;
          setOneByOneResults((prev) => ({
            ...prev,
            [connection.id]: {
              state: "failed",
              error: error.message || "Test failed",
            },
          }));
        }

        setOneByOneSummary({
          total: connections.length,
          completed: index + 1,
          passed,
          failed,
          stopped: false,
        });

        if (index < connections.length - 1) {
          await sleep(ONE_BY_ONE_DELAY_MS);
        }
      }
    } finally {
      setOneByOneCurrentConnectionId(null);
      setOneByOneRunning(false);
      setOneByOneStopping(false);
      stopOneByOneRef.current = false;
      await fetchConnections().catch(() => {});
    }
  };

  const handleStopOneByOneTest = () => {
    if (!oneByOneRunning) return;
    stopOneByOneRef.current = true;
    setOneByOneStopping(true);
  };

  const handleDelete = async (id) => {
    setConfirmState({
      title: "Delete Connection",
      subtitle: "This action cannot be undone",
      message: "Delete this connection? Its API key, proxy settings and model locks are removed with it.",
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch(`/api/providers/${id}`, { method: "DELETE" });
          if (res.ok) {
            setConnections(prev => prev.filter(c => c.id !== id));
          }
        } catch (error) {
          console.log("Error deleting connection:", error);
        }
      }
    });
  };

  const handleBulkDelete = () => {
    const count = selectedConnectionIds.length;
    if (count === 0) return;
    setConfirmState({
      title: `Delete ${count} Connection${count > 1 ? "s" : ""}`,
      subtitle: "This action cannot be undone",
      message: `Delete ${count} connection${count > 1 ? "s" : ""}? Their API keys and proxy settings are removed with them.`,
      onConfirm: async () => {
        setConfirmState(null);
        let failed = 0;
        const idsToDelete = [...selectedConnectionIds];
        for (const id of idsToDelete) {
          try {
            const res = await fetch(`/api/providers/${id}`, { method: "DELETE" });
            if (!res.ok) failed += 1;
          } catch (error) {
            console.log("Error deleting connection:", error);
            failed += 1;
          }
        }
        setConnections(prev => prev.filter(c => !idsToDelete.includes(c.id)));
        setSelectedConnectionIds([]);
        if (failed > 0) alert(`Deleted ${idsToDelete.length - failed} connection(s), ${failed} failed.`);
      }
    });
  };

  // Clear every connection of this provider in one confirmed action
  const handleClearAllConnections = () => {
    if (connections.length === 0) return;
    const count = connections.length;
    setConfirmState({
      title: `Delete all ${count} connection${count > 1 ? "s" : ""}`,
      subtitle: "This action cannot be undone",
      message: `Remove every credential under this provider? Their API keys and proxy settings are removed with them.`,
      onConfirm: async () => {
        setConfirmState(null);
        let failed = 0;
        for (const conn of [...connections]) {
          try {
            const res = await fetch(`/api/providers/${conn.id}`, { method: "DELETE" });
            if (!res.ok) failed += 1;
          } catch (error) {
            console.log("Error deleting connection:", error);
            failed += 1;
          }
        }
        await fetchConnections();
        setSelectedConnectionIds([]);
        if (failed > 0) alert(`Deleted ${count - failed} connection(s), ${failed} failed.`);
      }
    });
  };

  const handleOAuthSuccess = () => {
    fetchConnections();
    setShowOAuthModal(false);
  };

  const handleIFlowCookieSuccess = () => {
    fetchConnections();
    setShowIFlowCookieModal(false);
  };

  const handleSaveApiKey = async (formData) => {
    setAddConnectionError("");
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId, ...formData }),
      });

      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (res.ok) {
        await fetchConnections();
        setShowAddApiKeyModal(false);
        return;
      }

      setAddConnectionError(translate(data?.error || "Failed to save connection"));
    } catch (error) {
      console.log("Error saving connection:", error);
      setAddConnectionError(translate("Failed to save connection"));
    }
  };

  const handleUpdateConnection = async (formData) => {
    try {
      const res = await fetch(`/api/providers/${selectedConnection.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      if (res.ok) {
        await fetchConnections();
        setShowEditModal(false);
      }
    } catch (error) {
      console.log("Error updating connection:", error);
    }
  };

  const handleUpdateConnectionStatus = async (id, isActive) => {
    try {
      const res = await fetch(`/api/providers/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      if (res.ok) {
        setConnections(prev => prev.map(c => c.id === id ? { ...c, isActive } : c));
      }
    } catch (error) {
      console.log("Error updating connection status:", error);
    }
  };

  const handleSwapPriority = async (index1, index2) => {
    // Optimistic update state
    const newConnections = [...connections];
    [newConnections[index1], newConnections[index2]] = [newConnections[index2], newConnections[index1]];
    setConnections(newConnections);

    try {
      await Promise.all([
        fetch(`/api/providers/${newConnections[index1].id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ priority: index1 }),
        }),
        fetch(`/api/providers/${newConnections[index2].id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ priority: index2 }),
        }),
      ]);
    } catch (error) {
      console.log("Error swapping priority:", error);
      await fetchConnections();
    }
  };

  const allSelected = connections.length > 0 && selectedConnectionIds.length === connections.length;

  const toggleSelectConnection = (connectionId) => {
    setSelectedConnectionIds((prev) => (
      prev.includes(connectionId)
        ? prev.filter((id) => id !== connectionId)
        : [...prev, connectionId]
    ));
  };

  const toggleSelectAllConnections = () => {
    if (allSelected) {
      setSelectedConnectionIds([]);
      return;
    }
    setSelectedConnectionIds(connections.map((conn) => conn.id));
  };

  useEffect(() => {
    setSelectedConnectionIds((prev) => prev.filter((id) => connections.some((conn) => conn.id === id)));
  }, [connections]);

  const closeBulkProxyModal = () => {
    if (bulkUpdatingProxy) return;
    setShowBulkProxyModal(false);
  };

  const applyProxyAssignments = async (assignments) => {
    setBulkUpdatingProxy(true);
    try {
      let failed = 0;
      for (const { connectionId, proxyPoolId } of assignments) {
        try {
          const res = await fetch(`/api/providers/${connectionId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ proxyPoolId }),
          });
          if (!res.ok) failed += 1;
        } catch (e) {
          console.log("Error applying proxy for", connectionId, e);
          failed += 1;
        }
      }
      if (failed > 0) alert(`Updated with ${failed} failed request(s).`);
      await fetchConnections();
      setShowBulkProxyModal(false);
    } finally {
      setBulkUpdatingProxy(false);
    }
  };

  const handleApplySinglePool = (proxyPoolId) => {
    const targets = connections.map((c) => ({ connectionId: c.id, proxyPoolId }));
    return applyProxyAssignments(targets);
  };

  const handleApplyOneToOne = () => {
    const activePools = proxyPools.filter((p) => p.isActive === true);
    if (activePools.length === 0) {
      alert("No active proxy pools available.");
      return;
    }
    const targets = connections.map((c, i) => ({
      connectionId: c.id,
      proxyPoolId: activePools[i % activePools.length].id,
    }));
    return applyProxyAssignments(targets);
  };


  const isSelected = (connectionId) => selectedConnectionIds.includes(connectionId);

  const connectionMatchesFilter = (conn) => {
    const query = connectionQuery.trim().toLowerCase();
    const searchText = `${conn.name || ""} ${conn.email || ""} ${conn.authType || ""}`.toLowerCase();
    if (query && !searchText.includes(query)) return false;
    const status = conn.isActive === false ? "disabled" : (conn.testStatus || "");
    if (connectionFilter === "healthy") return conn.isActive !== false && ["active", "success", "ok"].includes(status);
    if (connectionFilter === "issues") return conn.isActive === false || ["error", "expired", "unavailable"].includes(status);
    return true;
  };

  const connectionsList = (
    <div className="pa-conn-list">
      {connections
        .map((conn, index) => ({ conn, index }))
        .filter(({ conn }) => connectionMatchesFilter(conn))
        .map(({ conn, index }) => (
          <div key={conn.id} className="flex min-w-0 items-stretch">
            <div className="flex shrink-0 items-center pl-1 sm:pl-2">
              <input
                type="checkbox"
                checked={isSelected(conn.id)}
                onChange={() => toggleSelectConnection(conn.id)}
                className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
              />
            </div>
            <div className="flex-1 min-w-0">
              <ConnectionRow
                connection={conn}
                proxyPools={proxyPools}
                isOAuth={isOAuth}
                isFirst={index === 0}
                isLast={index === connections.length - 1}
                onMoveUp={() => handleSwapPriority(index, index - 1)}
                onMoveDown={() => handleSwapPriority(index, index + 1)}
                onToggleActive={(isActive) => handleUpdateConnectionStatus(conn.id, isActive)}
                autoPing={AUTO_PING_SETTINGS_KEYS[providerId] && conn.authType === "oauth" ? {
                  isActive: autoPing.connections[conn.id] === true || autoPing.schedules?.[conn.id]?.enabled === true,
                  reactiveOn: autoPing.connections[conn.id] === true,
                  provider: providerId,
                  scheduleOn: autoPing.schedules?.[conn.id]?.enabled === true,
                  scheduleSummary: getScheduleSlotLabels(autoPing.schedules?.[conn.id]).join(" / "),
                  onConfigure: () => setScheduleConnection(conn),
                } : null}
                onUpdateProxy={async (proxyPoolId) => {
                  try {
                    const res = await fetch(`/api/providers/${conn.id}`, {
                      method: "PUT",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ proxyPoolId: proxyPoolId || null }),
                    });
                    if (res.ok) {
                      setConnections(prev => prev.map(c =>
                        c.id === conn.id
                          ? { ...c, providerSpecificData: { ...c.providerSpecificData, proxyPoolId: proxyPoolId || null } }
                          : c
                      ));
                    }
                  } catch (error) {
                    console.log("Error updating proxy:", error);
                  }
                }}
                onEdit={() => {
                  setSelectedConnection(conn);
                  setShowEditModal(true);
                }}
                onDelete={() => handleDelete(conn.id)}
                oneByOneStatus={oneByOneResults[conn.id] || null}
              />
            </div>
          </div>
        ))}
    </div>
  );

  const activePools = proxyPools.filter((p) => p.isActive === true);

  const bulkProxyOptions = [
    {
      value: "__rotate__",
      label:
        activePools.length > 0
          ? translate(`One-to-one rotate across ${activePools.length} active pools`)
          : translate("One-to-one rotate (no active pools)"),
    },
    { value: "__none__", label: translate("None - unbind all connections") },
    ...proxyPools.map((pool) => ({
      value: pool.id,
      label:
        pool.isActive === true
          ? `${pool.name} - ${pool.proxyUrl || translate("active")}`
          : `${pool.name} - ${translate("inactive")}`,
    })),
  ];

  const applyBulkProxyChoice = () => {
    if (bulkProxyChoice === "__rotate__") return handleApplyOneToOne();
    if (bulkProxyChoice === "__none__") return handleApplySinglePool(null);
    return handleApplySinglePool(bulkProxyChoice);
  };

  const bulkActionModal = (
    <Modal
      isOpen={showBulkProxyModal}
      onClose={closeBulkProxyModal}
      title={translate("Apply Proxy")}
      subtitle={translate(`Apply proxy to ${connections.length} connections`)}
      icon="lan"
      className="pa-w-460"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={closeBulkProxyModal} disabled={bulkUpdatingProxy}>
            {translate("Cancel")}
          </Button>
          <Button
            size="sm"
            onClick={applyBulkProxyChoice}
            disabled={bulkUpdatingProxy || (bulkProxyChoice === "__rotate__" && activePools.length === 0)}
          >
            {bulkUpdatingProxy
              ? translate("Applying...")
              : translate(`Apply to ${connections.length} connections`)}
          </Button>
        </>
      }
    >
      <div className="pa-form-grid">
        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Proxy pool")}</span>
          <select
            className="pa-select"
            value={bulkProxyChoice}
            onChange={(e) => setBulkProxyChoice(e.target.value)}
            disabled={bulkUpdatingProxy}
          >
            {bulkProxyOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <span className="pa-hint">
            {translate("Overrides each connection's own proxy settings. Other providers are not affected.")}
          </span>
        </div>
        <div className="pa-callout pa-full">
          <span className="material-symbols-outlined">info</span>
          <span className="pa-callout-desc">
            {translate("Rotate assigns one active pool per connection in order; picking a single pool points every connection at it.")}
          </span>
        </div>
      </div>
    </Modal>
  );

  const handleTestModel = async (modelId) => {
    if (testingModelIds.has(modelId)) return;
    setTestingModelIds((prev) => new Set(prev).add(modelId));
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerStorageAlias}/${modelId}` }),
      });
      const data = await res.json();
      setModelTestResults((prev) => ({ ...prev, [modelId]: data.ok ? "ok" : "error" }));
      const error = String(data.error || "Model not reachable");
      const missingCredentials = error.match(/^(HTTP \d+:\s*)No active credentials for provider:\s*(.+)$/i);
      const localizedError = missingCredentials
        ? `${missingCredentials[1]}${translate("No active credentials for provider")}: ${missingCredentials[2]}`
        : translate(error);
      setModelsTestError(
        data.ok ? "" : localizedError,
      );
    } catch {
      setModelTestResults((prev) => ({ ...prev, [modelId]: "error" }));
      setModelsTestError(translate("Network error"));
    } finally {
      setTestingModelIds((prev) => { const n = new Set(prev); n.delete(modelId); return n; });
    }
  };

  const renderModelsSection = () => {
    if (isCompatible) {
      return (
        <CompatibleModelsSection
          providerStorageAlias={providerStorageAlias}
          providerDisplayAlias={providerDisplayAlias}
          modelAliases={modelAliases}
          customModels={customModels}
          copied={copied}
          onCopy={copy}
          onSetAlias={handleSetAlias}
          onDeleteAlias={handleDeleteAlias}
          onAddCustomModel={(modelId) => handleAddCustomModel(modelId, "llm", providerStorageAlias)}
          onDeleteCustomModel={(modelId) => handleDeleteCustomModel(modelId, "llm", providerStorageAlias)}
          connections={connections}
          isAnthropic={isAnthropicCompatible}
        />
      );
    }
    // Combine hardcoded models with Kilo free models (deduplicated)
    // 语言模型视图只列出 llm 模型，其余服务类型在详情页各自的分段里展示
    const allModels = allLlmModels;
    const disabledSet = new Set(disabledModelIds);
    const normalizedQuery = modelQuery.trim().toLowerCase();
    const matchesQuery = (id, name) =>
      !normalizedQuery || String(id).toLowerCase().includes(normalizedQuery) || String(name || "").toLowerCase().includes(normalizedQuery);
    const displayModels = allModels.filter((m) => !disabledSet.has(m.id) && matchesQuery(m.id, m.name));
    const disabledDisplayModels = allModels.filter((m) => disabledSet.has(m.id) && matchesQuery(m.id, m.name));
    const customTypes = !serviceKinds.includes("stt") ? ["llm", "stt"] : null;
    const customModelRows = getProviderCustomModelRows({
      customModels,
      modelAliases,
      providerAlias: providerStorageAlias,
      builtInModels: models,
      type: "llm",
      types: customTypes,
    }).filter((model) => matchesQuery(model.id, model.name));

    return (
      <>
      <div className="pa-model-grid">
        {/* Custom models first */}
        {customModelRows.map((model) => {
          const mergedCaps = { ...getCaps(`${providerId}/${model.id}`), ...(model.caps || {}) };
          return (
          <ModelRow
            key={`${model.source}-${model.type || "llm"}-${model.fullModel}`}
            model={{ id: model.id, name: model.name, type: model.type }}
            fullModel={`${providerDisplayAlias}/${model.id}`}
            alias={model.alias}
            copied={copied}
            onCopy={copy}
            onSetAlias={() => {}}
            onDeleteAlias={() => {
              if (model.source === "custom") {
                handleDeleteCustomModel(model.id, model.type || "llm", providerStorageAlias);
              } else {
                handleDeleteAlias(model.alias);
              }
            }}
            onEditCaps={() => setEditingModel({
              id: model.id,
              name: model.name,
              type: model.type || "llm",
              previousType: model.type || "llm",
              caps: mergedCaps,
              storedCaps: model.caps || null,
              transport: model.transport || "",
              isBuiltIn: false,
            })}
            testStatus={modelTestResults[model.id]}
            onTest={connections.length > 0 || isFreeNoAuth ? () => handleTestModel(model.id) : undefined}
            isTesting={testingModelIds.has(model.id)}
            isCustom
            isFree={false}
            caps={mergedCaps}
            thinkingSuffix={resolveThinkingSuffix(model.id)}
          />
          );
        })}

        {displayModels.map((model) => {
          const fullModel = `${providerStorageAlias}/${model.id}`;
          const oldFormatModel = `${providerId}/${model.id}`;
          const existingAlias = Object.entries(modelAliases).find(
            ([, m]) => m === fullModel || m === oldFormatModel
          )?.[0];
          const overrideCaps =
            capsOverrides[`${providerStorageAlias}|${model.id}`]
            || capsOverrides[`${providerId}|${model.id}`]
            || null;
          const sttRecord = customModels.find(
            (entry) => entry.providerAlias === providerStorageAlias && entry.id === model.id && (entry.kind || entry.type) === "stt"
          );
          const mergedCaps = { ...getCaps(`${providerId}/${model.id}`), ...(overrideCaps || {}) };
          return (
            <ModelRow
              key={model.id}
              model={{ ...model, ...(sttRecord ? { type: "stt" } : {}) }}
              fullModel={`${providerDisplayAlias}/${model.id}`}
              alias={existingAlias}
              copied={copied}
              onCopy={copy}
              onSetAlias={(alias) => handleSetAlias(model.id, alias, providerStorageAlias)}
              onDeleteAlias={() => handleDeleteAlias(existingAlias)}
              testStatus={modelTestResults[model.id]}
              onTest={connections.length > 0 || isFreeNoAuth ? () => handleTestModel(model.id) : undefined}
              isTesting={testingModelIds.has(model.id)}
              isFree={model.isFree}
              onDisable={() => handleDisableModel(model.id)}
              onDelete={() => handleDeleteBuiltInModel(model.id)}
              onEditCaps={() => setEditingModel({
                id: model.id,
                name: model.name,
                type: sttRecord ? "stt" : "llm",
                previousType: sttRecord ? "stt" : "llm",
                caps: mergedCaps,
                storedCaps: overrideCaps,
                transport: sttRecord?.transport || "",
                isBuiltIn: true,
              })}
              caps={mergedCaps}
              thinkingSuffix={resolveThinkingSuffix(model.id)}
            />
          );
        })}

        {/* Add model button — inline, same style as model chips */}
        <button
          onClick={() => setShowAddCustomModel(true)}
          className="pa-add-model"
        >
          <span className="material-symbols-outlined">add</span>
          {translate("Add Model")}
        </button>
      </div>

      <div className="pa-model-extra-row">
        {/* Suggested models from provider API — show only models not yet added */}
        {suggestedModels.length > 0 && (() => {
          const addedFullModels = new Set([
            ...Object.values(modelAliases),
            ...customModelRows.map((model) => model.fullModel),
          ]);
          const hardcodedIds = new Set(models.map((m) => m.id));
          const notAdded = suggestedModels.filter(
            (m) => !addedFullModels.has(`${providerStorageAlias}/${m.id}`) && !hardcodedIds.has(m.id)
          );
          if (notAdded.length === 0) return null;
          return (
            <div className="pa-model-extra">
              <p className="pa-model-extra-label">{translate("Suggested free models (≥200k context)")}</p>
              <div className="pa-model-extra-chips">
                {notAdded.map((m) => (
                  <button
                    key={m.id}
                    onClick={async () => {
                      await handleAddCustomModel(m.id, "llm", providerStorageAlias);
                    }}
                    className="pa-suggest-chip"
                    title={translate(`${m.name} · ${(m.contextLength / 1000).toFixed(0)}k ctx`)}
                  >
                    <span className="material-symbols-outlined">add</span>
                    {m.id.split("/").pop()}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}

        {/* Disabled models — restorable or permanently deletable */}
        {disabledDisplayModels.length > 0 && (
          <div className="pa-model-extra">
            <p className="pa-model-extra-label">{translate("Disabled models (")}{disabledDisplayModels.length})</p>
            <div className="pa-model-extra-chips">
              {disabledDisplayModels.map((m) => (
                <div key={m.id} className="pa-disabled-chip">
                  <button
                    type="button"
                    onClick={() => handleEnableModel(m.id)}
                    className="pa-disabled-chip-restore"
                    title={translate("Restore model")}
                  >
                    <span className="material-symbols-outlined">add</span>
                    {m.id}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteBuiltInModel(m.id)}
                    className="pa-disabled-chip-del"
                    title={translate("Delete this model")}
                  >
                    <span className="material-symbols-outlined">close</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      </>
    );
  };

  // Header status shares the same resolution as the provider list
  const headerStats = useMemo(
    () =>
      computeProviderStats(connections, providerId, [
        "oauth",
        "apikey",
        "api_key",
        "free",
        "cookie",
      ]),
    [connections, providerId],
  );

  // Aurora workbench layout: connections / models / settings tabs
  const [activeTab, setActiveTab] = useState("connections");
  const enabledConnectionCount = connections.filter((c) => c.isActive !== false).length;
  const customLlmCount = customModels.filter(
    (entry) => entry.providerAlias === providerStorageAlias && (entry.kind || entry.type || "llm") === "llm",
  ).length;
  const allLlmModels = [
    ...models,
    ...kiloFreeModels.filter((fm) => !models.some((m) => m.id === fm.id)),
  ].filter((m) => { const k = getModelKind(m); return !k || k === "llm"; });
  const enabledModelCount = allLlmModels.filter((m) => !disabledModelIds.includes(m.id)).length;
  const builtInCustomRows = !isCompatible
    ? getProviderCustomModelRows({
        customModels,
        modelAliases,
        providerAlias: providerStorageAlias,
        builtInModels: models,
        type: "llm",
        types: !serviceKinds.includes("stt") ? ["llm", "stt"] : null,
      })
    : [];
  const totalBuiltInModelCount = allLlmModels.length + builtInCustomRows.length;
  // Compatible providers have no static catalog — the models tab lists exactly
  // these rows (custom + alias-derived), so count from the same source
  const compatibleModelRows = isCompatible
    ? getProviderCustomModelRows({
        customModels,
        modelAliases,
        providerAlias: providerStorageAlias,
        type: "llm",
      })
    : [];
  const availableModelCount = isCompatible ? compatibleModelRows.length : (enabledModelCount + builtInCustomRows.length);
  const modelsFetchCapability = !isCompatible
    ? getBuiltInModelsFetchCapability(providerId, providerInfo)
    : null;
  const canFetchBuiltInModels = Boolean(
    modelsFetchCapability?.supported
    && (modelsFetchCapability.supportsPublic || connections.some((conn) => conn.isActive !== false)),
  );
  const existingBuiltInModelIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of models) {
      if (m?.id) ids.add(m.id);
    }
    for (const m of kiloFreeModels) {
      if (m?.id) ids.add(m.id);
    }
    for (const entry of customModels) {
      if (entry?.id && entry.providerAlias === providerStorageAlias) {
        ids.add(entry.id);
      }
    }
    const prefix = `${providerStorageAlias}/`;
    for (const fullModel of Object.values(modelAliases || {})) {
      if (typeof fullModel === "string" && fullModel.startsWith(prefix)) {
        const id = fullModel.slice(prefix.length);
        if (id) ids.add(id);
      }
    }
    return Array.from(ids);
  }, [models, kiloFreeModels, customModels, modelAliases, providerStorageAlias]);
  // CustomConfigCard renders null for compatible providers (no registry
  // headers, no overrides), so hide the settings tab in that case
  const hasSettingsTab = !isCompatible;
  // Auto ping is persisted only for providers listed in AUTO_PING_SETTINGS_KEYS
  const autoPingSupported = !!AUTO_PING_SETTINGS_KEYS[providerId];

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  if (!providerInfo) {
    return (
      <div className="text-center py-20">
        <p className="pa-empty-desc">{translate("Provider not found")}</p>
        <Link to="/dashboard/providers" className="text-primary mt-4 inline-block">
          {translate("Back to Providers")}
        </Link>
      </div>
    );
  }

  const {
    tone: statusTone,
    label: statusLabel,
  } = resolveProviderStatus(headerStats, !!providerInfo.noAuth);

  // Determine icon path: OpenAI Compatible providers use specialized icons
  const getHeaderIconPath = () => {
    if (isOpenAICompatible && providerInfo.apiType) {
      return providerInfo.apiType === "responses" ? "/providers/oai-r.png" : "/providers/oai-cc.png";
    }
    if (isAnthropicCompatible) {
      return "/providers/anthropic-m.png";
    }
    return getProviderIconSrc(providerInfo.id);
  };

  return (
    <div className="provider-aurora">
    <div className="pa-page">
      {/* ============ Hero ============ */}
      <div className="min-w-0">
        <Link
          to="/dashboard/providers"
          className="pa-back"
        >
          <span className="material-symbols-outlined text-[15px]">arrow_back</span>
          {translate("Back to Providers")}
        </Link>
        <section className="pa-hero">
          <div
            className="pa-logo"
            style={{ borderColor: `${providerInfo.color}30` }}
          >
            {headerImgError || !getHeaderIconPath() ? (
              <span className="text-lg font-extrabold tracking-tight" style={{ color: providerInfo.color }}>
                {providerInfo.textIcon || providerInfo.id.slice(0, 2).toUpperCase()}
              </span>
            ) : (
              <img
                src={getHeaderIconPath()}
                alt={providerInfo.name}
                width={40}
                height={40}
                className="max-h-10 max-w-10 rounded-lg object-contain"
                sizes="40px"
                onError={() => {
                  markProviderIconMissing(providerInfo.id);
                  setHeaderImgError(true);
                }}
                loading="lazy"
                decoding="async"
              />
            )}
          </div>
          <div className="pa-hero-main">
            <div className="pa-title-row">
              <h1 className="pa-title">
                {providerInfo.name}
              </h1>
              <span
                className={cn("pa-pill", statusTone === "danger" && "is-danger", statusTone === "muted" && "is-muted")}
                title={headerStats.errorCode ? `${translate("Error")}: ${headerStats.errorCode}` : undefined}
              >
                {statusLabel}
              </span>
              {isAnthropicCompatible ? (
                <span className="pa-tag">{translate("Anthropic compatible")}</span>
              ) : isOpenAICompatible ? (
                <span className="pa-tag">{translate("OpenAI compatible")}</span>
              ) : (
                <span className="pa-tag-sm">{isOAuth ? translate("OAuth") : translate("API Key")}</span>
              )}
            </div>
            <div className="pa-hero-meta">
              <span>{translate(`${connections.length} connections`)}</span>
              <span className="pa-dot-sep" />
              {providerStrategy === "round-robin" && (
                <>
                  <span>{translate("Round Robin")} · {translate("Sticky")} {providerStickyLimit}</span>
                  <span className="pa-dot-sep" />
                </>
              )}
              {(providerInfo.notice?.apiKeyUrl || providerInfo.notice?.signupUrl || providerInfo.website) && (
                <a
                  href={providerInfo.notice?.apiKeyUrl || providerInfo.notice?.signupUrl || providerInfo.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  {providerInfo.notice?.apiKeyUrl ? translate("Get API Key") : translate("Sign up / Learn more")}
                  <span className="material-symbols-outlined text-[13px]">open_in_new</span>
                </a>
              )}
            </div>
          </div>
          <div className="pa-hero-actions">
            {connections.length > 0 && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={oneByOneRunning ? "progress_activity" : "sync"}
                  onClick={handleRunOneByOneTest}
                  disabled={oneByOneRunning}
                  className={cn("pa-btn", oneByOneRunning && "[&_.material-symbols-outlined]:animate-spin")}
                >
                  {oneByOneRunning ? `${oneByOneSummary?.completed ?? 0}/${oneByOneSummary?.total ?? connections.length}` : translate("Test All")}
                </Button>
                {oneByOneRunning && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="stop"
                    onClick={handleStopOneByOneTest}
                    disabled={oneByOneStopping}
                    className="pa-btn"
                  >
                    {oneByOneStopping ? translate("Stopping...") : translate("Stop")}
                  </Button>
                )}
              </>
            )}
            {hasDualAuthModes && (
              <Button size="sm" variant="secondary" icon="lock" onClick={triggerOAuthConnection} className="pa-btn">
                {translate("OAuth Login")}
              </Button>
            )}
            {!isFreeNoAuth && (
              <Button size="sm" icon="add" onClick={triggerAddConnection} className="pa-btn pa-btn-primary">
                {supportsApiKeyAuth || isCompatible
                  ? translate("Add API Key")
                  : isOAuth
                    ? oauthConnectionLabel
                    : translate("Add Connection")}
              </Button>
            )}
          </div>
        </section>
      </div>

      {/* ============ Stats strip ============ */}
      <section className="pa-stats">
        <div className="pa-stat">
          <div className="pa-stat-label">{translate("Connection health")}</div>
          <div className="pa-stat-value">
            {headerStats.connected}
            <small className="ml-1">/ {headerStats.total}</small>
          </div>
          <div className={cn("pa-stat-foot", headerStats.error > 0 ? "is-warn" : "is-good")}>
            {headerStats.error > 0
              ? translate(`${headerStats.error} connections in error`)
              : translate("all connections healthy")}
            {headerStats.errorTime ? ` · ${headerStats.errorTime}` : ""}
          </div>
          <svg className="pa-spark" viewBox="0 0 92 30" fill="none" aria-hidden>
            <polyline points="0,24 12,21 23,22 34,15 46,17 57,10 68,12 80,6 92,8" stroke="#2dd4bf" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.8" />
          </svg>
        </div>
        <div className="pa-stat">
          <div className="pa-stat-label">{translate("Enabled connections")}</div>
          <div className="pa-stat-value">
            {enabledConnectionCount}
            <small className="ml-1">/ {connections.length}</small>
          </div>
          <div className="pa-stat-foot">
            {headerStats.allDisabled
              ? translate("All connections are disabled")
              : translate("disabled connections are skipped")}
          </div>
          <svg className="pa-spark" viewBox="0 0 92 30" fill="none" aria-hidden>
            <polyline points="0,20 12,18 23,19 34,13 46,14 57,9 68,11 80,5 92,6" stroke="#38bdf8" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.75" />
          </svg>
        </div>
        <div className="pa-stat">
          <div className="pa-stat-label">{translate("Available models")}</div>
          <div className="pa-stat-value">
            {availableModelCount}
            {!isCompatible && <small className="ml-1">/ {totalBuiltInModelCount}</small>}
          </div>
          <div className="pa-stat-foot">
            {isCompatible
              ? translate(`${customLlmCount} custom models`)
              : disabledModelIds.length > 0
                ? translate(`${disabledModelIds.length} models disabled`)
                : translate("all models enabled")}
          </div>
          <svg className="pa-spark" viewBox="0 0 92 30" fill="none" aria-hidden>
            <polyline points="0,22 12,20 23,16 34,18 46,11 57,13 68,7 80,9 92,4" stroke="#a78bfa" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.7" />
          </svg>
        </div>
        <div className="pa-stat">
          <div className="pa-stat-label">{translate("Round Robin")}</div>
          <div className="pa-stat-value">
            {providerStrategy === "round-robin" ? translate("On") : translate("Off")}
          </div>
          <div className="pa-stat-foot">{translate("connection scheduling strategy")}</div>
          <svg className="pa-spark" viewBox="0 0 92 30" fill="none" aria-hidden>
            <polyline points="0,15 16,15 23,8 30,22 38,15 54,15 61,8 68,22 76,15 92,15" stroke="#fbbf24" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.65" />
          </svg>
        </div>
      </section>

      {providerInfo.deprecated && (
        <div className="pa-notice is-warning">
          <span className="material-symbols-outlined">warning</span>
          {/* Strip the leading ⚠️ — this banner already renders a material warning
              icon, and the emoji stays in RISK_NOTICE for the AG confirmation
              dialog, which has no icon of its own. */}
          <p>{providerInfo.deprecationNotice.replace(/^⚠️\s*/, "")}</p>
        </div>
      )}

      {providerInfo.notice?.text && !providerInfo.deprecated && (
        <div className="pa-notice">
          <span className="material-symbols-outlined">info</span>
          <p>{providerInfo.notice.text}</p>
          {providerInfo.notice.apiKeyUrl && (
            <a href={providerInfo.notice.apiKeyUrl} target="_blank" rel="noopener noreferrer" className="pa-notice-link">
              {translate("Get API Key")}
              <span className="material-symbols-outlined">arrow_forward</span>
            </a>
          )}
        </div>
      )}

      {/* ============ Workbench tabs ============ */}
      {showLlmSection && (
        <div className="pa-tabs" role="tablist" aria-label={translate("Provider sections")}>
          <DetailTab
            id="connections"
            icon="key"
            label={translate("Connections")}
            count={connections.length}
            active={activeTab === "connections"}
            onSelect={setActiveTab}
          />
          <DetailTab
            id="models"
            icon="layers"
            label={translate("Available Models")}
            count={availableModelCount}
            active={activeTab === "models"}
            onSelect={setActiveTab}
          />
          {hasSettingsTab && (
            <DetailTab
              id="settings"
              icon="tune"
              label={translate("Settings")}
              active={activeTab === "settings"}
              onSelect={setActiveTab}
            />
          )}
          <span className="pa-tab-spacer" />
          <span className="pa-tab-hint">{translate("All changes apply instantly")}</span>
        </div>
      )}

      {/* ============ Connections tab ============ */}
      {showLlmSection && activeTab === "connections" && (
      <div className="mt-4 flex flex-col gap-4">
      {isCompatible && providerNode && (
        <Card className="pa-card">
          <div className="pa-card-head">
            <div className="pa-card-heading">
              <h2 className="pa-card-title">
                {isAnthropicCompatible ? translate("Anthropic Compatible Details") : translate("OpenAI Compatible Details")}
              </h2>
              <p className="pa-card-sub pa-mono-break">
                {isAnthropicCompatible ? translate("Messages API") : (providerNode.apiType === "responses" ? translate("Responses API") : translate("Chat Completions"))} · {(providerNode.baseUrl || "").replace(/\/$/, "")}/
                {isAnthropicCompatible ? "messages" : (providerNode.apiType === "responses" ? "responses" : "chat/completions")}
              </p>
            </div>
            <div className="pa-card-actions">
              <Button
                size="sm"
                variant="secondary"
                icon="edit"
                onClick={() => setShowEditNodeModal(true)}
              >
                {translate("Edit")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon="delete"
                onClick={async () => {
                  setConfirmState({
                    title: "Delete Compatible Node",
                    message: `Delete this ${isAnthropicCompatible ? "Anthropic" : "OpenAI"} Compatible node?`,
                    onConfirm: async () => {
                      setConfirmState(null);
                      try {
                        const res = await fetch(`/api/provider-nodes/${providerId}`, { method: "DELETE" });
                        if (res.ok) {
                          navigate("/dashboard/providers");
                        }
                      } catch (error) {
                        console.log("Error deleting provider node:", error);
                      }
                    }
                  });
                }}
              >
                {translate("Delete")}
              </Button>
            </div>
          </div>
          <div className="pa-detail-list">
            <div className="pa-detail-row">
              <span>{translate("Endpoint")}</span>
              <strong className="pa-mono-break">{(providerNode.baseUrl || "").replace(/\/$/, "")}</strong>
            </div>
            <div className="pa-detail-row">
              <span>{translate("Request shape")}</span>
              <strong>
                {isAnthropicCompatible ? translate("Messages API") : (providerNode.apiType === "responses" ? translate("Responses API") : translate("Chat Completions"))}
              </strong>
            </div>
            <div className="pa-detail-row">
              <span>{translate("Connections")}</span>
              <strong>{connections.length}</strong>
            </div>
          </div>
        </Card>
      )}

      {/* Connections */}
      {isFreeNoAuth ? (
        <NoAuthProxyCard providerId={providerId} />
      ) : (
        <Card className="pa-card">
          <div className="pa-card-head">
            <div>
              <h2 className="pa-card-title">{translate("Connections")}</h2>
              <p className="pa-card-sub">
                {connections.length} {translate("credentials")} · {enabledConnectionCount} {translate("enabled")}
              </p>
            </div>
            <div className="pa-card-actions">
              {connections.length > 0 && proxyPools.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon="lan"
                  onClick={() => setShowBulkProxyModal(true)}
                >
                  {translate("Apply Proxy")}
                </Button>
              )}
              {connections.length > 0 && (
                <>
                  {selectedConnectionIds.length > 0 && (
                    <Button
                      size="sm"
                      variant="danger"
                      icon="delete"
                      onClick={handleBulkDelete}
                    >
                      {translate("Delete Selected (")}{selectedConnectionIds.length})
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>

          {connections.length > 0 && (
            <div className="pa-toolbar">
              <div className="pa-search">
                <span className="material-symbols-outlined">search</span>
                <input
                  value={connectionQuery}
                  onChange={(e) => setConnectionQuery(e.target.value)}
                  placeholder={translate("Search connections")}
                />
              </div>
              <div className="pa-filter-chips">
                {(["all", "healthy", "issues"] as const).map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    onClick={() => setConnectionFilter(filter)}
                    className={cn("pa-chip", connectionFilter === filter && "is-active")}
                  >
                    {filter === "all" ? translate("All") : filter === "healthy" ? translate("Healthy") : translate("Issues")}
                  </button>
                ))}
              </div>
              <div className="pa-toolbar-right">
                <label className="pa-check">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleSelectAllConnections}
                  />
                  {translate("Select all")}
                </label>
                <span className="pa-toolbar-sep" />
                {/* Round Robin lives in the toolbar so the card head stays a pure title row */}
                <span className="pa-switch-label">{translate("Round Robin")}</span>
                <Toggle
                  checked={providerStrategy === "round-robin"}
                  onChange={handleRoundRobinToggle}
                  size="sm"
                  aria-label={translate("Round Robin")}
                />
                {providerStrategy === "round-robin" && (
                  <label className="pa-inline-number">
                    <span>{translate("Sticky")}</span>
                    <input
                      type="number"
                      min={1}
                      value={providerStickyLimit}
                      onChange={(e) => handleStickyLimitChange(e.target.value)}
                      placeholder="1"
                    />
                  </label>
                )}
              </div>
            </div>
          )}

          {connections.length === 0 ? (
            <div className="pa-empty-state">
              <span className="pa-empty-ico">
                <span className="material-symbols-outlined">{isOAuth ? "lock" : "key"}</span>
              </span>
              <p className="pa-empty-title">{translate("No connections yet")}</p>
              <p className="pa-empty-desc">
                {hasDualAuthModes
                  ? translate(`Choose ${oauthConnectionLabel} or ${apiKeyConnectionLabel}.`)
                  : translate("Add your first credential to start routing traffic through this provider.")}
              </p>
              <div className="pa-empty-actions">
                {hasDualAuthModes ? (
                  <>
                    <Button size="sm" icon="lock" variant="secondary" onClick={triggerOAuthConnection}>
                      {oauthConnectionLabel}
                    </Button>
                    <Button size="sm" icon="key" onClick={triggerApiKeyConnection}>
                      {apiKeyConnectionLabel}
                    </Button>
                  </>
                ) : (
                  <>
                    {!isCompatible && providerId === "iflow" && (
                      <Button size="sm" icon="cookie" variant="secondary" onClick={() => setShowIFlowCookieModal(true)}>
                        {translate("Cookie")}
                      </Button>
                    )}
                    {providerId === "codex" && (
                      <Button size="sm" icon="playlist_add" variant="secondary" onClick={() => setShowBulkImportCodex(true)}>
                        {translate("Bulk Add")}
                      </Button>
                    )}
                    {providerId === "grok-cli" && (
                      <Button size="sm" icon="playlist_add" variant="secondary" onClick={() => setShowBulkImportGrokCli(true)}>
                        {translate("Bulk Add")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      icon="add"
                      onClick={triggerAddConnection}
                    >
                      {isCompatible ? translate("Add API Key") : (providerId === "iflow" ? translate("OAuth") : translate("Add Connection"))}
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              {oneByOneSummary && (
                <div className="pa-summary-bar">
                  <span className="pa-summary-item">{translate("Total")} <b>{oneByOneSummary.total}</b></span>
                  <span className="pa-summary-item">{translate("Completed")} <b>{oneByOneSummary.completed}</b></span>
                  <span className="pa-summary-item is-good">{translate("Passed")} <b>{oneByOneSummary.passed}</b></span>
                  <span className="pa-summary-item is-bad">{translate("Failed")} <b>{oneByOneSummary.failed}</b></span>
                  {oneByOneSummary.stopped && (
                    <span className="pa-summary-item is-warn">{translate("Stopped")}</span>
                  )}
                  {oneByOneRunning && oneByOneCurrentConnectionId && (
                    <span className="pa-summary-item is-live">{translate("Running")} <b>{connections.find((conn) => conn.id === oneByOneCurrentConnectionId)?.name || oneByOneCurrentConnectionId}</b></span>
                  )}
                </div>
              )}
              {connectionsList}
              {!isCompatible && (
                <div className="pa-add-row">
                  {providerId === "iflow" && (
                    <button
                      type="button"
                      className="pa-add-link"
                      onClick={() => setShowIFlowCookieModal(true)}
                      title={translate("Add connection using browser cookie")}
                    >
                      <span className="material-symbols-outlined">add</span>
                      {translate("Cookie")}
                    </button>
                  )}
                  {providerId === "codex" && (
                    <button
                      type="button"
                      className="pa-add-link"
                      onClick={() => setShowBulkImportCodex(true)}
                      title={translate("Bulk import codex accounts from JSON")}
                    >
                      <span className="material-symbols-outlined">add</span>
                      {translate("Bulk Add")}
                    </button>
                  )}
                  {providerId === "grok-cli" && (
                    <button
                      type="button"
                      className="pa-add-link"
                      onClick={() => setShowBulkImportGrokCli(true)}
                      title={translate("Bulk import Grok CLI accounts from JSON")}
                    >
                      <span className="material-symbols-outlined">add</span>
                      {translate("Bulk Add")}
                    </button>
                  )}
                  {hasDualAuthModes ? (
                    <>
                      <button
                        type="button"
                        className="pa-add-link"
                        onClick={triggerOAuthConnection}
                      >
                        <span className="material-symbols-outlined">add</span>
                        {oauthConnectionLabel}
                      </button>
                      <span className="pa-add-sep" />
                      <button
                        type="button"
                        className="pa-add-link is-primary"
                        onClick={triggerApiKeyConnection}
                      >
                        <span className="material-symbols-outlined">key</span>
                        {apiKeyConnectionLabel}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="pa-add-link"
                      onClick={triggerAddConnection}
                    >
                      <span className="material-symbols-outlined">add</span>
                      {translate("Add another connection")}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </Card>
      )}
      </div>
      )}

      {/* ============ Models tab ============ */}
      {showLlmSection && activeTab === "models" && (
      <Card className="pa-card mt-4">
        <div className="pa-card-head">
          <div>
            <h2 className="pa-card-title">{translate("Available Models")}</h2>
            <p className="pa-card-sub">{availableModelCount} {translate("models available")}</p>
          </div>
          <div className="pa-card-actions">
            <div className="pa-search pa-search-sm">
              <span className="material-symbols-outlined">search</span>
              <input
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
                placeholder={translate("Search models")}
              />
            </div>
            {providerThinkingLevels && (
              <select
                value={thinkingMode}
                onChange={(e) => handleThinkingModeChange(e.target.value)}
                title={translate("Appends (level) suffix to copied model names")}
                className="pa-select"
              >
                {providerThinkingLevels.map((opt) => (
                  <option key={opt} value={opt}>{translate(`Thinking: ${(opt as any).charAt(0).toUpperCase() + (opt as any).slice(1)}`)}</option>
                ))}
              </select>
            )}
          {!isCompatible && (() => {
            const allIds = allLlmModels.map((m) => m.id);
            const activeIds = allIds.filter((id) => !disabledModelIds.includes(id));
            return (
              <div className="flex gap-2">
                {modelsFetchCapability?.supported && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="cloud_download"
                    onClick={() => setShowFetchModelsModal(true)}
                    disabled={!canFetchBuiltInModels}
                    title={canFetchBuiltInModels
                      ? translate("Fetch latest models from provider")
                      : translate("Add an active connection to fetch latest models")}
                  >
                    {translate("Fetch Models")}
                  </Button>
                )}
                {disabledModelIds.length > 0 && (
                  <Button size="sm" variant="secondary" icon="restart_alt" onClick={handleEnableAll}>
                    {translate("Active All")}
                  </Button>
                )}
                {activeIds.length > 0 && (
                  <Button size="sm" variant="secondary" icon="block" onClick={() => handleDisableAll(activeIds)}>
                    {translate("Disable All")}
                  </Button>
                )}
              </div>
            );
          })()}
          </div>
        </div>
        {!!modelsTestError && (
          <div className="mb-3">
            <p className="pa-hint is-error">{modelsTestError}</p>
            {/RegionError|hosted in China|regionNotAllowed/i.test(modelsTestError) && (() => {
              const str = typeof modelsTestError === "string" ? modelsTestError : JSON.stringify(modelsTestError);
              const linkMatch = str.match(/https:\/\/opencode\.ai\/workspace\/[^\s"')]+/);
              const wrkMatch = str.match(/wrk_[0-9A-Za-z]+/);
              const targetUrl = linkMatch
                ? (linkMatch[0].endsWith("/go") ? linkMatch[0] : `${linkMatch[0]}/go`)
                : wrkMatch
                  ? `https://opencode.ai/workspace/${wrkMatch[0]}/go`
                  : "https://opencode.ai";

              return (
                <div className="mt-1.5">
                  <a href={targetUrl} target="_blank" rel="noreferrer" className="pa-notice-link">
                    <span>{translate("Allow China-hosted models")}</span>
                    <span className="material-symbols-outlined">open_in_new</span>
                  </a>
                </div>
              );
            })()}
          </div>
        )}
        {providerId === "zed" && !!liveModelsError && (
          <p className="pa-hint is-error" style={{ marginBottom: 12 }}>{liveModelsError}</p>
        )}
        {renderModelsSection()}
      </Card>
      )}

      {/* ============ Settings tab ============ */}
      {showLlmSection && hasSettingsTab && activeTab === "settings" && (
        <div className="pa-settings-grid">
          <div className="pa-stack">
            <CustomConfigCard providerId={providerId} />

            {/* Auto ping is only persisted for providers with a settings key */}
            <section className="pa-card">
              <div className="pa-card-head">
                <div className="pa-card-heading">
                  <h2 className="pa-card-title">{translate("Auto ping")}</h2>
                  <p className="pa-card-sub">{translate("Periodically probe each connection and demote the failing ones")}</p>
                </div>
                <div className="pa-card-head-right">
                  {autoPingSupported ? (
                    <Toggle
                      checked={autoPing.enabled === true}
                      onChange={(next) => saveAutoPing({ ...autoPing, enabled: next })}
                      size="sm"
                      aria-label={translate("Auto ping")}
                    />
                  ) : (
                    <span className="pa-tag-sm">{translate("Not available")}</span>
                  )}
                </div>
              </div>
              <div className="pa-setting-row">
                <div className="pa-setting-info">
                  <div className="pa-setting-title">{translate("Schedule")}</div>
                  <div className="pa-setting-desc">
                    {autoPingSupported
                      ? translate("Configured per connection from the connections tab")
                      : translate("This provider has no auto ping schedule key, so probing stays manual")}
                  </div>
                </div>
                <button
                  type="button"
                  className="pa-btn pa-btn-ghost"
                  onClick={() => setActiveTab("connections")}
                >
                  {translate("Open connections")}
                </button>
              </div>
            </section>

            <section className="pa-card pa-danger-zone">
              <div className="pa-card-head">
                <div className="pa-card-heading">
                  <h2 className="pa-card-title">{translate("Danger zone")}</h2>
                  <p className="pa-card-sub">{translate("These actions cannot be undone")}</p>
                </div>
              </div>
              <div className="pa-setting-row">
                <div className="pa-setting-info">
                  <div className="pa-setting-title">{translate("Clear all connections")}</div>
                  <div className="pa-setting-desc">{translate("Removes every credential stored for this provider")}</div>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  icon="delete_forever"
                  className="pa-btn-danger"
                  onClick={handleClearAllConnections}
                  disabled={connections.length === 0}
                >
                  {translate("Clear")}
                </Button>
              </div>
            </section>
          </div>

          <div className="pa-stack">
            {providerInfo.searchConfig && (
              <section className="pa-card">
                <div className="pa-card-head">
                  <div className="pa-card-heading">
                    <h2 className="pa-card-title">{translate("Web Search")}</h2>
                    <p className="pa-card-sub">{translate("Built-in search capability of this provider")}</p>
                  </div>
                  <span className="pa-tag-sm pa-tag-green">{translate("Enabled")}</span>
                </div>
                <div className="pa-setting-row">
                  <div className="pa-setting-info">
                    <div className="pa-setting-title">{translate("Endpoint")}</div>
                    <div className="pa-setting-desc">
                      {providerInfo.searchConfig.method || "POST"} · {providerInfo.searchConfig.authType || "apikey"}
                    </div>
                  </div>
                  <span className="pa-setting-value" title={providerInfo.searchConfig.baseUrl}>
                    {String(providerInfo.searchConfig.baseUrl || "").replace(/^https?:\/\//, "")}
                  </span>
                </div>
                <div className="pa-setting-row">
                  <div className="pa-setting-info">
                    <div className="pa-setting-title">{translate("Cost per query")}</div>
                    <div className="pa-setting-desc">{translate("Billed by the upstream provider")}</div>
                  </div>
                  <span className="pa-tag-sm">
                    {providerInfo.searchConfig.costPerQuery === 0
                      ? translate("Free")
                      : `$${providerInfo.searchConfig.costPerQuery}`}
                  </span>
                </div>
                <div className="pa-setting-row">
                  <div className="pa-setting-info">
                    <div className="pa-setting-title">{translate("Default max results")}</div>
                    <div className="pa-setting-desc">
                      {translate("Up to")} {providerInfo.searchConfig.maxMaxResults ?? "-"}
                    </div>
                  </div>
                  <span className="pa-setting-value">{providerInfo.searchConfig.defaultMaxResults ?? "-"}</span>
                </div>
              </section>
            )}

            <section className="pa-card">
              <div className="pa-card-head">
                <div className="pa-card-heading">
                  <h2 className="pa-card-title">{translate("Proxy pool")}</h2>
                  <p className="pa-card-sub">{translate("Apply one pool to every connection")}</p>
                </div>
              </div>
              <div className="pa-setting-row">
                <div className="pa-setting-info">
                  <div className="pa-setting-title">{translate("Pool")}</div>
                  <div className="pa-setting-desc">{translate("Current connections keep their own binding")}</div>
                </div>
                <select
                  value={defaultProxyPoolId}
                  onChange={(e) => setDefaultProxyPoolId(e.target.value)}
                  className="pa-setting-select"
                  style={{ width: 120 }}
                >
                  <option value="">{translate("None")}</option>
                  {proxyPools.map((pool) => (
                    <option key={pool.id} value={pool.id}>{pool.name}</option>
                  ))}
                </select>
              </div>
              <div className="pa-setting-row">
                <div className="pa-setting-info">
                  <div className="pa-setting-title">{translate("Apply to all")}</div>
                  <div className="pa-setting-desc">{translate("Rebinds every connection to the selected pool")}</div>
                </div>
                <button
                  type="button"
                  className="pa-btn pa-btn-ghost"
                  disabled={connections.length === 0}
                  onClick={() => handleApplySinglePool(defaultProxyPoolId || null)}
                >
                  {translate("Apply")}
                </button>
              </div>
              <div className="pa-setting-row">
                <div className="pa-setting-info">
                  <div className="pa-setting-title">{translate("Test all connections")}</div>
                  <div className="pa-setting-desc">{translate("Runs one connectivity check per connection")}</div>
                </div>
                <button
                  type="button"
                  className="pa-btn pa-btn-ghost"
                  disabled={oneByOneRunning || connections.length === 0}
                  onClick={handleRunOneByOneTest}
                >
                  {oneByOneRunning ? translate("Testing...") : translate("Start test")}
                </button>
              </div>
            </section>

            <section className="pa-card">
              <div className="pa-card-head">
                <div className="pa-card-heading">
                  <h2 className="pa-card-title">{translate("Provider details")}</h2>
                  <p className="pa-card-sub">{translate("Read-only information about this provider")}</p>
                </div>
              </div>
              <div className="pa-detail-list">
                <div className="pa-detail-row"><span>{translate("Provider")}</span><strong>{providerInfo.name}</strong></div>
                <div className="pa-detail-row"><span>{translate("Auth type")}</span><strong>{isOAuth ? translate("OAuth") : translate("API Key")}</strong></div>
                <div className="pa-detail-row"><span>{translate("Connections")}</span><strong>{connections.length}</strong></div>
                <div className="pa-detail-row"><span>{translate("Strategy")}</span><strong>{providerStrategy === "round-robin" ? translate("Round Robin") : translate("Fallback")}</strong></div>
                {providerInfo.website && (
                  <div className="pa-detail-row"><span>{translate("Website")}</span><a href={providerInfo.website} target="_blank" rel="noreferrer">{providerInfo.website.replace(/^https?:\/\//, "")}</a></div>
                )}
              </div>
            </section>
          </div>
        </div>
      )}
      {/* Category entries (?kind=<media kind>) skip the LLM tab bar entirely.
          The card needs the same top clearance the tabbed sections get from
          their mt-4 wrapper, otherwise it hugs the notice banner above it. */}
      {!showLlmSection && (
        <div className="mt-4">
          <CustomConfigCard providerId={providerId} />
        </div>
      )}

      {/* 媒体与检索能力：同一供应商可提供多种服务，逐类型展示配置、模型与调用示例 */}
      {visibleMediaKinds.map((kind) => {
        const kindConfig = MEDIA_PROVIDER_KINDS.find((item) => item.id === kind);
        const kindLabel = kindConfig?.label || kind;
        const infoConfig =
          kind === "webFetch"
            ? providerInfo.fetchConfig
            : kind === "tts"
              ? providerInfo.ttsConfig
              : kind === "stt"
                ? providerInfo.sttConfig
                : kind === "embedding"
                  ? providerInfo.embeddingConfig
                  : kind === "systemone"
                    ? providerInfo.systemoneConfig
                    : kind === "music"
                      ? providerInfo.musicConfig
                      : providerInfo.searchConfig ||
                      (providerInfo.searchViaChat && {
                        mode: "chat-completions",
                        defaultModel: providerInfo.searchViaChat.defaultModel,
                        pricingUrl: providerInfo.searchViaChat.pricingUrl,
                        freeTier: providerInfo.searchViaChat.freeTier,
                      });
        return (
          <div key={kind} className="pa-media-section">
            <div className="flex items-center gap-2">
              <h2 className="pa-media-label">{kindLabel}</h2>
              <code className="pa-media-kind">{kind}</code>
            </div>

            {providerInfo.kindNotice?.[kind] && (
              <div className="pa-notice is-warning">
                <span className="material-symbols-outlined">warning</span>
                <p>{providerInfo.kindNotice[kind]}</p>
              </div>
            )}

            {infoConfig && (
              <ProviderInfoCard
                config={infoConfig}
                provider={providerInfo}
                title={translate(`${kindLabel} Config`)}
              />
            )}

            {kind !== "tts" && kind !== "webSearch" && kind !== "webFetch" && (
              <ModelsCard providerId={providerId} kindFilter={kind} />
            )}

            {kind === "embedding" && <EmbeddingExampleCard providerId={providerId} />}
            {kind === "tts" && <TtsExampleCard providerId={providerId} />}
            {kind === "stt" && <SttExampleCard providerId={providerId} />}
            {KIND_EXAMPLE_CONFIG[kind] && (
              <GenericExampleCard providerId={providerId} kind={kind} />
            )}
          </div>
        );
      })}

      {bulkActionModal}

      {/* Modals */}
      {providerId === "kiro" ? (
        <KiroOAuthWrapper
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : providerId === "cursor" ? (
        <CursorAuthModal
          isOpen={showOAuthModal}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : providerId === "zed" ? (
        <ZedAuthModal
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : providerId === "gitlab" ? (
        <GitLabAuthModal
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : (
        <OAuthModal
          isOpen={showOAuthModal}
          provider={providerId}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      )}

      {/* Xiaomi Desktop: auto-import local credentials modal */}
      <XiaomiMimoAuthModal
        isOpen={showXiaomiMimoModal}
        onSuccess={handleOAuthSuccess}
        onClose={() => setShowXiaomiMimoModal(false)}
      />
      {providerId === "iflow" && (
        <IFlowCookieModal
          isOpen={showIFlowCookieModal}
          onSuccess={handleIFlowCookieSuccess}
          onClose={() => setShowIFlowCookieModal(false)}
        />
      )}
      <AddApiKeyModal
        isOpen={showAddApiKeyModal}
        provider={providerId}
        providerName={providerInfo.name}
        isCompatible={isCompatible}
        isAnthropic={isAnthropicCompatible}
        authType={providerInfo?.authType}
        authHint={providerInfo?.authHint}
        website={providerInfo?.website}
        proxyPools={proxyPools}
        error={addConnectionError}
        existingNames={connections.map((c) => c.name).filter(Boolean)}
        onSave={handleSaveApiKey}
        onBulkDone={fetchConnections}
        onClose={() => {
          setAddConnectionError("");
          setShowAddApiKeyModal(false);
        }}
      />
      <EditConnectionModal
        isOpen={showEditModal}
        connection={selectedConnection}
        proxyPools={proxyPools}
        onSave={handleUpdateConnection}
        onClose={() => setShowEditModal(false)}
      />
      {isCompatible && (
        <EditCompatibleNodeModal
          isOpen={showEditNodeModal}
          node={providerNode}
          onSave={handleUpdateNode}
          onClose={() => setShowEditNodeModal(false)}
          isAnthropic={isAnthropicCompatible}
        />
      )}
      {!isCompatible && (
        <AddCustomModelModal
          isOpen={showAddCustomModel || !!editingModel}
          providerAlias={providerStorageAlias}
          providerDisplayAlias={providerDisplayAlias}
          editModel={editingModel}
          onSave={async (modelId, caps, transport) => {
            if (editingModel) {
              await handleUpdateModelCapabilities(editingModel, caps, transport);
              setEditingModel(null);
              return;
            }
            // caps.stt is a UI-only flag; the API accepts transports only on
            // type "stt" records, so the save derives the type from it.
            await handleAddCustomModel(modelId, caps?.stt ? "stt" : "llm", providerStorageAlias, caps, transport);
            setShowAddCustomModel(false);
          }}
          onClose={() => {
            setShowAddCustomModel(false);
            setEditingModel(null);
          }}
        />
      )}

      {!isCompatible && modelsFetchCapability?.supported && (
        <FetchModelsModal
          isOpen={showFetchModelsModal}
          providerId={providerId}
          providerName={providerInfo?.name}
          providerDisplayAlias={providerDisplayAlias}
          connections={connections}
          existingModelIds={existingBuiltInModelIds}
          builtInModels={models}
          onImport={handleBatchImportModels}
          onClose={() => setShowFetchModelsModal(false)}
        />
      )}

      {providerId === "codex" && (
        <BulkImportCodexModal
          isOpen={showBulkImportCodex}
          onClose={() => setShowBulkImportCodex(false)}
          onSuccess={fetchConnections}
        />
      )}

      {providerId === "grok-cli" && (
        <BulkImportGrokCliModal
          isOpen={showBulkImportGrokCli}
          onClose={() => setShowBulkImportGrokCli(false)}
          onSuccess={fetchConnections}
        />
      )}

      {scheduleConnection && (
        <AutoPingScheduleModal
          isOpen={!!scheduleConnection}
          onClose={() => setScheduleConnection(null)}
          connection={scheduleConnection}
          reactive={autoPing.connections[scheduleConnection.id] === true}
          schedule={autoPing.schedules?.[scheduleConnection.id] || null}
          onSave={(result) => handleSaveAutoPing(scheduleConnection.id, result)}
        />
      )}

      {/* AG Risk Confirmation Modal */}
      <ConfirmModal
        isOpen={showAgRiskModal}
        onClose={() => setShowAgRiskModal(false)}
        onConfirm={handleAgRiskConfirm}
        title={translate("Risk Notice")}
        message={providerInfo?.deprecationNotice}
        confirmText={translate("I Understand, Continue")}
        cancelText={translate("Cancel")}
        variant="danger"
      />

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={confirmState?.title || translate("Confirm")}
        subtitle={confirmState?.subtitle}
        message={confirmState?.message}
        variant="danger"
      />
      </div>
    </div>
  );
}
