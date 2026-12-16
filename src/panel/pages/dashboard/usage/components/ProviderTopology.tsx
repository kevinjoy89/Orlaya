import { useCallback, useMemo, useState } from "react";
import { translate } from "@/i18n/runtime";
import { BrandMark } from "@/shared/components/BrandMark";
import { AGENT_TOOLS } from "@/shared/constants/agentTools";
import { AI_PROVIDERS, getProviderByAlias } from "@/shared/constants/providers";
import { getProviderIconSrc, markProviderIconMissing } from "@/shared/utils/providerIcon";

/** Local agent tool entry */
interface TopologyClient {
  id: string;
  connected?: boolean;
  requests?: number;
}

/** Topology provider entry */
interface TopologyProvider {
  id?: string;
  provider?: string;
  name?: string;
  nodeName?: string;
  [key: string]: any;
}

/** Active request entry */
interface TopologyActiveRequest {
  provider?: string;
  model?: string;
  account?: string;
  client?: string;
  [key: string]: any;
}

/** 拓扑图主体入参 */
interface ProviderTopologyInnerProps {
  /** 提供商列表 */
  providers?: TopologyProvider[];
  /** 本机真实已安装或有使用记录的 Agent 工具列表 */
  clients?: TopologyClient[];
  /** 活跃请求列表 */
  activeRequests?: TopologyActiveRequest[];
  /** 最近活跃的提供商 */
  lastProvider?: string;
  /** 异常提供商 */
  errorProvider?: string;
  /** 按提供商聚合的用量数据 */
  byProvider?: Record<string, any>;
}

/** Resolve display label, icon, and accent color for a local agent tool id */
function resolveClientNode(rawId: string) {
  const id = rawId.toLowerCase();
  const toolMeta = AGENT_TOOLS[id];
  const label =
    toolMeta?.name ||
    (id === "api" ? "API Client" : rawId);
  const iconSrc = toolMeta?.icon || null;
  const color = "#14b8a6";
  return {
    id,
    label: truncateLabel(label, 14),
    iconSrc,
    color,
  };
}

/** Render a rounded node icon with initial-badge fallback when missing or failed */
function renderNodeIcon({
  clipId,
  x,
  y,
  size = 18,
  src,
  fallbackText,
  fallbackColor,
  isFailed,
  onError,
}: {
  clipId: string;
  x: number;
  y: number;
  size?: number;
  src: string | null;
  fallbackText: string;
  fallbackColor: string;
  isFailed: boolean;
  onError: () => void;
}) {
  if (!src || isFailed) {
    return (
      <g>
        <rect
          x={x}
          y={y}
          width={size}
          height={size}
          rx={4}
          fill={fallbackColor}
          fillOpacity="0.18"
          stroke={fallbackColor}
          strokeOpacity="0.45"
          strokeWidth="0.8"
        />
        <text
          x={x + size / 2}
          y={y + size / 2 + 3.5}
          textAnchor="middle"
          fontSize="10"
          fontWeight="700"
          fill={fallbackColor}
          fontFamily="Inter, sans-serif"
        >
          {fallbackText}
        </text>
      </g>
    );
  }

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={x} y={y} width={size} height={size} rx={4} />
        </clipPath>
      </defs>
      <image
        href={src}
        x={x}
        y={y}
        width={size}
        height={size}
        clipPath={`url(#${clipId})`}
        preserveAspectRatio="xMidYMid slice"
        onError={onError}
      />
    </g>
  );
}

/** 截断过长标签，避免 SVG 文字溢出节点 */
function truncateLabel(value: string, max = 16): string {
  if (!value) return "Unknown";
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * 用量分析实时拓扑图：静态 SVG 版本的请求流向图
 *
 * @author wei
 * @since 2026-11-17
 * @param {Object} props 组件入参
 * @return {JSX.Element} 拓扑图 DOM
 */
function ProviderTopologyInner({
  providers = [],
  clients = [],
  activeRequests = [],
  lastProvider = "",
  errorProvider = "",
  byProvider = {},
}: ProviderTopologyInnerProps) {
  // Serialize to stable string keys so useMemo only re-runs when values actually change
  const activeKey = useMemo(
    () =>
      activeRequests
        .map((r) => r.provider?.toLowerCase())
        .filter(Boolean)
        .sort()
        .join(","),
    [activeRequests]
  );
  const activeClientKey = useMemo(
    () =>
      activeRequests
        .map((r) => r.client?.toLowerCase() || "")
        .sort()
        .join(","),
    [activeRequests]
  );
  const lastKey = lastProvider?.toLowerCase() || "";
  const errorKey = errorProvider?.toLowerCase() || "";

  // Only real in-flight requests drive active flow animations; idle state stays static
  const activeSet = useMemo(
    () => new Set(activeKey ? activeKey.split(",") : []),
    [activeKey]
  );
  const hasActiveRequest = activeSet.size > 0;
  const activeClientSet = useMemo(() => {
    const set = new Set<string>();
    if (!hasActiveRequest) return set;
    for (const raw of activeClientKey.split(",")) {
      set.add(raw || "api");
    }
    return set;
  }, [activeClientKey, hasActiveRequest]);
  const lastSet = useMemo(() => new Set(lastKey ? [lastKey] : []), [lastKey]);
  const errorSet = useMemo(() => new Set(errorKey ? [errorKey] : []), [errorKey]);

  // Show real detected local agents (up to 4), prioritizing active and Orlaya-connected tools
  const visibleClients = useMemo(() => {
    const merged = new Map<string, number>();
    for (const c of clients) {
      const id = (c?.id || "").toLowerCase();
      if (!id) continue;
      let score = c.requests || 0;
      if (c.connected) score += 5000;
      if (activeClientSet.has(id)) score += 10000;
      merged.set(id, score);
    }
    for (const activeId of activeClientSet) {
      if (!merged.has(activeId)) merged.set(activeId, 10000);
    }
    return [...merged.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([id]) => resolveClientNode(id));
  }, [clients, activeClientSet]);

  // 优先展示当前活跃、最近使用和有调用量的提供商，其余按原顺序补齐，最多 5 个
  const visibleProviders = useMemo(() => {
    const seen = new Set<string>();
    const list: TopologyProvider[] = [];
    const scored = providers
      .map((item, index) => {
        const key = (item.provider || item.id || item.name || "").toLowerCase();
        const usage = byProvider[key]?.requests || byProvider[item.provider || item.id || ""]?.requests || 0;
        let score = usage;
        if (activeSet.has(key)) score += 10000;
        if (lastSet.has(key)) score += 5000;
        if (errorSet.has(key)) score += 4000;
        return { item, index, score, key };
      })
      .filter(({ key }) => {
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => b.score - a.score || a.index - b.index);
    for (const entry of scored) {
      list.push(entry.item);
      if (list.length >= 5) break;
    }
    return list;
  }, [providers, byProvider, activeSet, lastSet, errorSet]);

  const W = 760;
  const H = 300;
  const centerW = 200;
  const centerH = 54;
  const centerX = (W - centerW) / 2;
  const centerY = H / 2;
  const leftX = 14;
  const nodeW = 156;
  const nodeH = 38;
  const leftGap = 62;
  const leftStartY = centerY - ((Math.max(visibleClients.length, 1) - 1) * leftGap) / 2 - nodeH / 2;
  const rightX = W - 14 - 168;
  const rightGap = 48;
  const rightStartY = centerY - ((Math.max(visibleProviders.length, 1) - 1) * rightGap) / 2 - nodeH / 2;

  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});
  const markIconFailed = useCallback((cacheKey: string, providerId?: string) => {
    if (providerId) markProviderIconMissing(providerId);
    setFailedIcons((prev) => (prev[cacheKey] ? prev : { ...prev, [cacheKey]: true }));
  }, []);

  const providerMeta = (item: TopologyProvider) => {
    const id = item.provider || item.id || "";
    const config = getProviderByAlias(id) || AI_PROVIDERS[id];
    const displayName = item.nodeName || config?.name || item.name || id || "Unknown";
    const iconId = config?.id || id;
    const iconSrc = getProviderIconSrc(iconId);
    const fallbackText = (config?.textIcon || displayName.slice(0, 1) || "?").toUpperCase();
    const fallbackColor = config?.color || "var(--uc-brand-500)";
    return {
      label: truncateLabel(displayName, 14),
      iconId,
      iconSrc,
      fallbackText,
      fallbackColor,
    };
  };
  const providerKey = (item: TopologyProvider) =>
    (item.provider || item.id || "").toLowerCase();

  return (
    <div className="uc-topo-canvas">
      <svg className="uc-topo-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={translate("Realtime topology · request flow")}>
        <defs>
          <linearGradient id="uc-topo-center" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#14b8a6" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#0d9488" stopOpacity="0.06" />
          </linearGradient>
          <filter id="uc-topo-glow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Left client-to-Orlaya edges */}
        {visibleClients.map((client, index) => {
          const y = leftStartY + index * leftGap;
          const iconCacheKey = `client:${client.id}`;
          const isClientActive = hasActiveRequest && activeClientSet.has(client.id);
          return (
            <g key={client.id}>
              <path
                d={`M ${leftX + nodeW} ${y + nodeH / 2} C ${leftX + nodeW + 100} ${y + nodeH / 2}, ${centerX - 100} ${centerY}, ${centerX} ${centerY}`}
                fill="none"
                stroke={isClientActive ? "var(--uc-brand-400)" : "rgba(148,163,184,0.32)"}
                strokeWidth={isClientActive ? 1.8 : 1.2}
                className={isClientActive ? "uc-edge-active" : undefined}
              />
              <rect
                x={leftX}
                y={y}
                width={nodeW}
                height={nodeH}
                rx={9}
                fill="var(--uc-surface)"
                stroke={isClientActive ? "rgba(45,212,191,0.55)" : "var(--uc-border)"}
                strokeWidth={isClientActive ? 1.4 : 1}
              />
              {renderNodeIcon({
                clipId: `uc-topo-client-${client.id}`,
                x: leftX + 10,
                y: y + (nodeH - 18) / 2,
                size: 18,
                src: client.iconSrc,
                fallbackText: client.label.slice(0, 1).toUpperCase(),
                fallbackColor: client.color,
                isFailed: Boolean(failedIcons[iconCacheKey]),
                onError: () => markIconFailed(iconCacheKey),
              })}
              <text
                x={leftX + 35}
                y={y + nodeH / 2 + 4.5}
                fontSize="13"
                fontWeight={isClientActive ? "550" : undefined}
                fill={isClientActive ? "var(--uc-text)" : "var(--uc-muted)"}
                fontFamily="Inter, sans-serif"
              >
                {client.label}
              </text>
            </g>
          );
        })}

        {visibleClients.length === 0 && (
          <text x={leftX + 12} y={centerY + 4} fontSize="12" fill="var(--uc-subtle)" fontFamily="Inter, sans-serif">
            {translate("No local agents detected")}
          </text>
        )}

        {/* Center Orlaya hub */}
        <g filter={hasActiveRequest ? "url(#uc-topo-glow)" : undefined}>
          <rect
            x={centerX}
            y={centerY - centerH / 2}
            width={centerW}
            height={centerH}
            rx={14}
            fill={hasActiveRequest ? "url(#uc-topo-center)" : "var(--uc-surface)"}
            stroke={hasActiveRequest ? "var(--uc-brand-500)" : "var(--uc-border)"}
            strokeWidth={hasActiveRequest ? 1.4 : 1}
          />
          <g transform={`translate(${centerX + 42}, ${centerY - 14})`}>
            <BrandMark size={28} title="" />
          </g>
          <text
            x={centerX + 80}
            y={centerY - 1}
            textAnchor="start"
            fontSize="14"
            fontWeight="700"
            fill={hasActiveRequest ? "var(--uc-brand-500)" : "var(--uc-text)"}
            fontFamily="Inter, sans-serif"
          >
            Orlaya
          </text>
          <text x={centerX + 80} y={centerY + 16} textAnchor="start" fontSize="9.5" fill="var(--uc-muted)" fontFamily="Inter, sans-serif">
            {translate("Request Flow")}
          </text>
        </g>

        {/* Center Orlaya-to-provider edges */}
        {visibleProviders.map((item, index) => {
          const y = rightStartY + index * rightGap;
          const key = providerKey(item);
          const isError = errorSet.has(key);
          const isActive = activeSet.has(key);
          const meta = providerMeta(item);
          const safeKey = (key || String(index)).replace(/[^a-zA-Z0-9_-]/g, "_");
          const iconCacheKey = `provider:${meta.iconId || safeKey}`;
          return (
            <g key={key || index}>
              <path
                d={`M ${centerX + centerW} ${centerY} C ${centerX + centerW + 56} ${centerY}, ${rightX - 64} ${y + nodeH / 2}, ${rightX} ${y + nodeH / 2}`}
                fill="none"
                stroke={isError ? "var(--uc-danger)" : isActive ? "var(--uc-brand-400)" : "rgba(148,163,184,0.32)"}
                strokeWidth={isError || isActive ? 1.8 : 1.2}
                strokeDasharray={isError ? "4 5" : undefined}
                className={isActive && !isError ? "uc-edge-active" : undefined}
              />
              <rect x={rightX} y={y} width={168} height={nodeH} rx={10} fill="var(--uc-surface)" stroke={isError ? "var(--uc-danger-border)" : isActive ? "rgba(45,212,191,0.55)" : "var(--uc-border)"} strokeWidth={isActive || isError ? 1.4 : 1} />
              {renderNodeIcon({
                clipId: `uc-topo-provider-${safeKey}-${index}`,
                x: rightX + 10,
                y: y + (nodeH - 18) / 2,
                size: 18,
                src: meta.iconSrc,
                fallbackText: meta.fallbackText,
                fallbackColor: meta.fallbackColor,
                isFailed: Boolean(failedIcons[iconCacheKey]),
                onError: () => markIconFailed(iconCacheKey, meta.iconId),
              })}
              <text x={rightX + 35} y={y + nodeH / 2 + 4.5} fontSize="12" fontWeight="550" fill="var(--uc-text)" fontFamily="Inter, sans-serif">
                {meta.label}
              </text>
              <circle cx={rightX + 168 - 13} cy={y + nodeH / 2} r={3.4} fill={isError ? "var(--uc-danger)" : isActive ? "var(--uc-brand-400)" : "var(--uc-subtle)"} />
            </g>
          );
        })}

        {visibleProviders.length === 0 && (
          <text x={centerX + centerW + 50} y={centerY + 4} fontSize="12" fill="var(--uc-subtle)" fontFamily="Inter, sans-serif">
            {translate("No providers connected yet")}
          </text>
        )}
      </svg>
    </div>
  );
}

export default function ProviderTopology(props: ProviderTopologyInnerProps) {
  return <ProviderTopologyInner {...props} />;
}
