import { BROWSER_QUOTA_PRESETS } from "@/shared/constants/browserQuotaPresets";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useLocation, useNavigate, useSearchParams as useRouterSearchParams } from "react-router";
import ProviderIconComponent from "@/shared/components/ProviderIcon";
import QuotaDialPanel from "./QuotaDialPanel";
import CodexResetCreditsBar, { getCodexResetCreditCount } from "./CodexResetCreditsBar";
import QuotaSummaryBar from "./QuotaSummaryBar";
import QuotaSidebar from "./QuotaSidebar";
import QuotaPaginationBar from "./QuotaPaginationBar";
import {
  ACCOUNT_DRILLDOWN_THRESHOLD,
  ACCOUNT_TAB_PAGE_SIZE,
  BROWSER_LINK_PROVIDERS,
  SESSION_LINK_PROVIDERS,
  DEFAULT_QUOTA_VIEW_PAGE_SIZE,
  QUOTA_VIEW_PAGE_SIZE_STORAGE_KEY,
  getQuotaSource,
  matchesQuotaStatusFilter,
  normalizeQuotaViewPageSize,
  paginateItems,
  searchQuotaGroups,
  flattenQuotaGroups,
  getQuotaSummaryConnections,
  filterQuotaGroupsByStatus,
  type QuotaGroup,
  type QuotaSourceView,
  type QuotaStatusFilter,
} from "./quotaSources";
import { buildProviderFilterUrl, readProviderFilter } from "@/shared/utils/quotaProviderFilter";
import { translate } from "@/i18n/runtime";
import { getRelativeTime } from "@/shared/utils";
import ToggleComponent from "@/shared/components/Toggle";
import TooltipComponent from "@/shared/components/Tooltip";
import {
  parseQuotaData,
  getQuotaAvailabilityRank,
  ACCOUNT_FILTER_OPTIONS,
  matchesQuotaAccountFilter,
  type QuotaAccountFilter,
  filterQuotasByVisibility,
  getHiddenQuotaRows,
  getQuotaVisibilityKey,
  getBrowserLinkRedirectNotice,
  getConnectionLabel,
  getConnectionQuotaRemaining,
  getQuotaAccountStatus,
  getClientOfflineBadgeInfo,
  getKimiFreeTierTooltip,
  getLocalDateKey,
  getXingchiapiCheckinUiState,
  mergeLocalAgentQuotaSnapshot,
  mergeAntigravityQuota,
  isCreditBalanceQuota,
  sortVisibleConnections,
  shouldFetchQuotaConnection,
  filterQuotaStateByConnections,
  getConnectionsEmptyMessage,
  getSafeTotals,
  getQuotaCache,
  setQuotaCache,
  getQuotaConnectionsSnapshot,
  setQuotaConnectionsSnapshot,
  markQuotaConnectionFetched,
  isQuotaEntryFresh,
  formatResetTimeDisplay,
  hasZcodePlanStarted,
  QUOTA_CACHE_KEY,
  REFRESH_INTERVAL_MS,
  CLAUDE_REFRESH_INTERVAL_MS,
  AUTO_REFRESH_STORAGE_KEY,
  ACTIVE_ACCOUNT_STORAGE_KEY,
  QUOTA_SORT_OPTIONS,
} from "./utils";
import CardComponent from "@/shared/components/Card";
import { Skeleton } from "@/shared/components/Loading";
import {
  Button as ButtonComponent,
  ConfirmModal as ConfirmModalComponent,
  EditConnectionModal as EditConnectionModalComponent,
  Modal as ModalComponent,
} from "@/shared/components";
import AutoPingScheduleModalComponent from "@/panel/pages/dashboard/providers/[id]/AutoPingScheduleModal";
import { getScheduleSlotLabels } from "@/shared/services/quotaPingSchedule";
import { USAGE_SUPPORTED_PROVIDERS, AI_PROVIDERS } from "@/shared/constants/providers";
import { agentToolIcon, agentToolName } from "@/shared/constants/agentTools";
import {
  checkinLocalAgent,
  consumeLocalAgentCodexResetCredit,
  disconnectMiniMaxOAuth,
  disconnectWorkBuddyOAuth,
  fetchLocalAgentQuota,
  fetchLocalAgentSnapshot,
  setMiniMaxAccessMode,
  setWorkBuddyAccessMode,
  type MiniMaxOAuthPollResult,
  type WorkBuddyOAuthPollResult,
} from "@/shared/services/localAgentQuota";
import MiniMaxAuthModal from "./MiniMaxAuthModal";
import WorkBuddyAuthModal from "./WorkBuddyAuthModal";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import type {
  LocalAgentAccessMode,
  MiniMaxOAuthStatus,
  QuotaConnection,
  QuotaData,
  QuotaRawState,
  QuotaRow,
  WorkBuddyAccessMode,
  WorkBuddyOAuthStatus,
} from "./types";

// 共享组件均为 JS 实现，props 推断不完整，此处放宽为 any 以复用原有调用方式
const ProviderIcon: any = ProviderIconComponent;
const Toggle: any = ToggleComponent;
const Tooltip: any = TooltipComponent;
const Card: any = CardComponent;
const Button: any = ButtonComponent;
const ConfirmModal: any = ConfirmModalComponent;
const EditConnectionModal: any = EditConnectionModalComponent;
const Modal: any = ModalComponent;
const AutoPingScheduleModal: any = AutoPingScheduleModalComponent;

/**
 * Render provider icon using registry textIcon and brand tint fallback to match built-in provider tiles
 *
 * @param providerId provider identifier
 * @param size rendered width and height in pixels
 * @param className optional image/fallback class names
 * @return provider icon element
 */
function renderQuotaProviderIcon(providerId: string, size: number, className = "object-contain") {
  const localAgentId = providerId.startsWith("local-agent-") ? providerId.slice("local-agent-".length) : null;
  const meta = AI_PROVIDERS[providerId] || (localAgentId ? AI_PROVIDERS[localAgentId] : null);
  const color = typeof meta?.color === "string" ? meta.color : undefined;
  const fallbackBg = color ? (color.length > 7 ? color : `${color}15`) : undefined;
  return (
    <ProviderIcon
      src={localAgentId ? agentToolIcon(localAgentId) : `/providers/${providerId}.png`}
      alt={localAgentId ? agentToolName(localAgentId) : providerId}
      size={size}
      className={className}
      fallbackText={meta?.textIcon || (localAgentId ? agentToolName(localAgentId).slice(0, 2).toUpperCase() : providerId?.slice(0, 2).toUpperCase()) || "PR"}
      fallbackColor={color}
      fallbackBg={fallbackBg}
    />
  );
}

// Maps the stored providerSpecificData.authMethod to a human label for Kiro.
// Values come from the Kiro connect flows: builder-id/idc (device code),
// google/github (social), imported (refresh-token paste), api_key (headless).
const KIRO_METHOD_LABELS = {
  "builder-id": "AWS Builder ID",
  idc: "IAM Identity Center",
  google: "Google",
  github: "GitHub",
  imported: "Imported Token",
  api_key: "API Key",
};

const AUTO_PING_SETTINGS_KEYS = {
  claude: "claudeAutoPing",
  codex: "codexAutoPing",
};

const CHECKIN_PROVIDERS = new Set(["xingchiapi", "openminds", "funtoken-api"]);
// Daily check-in needs a fresh cap-token minted by a browser environment check,
// so the row links out to the dashboard instead of claiming in the background
const SESSION_CHECKIN_URLS: Record<string, string> = {
  u1s1: "https://u1s1.dev/dashboard",
  "u1s1-cn": "https://u1s1app.com/dashboard",
};

function formatSourceBrowserLabel(conn: any): string | null {
  const browser =
    typeof conn?.providerSpecificData?.sourceBrowser === "string"
      ? conn.providerSpecificData.sourceBrowser.trim()
      : "";
  if (!browser) return null;
  const profile =
    typeof conn?.providerSpecificData?.sourceProfile === "string"
      ? conn.providerSpecificData.sourceProfile.trim()
      : "";
  return profile && profile !== "Default" ? `${browser} · ${profile}` : browser;
}

// u1s1 has no callable check-in endpoint, so this state is read-only: the row
// mirrors the provider's own check-in status and the action opens the dashboard
function getU1s1CheckinUiState(conn: any, quota: any) {
  const raw = quota?.raw || {};
  const checkedInToday = raw.lastCheckinOk === true;
  const streak = Number(raw.checkinStreak) || 0;
  const browserLabel = formatSourceBrowserLabel(conn);
  const openHint = browserLabel
    ? `${translate("Open the provider dashboard to claim today's free tokens")} (${browserLabel})`
    : translate("Open the provider dashboard to claim today's free tokens");
  return {
    canCheckin: true,
    checkedInToday,
    tooltip: checkedInToday
      ? `${translate("Checked in today")} · ${translate("Streak")} ${streak} ${translate("days")}`
      : openHint,
    ariaLabel: checkedInToday ? translate("Checked in today") : translate("Check in now"),
    footerStatusText: null,
  };
}

// Severity order for status tones, lowest number = most urgent. A provider
// group chip always shows the most urgent status found among its accounts.
const GROUP_TONE_SEVERITY: Record<string, number> = { err: 0, warn: 1, muted: 2, ok: 3 };

function chipToneClass(tone: string): string {
  if (tone === "err") return "bg-danger-soft text-danger";
  if (tone === "warn") return "bg-warning-soft text-warning";
  if (tone === "muted") return "bg-surface-2 text-text-muted";
  return "bg-success-soft text-success";
}

function dotToneClass(tone: string): string {
  if (tone === "err") return "bg-danger";
  if (tone === "warn") return "bg-warning";
  if (tone === "muted") return "bg-surface-3";
  return "bg-success";
}

function kiroMethodLabel(conn: any): string {
  const m = conn.providerSpecificData?.authMethod;
  if (m && KIRO_METHOD_LABELS[m]) return KIRO_METHOD_LABELS[m];
  return conn.authType === "api_key" ? "API Key" : "OAuth";
}

function getConnectionSecondaryLabel(connection: any): string | null {
  if (BROWSER_LINK_PROVIDERS.has(connection?.provider)) {
    return null;
  }

  if (connection.name?.trim() && connection.email?.trim() && connection.name.trim() !== connection.email.trim()) {
    return connection.email.trim();
  }

  if (connection.name?.trim() && connection.displayName?.trim() && connection.name.trim() !== connection.displayName.trim()) {
    return connection.displayName.trim();
  }

  return null;
}

// Region is stored for builder-id/idc/api_key flows; social and imported flows
// omit it, so fall back to the region segment of the profileArn
// (arn:aws:codewhisperer:<region>:...).
function kiroRegion(conn: any): string {
  const r = conn.providerSpecificData?.region;
  if (r) return r;
  const arn = conn.providerSpecificData?.profileArn;
  const seg = typeof arn === "string" ? arn.split(":")[3] : "";
  return seg || "";
}

const CLAUDE_RESET_LIMIT_NAMES = {
  five_hour: "session",
  seven_day: "weekly",
  seven_day_overage_included: "weekly",
  seven_day_opus: "Opus weekly",
  seven_day_sonnet: "Sonnet weekly",
};

function formatClaudeResetClears(clears: any): string {
  const names = [...new Set((clears || []).map((c) => CLAUDE_RESET_LIMIT_NAMES[c]).filter(Boolean))];
  return names.length ? `${names.join(" + ")} limits` : "limits";
}

function claudeGrantStatus(grant: any): string {
  if (grant.resetsLeft <= 0) return "used";
  if (grant.paused) return "paused";
  if (grant.endsAt && new Date(grant.endsAt).getTime() <= Date.now()) return "expired";
  if (grant.usableNow) return "usable now";
  if (grant.startsAt && new Date(grant.startsAt).getTime() > Date.now()) return "not started";
  return grant.useRequiresLimit ? "at limit only" : "unavailable";
}

function providerLabel(providerId: any): any {
  if (typeof providerId === "string" && providerId.startsWith("local-agent-")) {
    return translate(agentToolName(providerId.slice("local-agent-".length)));
  }
  return AI_PROVIDERS[providerId]?.name || providerId;
}

function formatCreditDate(value: any): string {
  if (!value) return "N/A";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "N/A";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatTimeRemaining(value: any): string {
  if (!value) return "N/A";
  const diffMs = new Date(value).getTime() - Date.now();
  if (!Number.isFinite(diffMs)) return "N/A";
  if (diffMs <= 0) return "Expired";
  const totalHours = Math.ceil(diffMs / (60 * 60 * 1000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return days > 0 ? `${days}d ${hours}h` : `${hours}h`;
}

type QuotaEntry = QuotaData & {
  plan?: string | null;
  raw?: QuotaRawState | null;
};

type QuotaTotals = {
  eligibleConnections: number;
  providerFilteredConnections: number;
  [key: string]: number;
};

type AutoPingSchedule = {
  enabled?: boolean;
  slots?: unknown[];
  [key: string]: unknown;
};

type AutoPingProviderConfig = {
  connections?: Record<string, boolean>;
  schedules?: Record<string, AutoPingSchedule>;
  [key: string]: unknown;
};

type BrowserAccountCandidate = {
  fingerprint: string;
  username: string;
  source: string;
  balance?: number | null;
  linked?: boolean;
};

type BrowserPickerState = {
  connectionId: string;
  provider: string;
  candidates: BrowserAccountCandidate[];
  selectedFingerprints: string[];
  submitting: boolean;
  error: string | null;
  warning: string | null;
};

type SessionPromptState = {
  connectionId: string;
  provider: string;
  session: string;
  submitting: boolean;
  error: string | null;
};

type QuotaVisibility = Record<string, { hidden?: string[] }>;

// Accounts are no longer paginated, so quota requests can cover hundreds of
// connections at once — keep the upstream concurrency bounded.
const QUOTA_FETCH_CONCURRENCY = 6;

async function fetchQuotasWithLimit(
  connections: QuotaConnection[],
  fetchQuota: (connectionId: string, provider?: string) => Promise<void>,
): Promise<void> {
  const queue = [...connections];
  const workers = Array.from(
    { length: Math.min(QUOTA_FETCH_CONCURRENCY, queue.length) },
    async () => {
      while (queue.length > 0) {
        const conn = queue.shift();
        if (!conn) break;
        await fetchQuota(conn.id, conn.provider);
      }
    },
  );
  await Promise.all(workers);
}

export default function ProviderLimits() {
  const { copied, copy } = useCopyToClipboard();
  const [searchParams] = useRouterSearchParams();
  const navigate = useNavigate();
  const pathname = useLocation().pathname;
  const initialSnapshot = useMemo(() => getQuotaConnectionsSnapshot(), []);
  const [connections, setConnections] = useState<QuotaConnection[]>(() => initialSnapshot?.connections || []);
  const [quotaData, setQuotaData] = useState<Record<string, QuotaEntry>>(() =>
    initialSnapshot ? filterQuotaStateByConnections(getQuotaCache(), initialSnapshot.connections) : {},
  );
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [autoPingConfigs, setAutoPingConfigs] = useState<Record<string, AutoPingProviderConfig>>({ claude: {}, codex: {} });
  const [scheduleConnection, setScheduleConnection] = useState<any>(null);
  const [lastUpdated, setLastUpdated] = useState<any>(() =>
    initialSnapshot?.savedAt ? new Date(initialSnapshot.savedAt) : null,
  );
  const [hasHydratedAutoRefresh, setHasHydratedAutoRefresh] = useState<boolean>(false);
  const [refreshingAll, setRefreshingAll] = useState<boolean>(false);
  const [countdown, setCountdown] = useState<number>(60);
  const [connectionsLoading, setConnectionsLoading] = useState<boolean>(() => !initialSnapshot);
  const [deletingId, setDeletingId] = useState<any>(null);
  const [togglingId, setTogglingId] = useState<any>(null);
  const [resettingLimitId, setResettingLimitId] = useState<any>(null);
  const [checkingInId, setCheckingInId] = useState<any>(null);
  const [disconnectingAuthId, setDisconnectingAuthId] = useState<string | null>(null);
  const [switchingModeId, setSwitchingModeId] = useState<string | null>(null);
  const [workBuddyAuthState, setWorkBuddyAuthState] = useState<{
    conn: QuotaConnection;
  } | null>(null);
  const [miniMaxAuthState, setMiniMaxAuthState] = useState<{
    conn: QuotaConnection;
  } | null>(null);
  const [linkingId, setLinkingId] = useState<any>(null);
  const [browserPickerState, setBrowserPickerState] = useState<BrowserPickerState | null>(null);
  const [showBrowserPresets, setShowBrowserPresets] = useState(false);
  const [importedBrowserPresets, setImportedBrowserPresets] = useState<string[]>([]);
  const [browserPresetRequest, setBrowserPresetRequest] = useState<string | null>(null);
  const [browserPresetError, setBrowserPresetError] = useState<string | null>(null);
  const [sessionPromptState, setSessionPromptState] = useState<SessionPromptState | null>(null);
  // Brief success confirmation for browser-linked rows, which otherwise refresh
  // silently because the account label does not change on re-link
  const [linkedFlashId, setLinkedFlashId] = useState<string | null>(null);
  const [resetConfirmState, setResetConfirmState] = useState<any>(null);
  const [resetCreditsState, setResetCreditsState] = useState<any>(null);
  const [showEditModal, setShowEditModal] = useState<boolean>(false);
  const [selectedConnection, setSelectedConnection] = useState<any>(null);
  const [proxyPools, setProxyPools] = useState<any[]>([]);
  const [accountFilter, setAccountFilter] = useState<QuotaAccountFilter>("all");
  const [quotaVisibility, setQuotaVisibility] = useState<Record<string, QuotaVisibility>>({});
  // Selected account per grouped provider card: { provider: connectionId }
  const [activeAccountByProvider, setActiveAccountByProvider] = useState<Record<string, string>>({});
  // Collapsed provider cards persisted in localStorage
  const [collapsedProviders, setCollapsedProviders] = useState<Record<string, boolean>>(() => {
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("orlaya_quota_collapsed_providers") : null;
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const toggleProviderCollapse = useCallback((provider: string) => {
    if (!provider) return;
    setCollapsedProviders((prev) => {
      const next = { ...prev, [provider]: !prev[provider] };
      if (!next[provider]) delete next[provider];
      try {
        window.localStorage.setItem("orlaya_quota_collapsed_providers", JSON.stringify(next));
      } catch {
        // Ignore storage write failures
      }
      return next;
    });
  }, []);

  const selectGroupAccount = useCallback((provider: string, connId: string) => {
    setActiveAccountByProvider((prev) => {
      const next = { ...prev, [provider]: connId };
      try {
        window.localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, JSON.stringify(next));
      } catch (e) {
        console.error("Error persisting active account tab:", e);
      }
      return next;
    });
  }, []);

  // Left rail source view, filters and list pagination
  const [sourceView, setSourceView] = useState<QuotaSourceView>("all");
  const [statusFilter, setStatusFilter] = useState<QuotaStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [sortMode, setSortMode] = useState<string>("default");
  const [viewPage, setViewPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(() => {
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem(QUOTA_VIEW_PAGE_SIZE_STORAGE_KEY) : null;
      return normalizeQuotaViewPageSize(raw);
    } catch {
      return DEFAULT_QUOTA_VIEW_PAGE_SIZE;
    }
  });
  // Single provider drill-down initialized from ?provider= for bookmark support
  const [focusProvider, _setFocusProvider] = useState<string | null>(() => {
    const initial = readProviderFilter(searchParams?.toString() || "");
    return initial !== "all" ? initial : null;
  });
  const setFocusProvider = useCallback(
    (value: string | null) => {
      _setFocusProvider(value);
      try {
        const nextUrl = buildProviderFilterUrl(
          pathname,
          searchParams?.toString() || "",
          value || "all",
        );
        navigate(nextUrl, { replace: true, preventScrollReset: true });
      } catch {
        // Ignore URL sync failures
      }
    },
    [pathname, navigate, searchParams],
  );
  const [focusPage, setFocusPage] = useState<number>(1);
  const [focusSort, setFocusSort] = useState<string>("default");
  const [bulkScope, setBulkScope] = useState<"page" | "all">("page");
  const bulkMenuRef = useRef<HTMLDetailsElement>(null);
  const [accountPageByProvider, setAccountPageByProvider] = useState<Record<string, number>>({});
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  // Connection ids currently on screen, auto-refresh and lazy load target only these
  const visibleIdsRef = useRef<Set<string>>(new Set());
  const fetchedIdsRef = useRef<Set<string>>(new Set());
  const [bulkToggling, setBulkToggling] = useState<boolean>(false);
  const [totals, setTotals] = useState<QuotaTotals>(() =>
    initialSnapshot?.totals || {
      eligibleConnections: 0,
      providerFilteredConnections: 0,
    },
  );
  const connectionsRef = useRef<QuotaConnection[]>(connections);
  connectionsRef.current = connections;
  const quotaDataRef = useRef<Record<string, QuotaEntry>>(quotaData);
  quotaDataRef.current = quotaData;

  const intervalRef = useRef<any>(null);
  const countdownRef = useRef<any>(null);
  const tickCountRef = useRef<number>(0);

  const fetchConnections = useCallback(
    async (options?: { onProviderConnections?: (list: QuotaConnection[], totals: QuotaTotals) => void }) => {
      try {
        const params = new URLSearchParams({
          accountStatus: "all",
          sort: "priority",
          // Full list metadata is needed so sidebar source counts stay accurate across views
          all: "1",
        });

        const providerPromise = fetch(`/api/providers/client?${params.toString()}`).then(async (response) => {
          if (!response.ok) throw new Error("Failed to fetch connections");
          return response.json();
        });
        const localPromise = fetchLocalAgentSnapshot(false).catch((error) => {
          console.warn("Unable to query local agent quotas:", error);
          return { connections: [], quotaData: {} };
        });

        const data = await providerPromise;
        if (data.pagination?.truncated) {
          console.warn(
            `[ProviderLimits] connection list truncated to ${data.pagination.pageSize} of ${data.pagination.total}`,
          );
        }
        const providerConnections = data.connections || [];
        const providerTotals = getSafeTotals(data.totals, providerConnections.length);

        // Unblock initial render as soon as /api/providers/client arrives rather than waiting for local agent probes
        if (options?.onProviderConnections) {
          const cachedLocalConns = connectionsRef.current.filter((conn) => conn.authType === "local_agent");
          const partialConnections = [...providerConnections, ...cachedLocalConns];
          const partialTotals = {
            ...providerTotals,
            eligibleConnections: Number(providerTotals.eligibleConnections || 0) + cachedLocalConns.length,
            providerFilteredConnections: Number(providerTotals.providerFilteredConnections || 0) + cachedLocalConns.length,
          };
          options.onProviderConnections(partialConnections, partialTotals);
        }

        const localSnapshot = await localPromise;
        const localConnections = localSnapshot.connections || [];
        const connectionList = [...providerConnections, ...localConnections];
        const nextTotals = {
          ...providerTotals,
          eligibleConnections: Number(providerTotals.eligibleConnections || 0) + localConnections.length,
          providerFilteredConnections: Number(providerTotals.providerFilteredConnections || 0) + localConnections.length,
        };

        setConnections(connectionList);
        setTotals(nextTotals);
        setQuotaConnectionsSnapshot({
          connections: connectionList,
          totals: nextTotals,
        });
        if (Object.keys(localSnapshot.quotaData || {}).length > 0) {
          const existingCache = getQuotaCache();
          const mergedEntries: Record<string, any> = {};
          for (const [id, quota] of Object.entries(localSnapshot.quotaData)) {
            const merged = mergeLocalAgentQuotaSnapshot(existingCache[id], quota);
            mergedEntries[id] = merged;
            setQuotaCache(id, merged);
            markQuotaConnectionFetched(id);
          }
          setQuotaData((prev) => ({ ...prev, ...mergedEntries }));
        }
        return connectionList;
      } catch (error) {
        console.error("Error fetching connections:", error);
        if (connectionsRef.current.length === 0) {
          setConnections([]);
          setTotals({ eligibleConnections: 0, providerFilteredConnections: 0 });
        }
        return [];
      }
    },
    [],
  );

  // Fetch quota for a specific connection
  const fetchQuota = useCallback(async (connectionId: any, provider: any, { force = false }: { force?: boolean } = {}) => {
    const isAg = ["antigravity", "local-agent-antigravity", "local-agent-antigravity_ide"].includes(provider);
    const saveAntigravity = (incoming: QuotaData) => {
      const merged = mergeAntigravityQuota(getQuotaCache()[connectionId] ?? quotaDataRef.current[connectionId], incoming);
      setQuotaCache(connectionId, merged);
      setQuotaData(prev => ({ ...prev, [connectionId]: merged }));
      if (!merged.isCachedSnapshot && merged.quotas?.length) markQuotaConnectionFetched(connectionId);
    };
    fetchedIdsRef.current.add(String(connectionId));
    setLoading((prev) => ({ ...prev, [connectionId]: true }));
    setErrors((prev) => ({ ...prev, [connectionId]: null }));

    try {
      console.log(
        `[ProviderLimits] Fetching quota for ${provider} (${connectionId})`,
      );
      const localAgentId = String(connectionId).startsWith("local-agent-")
        ? String(connectionId).slice("local-agent-".length)
        : null;
      let data: any;
      if (localAgentId) {
        data = await fetchLocalAgentQuota(localAgentId, force);
      } else {
        const url = `/api/usage/${connectionId}${force ? "?force=1" : ""}`;
        const response = await fetch(url);

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          const errorMsg = errorData.error || response.statusText;

          if (response.status === 404) {
            console.warn(
              `[ProviderLimits] Connection not found for ${provider}, skipping`,
            );
            return;
          }

          if (response.status === 401) {
            console.warn(
              `[ProviderLimits] Auth error for ${provider}:`,
              errorMsg,
            );
            const quotaEntry = {
              quotas: [],
              noteType: "auth",
              message: errorMsg,
            };
            if (isAg) return saveAntigravity(quotaEntry);
            setQuotaData((prev) => ({
              ...prev,
              [connectionId]: quotaEntry,
            }));
            setQuotaCache(connectionId, quotaEntry);
            return;
          }

          throw new Error(`HTTP ${response.status}: ${errorMsg}`);
        }

        data = await response.json();
      }
      console.log(`[ProviderLimits] Got quota for ${provider}:`, data);

      // Parse quota data using provider-specific parser
      const baseProvider = localAgentId || provider;
      const parsedQuotas = localAgentId && Array.isArray(data.quotas)
        ? data.quotas
        : parseQuotaData(baseProvider, data);

      const quotaEntry = {
        quotas: parsedQuotas,
        plan: data.plan || null,
        message: data.message || null,
        noteType: data.noteType || null,
        usageSummary: data.usageSummary || null,
        cachedAt: localAgentId ? data.cachedAt : undefined,
        isCachedSnapshot: Boolean(localAgentId && data.isCachedSnapshot),
        raw: data.raw && typeof data.raw === "object" ? { ...data, ...data.raw } : data,
      };

      // The raw provider note stays in the console: the UI only shows the
      // localized classification, never the English wording.
      if (data.message) {
        console.info(`[ProviderLimits] ${provider} note:`, data.message);
      }

      if (isAg) return saveAntigravity(quotaEntry);
      setQuotaData((prev) => {
        const merged = localAgentId
          ? mergeLocalAgentQuotaSnapshot(prev[connectionId] ?? getQuotaCache()[connectionId], quotaEntry)
          : quotaEntry;
        setQuotaCache(connectionId, merged);
        markQuotaConnectionFetched(connectionId);
        return {
          ...prev,
          [connectionId]: merged,
        };
      });

      // Reflect server-side email backfill immediately so labels update without reloading
      const liveEmail = typeof data?.raw?.email === "string" ? data.raw.email.trim() : "";
      if (liveEmail) {
        setConnections((prev) => {
          let changed = false;
          const next = prev.map((conn) => {
            if (conn.id !== connectionId) return conn;
            const currentEmail = typeof conn.email === "string" ? conn.email.trim() : "";
            if (currentEmail === liveEmail) return conn;
            changed = true;
            return { ...conn, email: liveEmail };
          });
          return changed ? next : prev;
        });
      }
    } catch (error) {
      console.error(
        `[ProviderLimits] Error fetching quota for ${provider} (${connectionId}):`,
        error,
      );
      if (isAg) return saveAntigravity({ quotas: [] });
      setErrors((prev) => ({
        ...prev,
        [connectionId]: error.message || "Failed to fetch quota",
      }));
    } finally {
      setLoading((prev) => ({ ...prev, [connectionId]: false }));
    }
  }, []);

  // Refresh quota for a specific provider
  const refreshProvider = useCallback(
    async (connectionId: any, provider: any) => {
      await fetchQuota(connectionId, provider, { force: true });
      setLastUpdated(new Date());
    },
    [fetchQuota],
  );

  const handleResetCodexLimit = useCallback(
    async (connectionId: any, provider: any) => {
      const isLocalCodex = connectionId === "local-agent-codex" || provider === "local-agent-codex";
      if ((provider !== "codex" && provider !== "claude" && !isLocalCodex) || resettingLimitId) return;

      setResettingLimitId(connectionId);
      setErrors((prev) => ({ ...prev, [connectionId]: null }));

      try {
        if (isLocalCodex) {
          await consumeLocalAgentCodexResetCredit();
        } else {
          const response = provider === "claude"
            ? await fetch(`/api/usage/${connectionId}/claude-reset`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ grantId: quotaData[connectionId]?.raw?.resetCredits?.nextGrantId }),
            })
            : await fetch(`/api/usage/${connectionId}/codex-reset-credits`, { method: "POST" });
          const result = await response.json().catch(() => ({}));

          if (!response.ok) {
            throw new Error(result.message || result.error || result.code || "Failed to reset limit");
          }
        }

        await fetchQuota(connectionId, provider, { force: true });
        setLastUpdated(new Date());
      } catch (error) {
        setErrors((prev) => ({
          ...prev,
          [connectionId]: (typeof error === "string" ? error : error?.message) || "Failed to reset limit",
        }));
      } finally {
        setResettingLimitId(null);
      }
    },
    [fetchQuota, resettingLimitId, quotaData],
  );

  // Daily check-in for gateway providers that grant credit per day.
  const handleProviderCheckin = useCallback(
    async (connectionId: any, provider: any) => {
      if (!CHECKIN_PROVIDERS.has(provider) || checkingInId) return;

      setCheckingInId(connectionId);
      setErrors((prev) => ({ ...prev, [connectionId]: null }));

      try {
        const response = await fetch(`/api/usage/${connectionId}/checkin`, { method: "POST" });
        const result = await response.json().catch(() => ({}));

        if (!response.ok) {
          throw new Error(result.message || result.error || "Check-in failed");
        }

        await fetchQuota(connectionId, provider, { force: true });
        setLastUpdated(new Date());
      } catch (error) {
        setErrors((prev) => ({ ...prev, [connectionId]: error.message || "Check-in failed" }));
      } finally {
        setCheckingInId(null);
      }
    },
    [fetchQuota, checkingInId],
  );

  const traeLoginMessage = "Sign in again in Trae, then return here to refresh your quota";
  const traeNeedsLogin = (id: string) => quotaData[id]?.noteType === "auth" ||
    errors[id] === traeLoginMessage;

  useEffect(() => {
    // A focus event can retry a read but must never replay a manual check-in
    const retry = () => {
      for (const id of ["local-agent-trae_cn", "local-agent-trae"]) {
        if (!loading[id] && checkingInId !== id &&
            (quotaData[id]?.noteType === "auth" || errors[id] === traeLoginMessage)) {
          void fetchQuota(id, id, { force: true });
        }
      }
    };
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [quotaData, errors, loading, checkingInId, fetchQuota]);

  const handleLocalAgentCheckin = useCallback(
    async (conn: QuotaConnection) => {
      if (!conn.localAgentId || !conn.canCheckin || checkingInId) return;

      setCheckingInId(conn.id);
      setErrors((prev) => ({ ...prev, [conn.id]: null }));
      try {
        const result = await checkinLocalAgent(conn.localAgentId);
        if (!result.ok) {
          throw new Error(result.message || "Check-in failed");
        }

        await fetchQuota(conn.id, conn.provider, { force: true });
        setQuotaData((prev) => {
          const current = prev[conn.id] || { quotas: [] };
          const updated = {
            ...current,
            raw: {
              ...current.raw,
              checkin: { ...current.raw?.checkin, done: result.done },
              ...(result.done ? { checkinDate: getLocalDateKey() } : {}),
            },
          };
          setQuotaCache(conn.id, updated);
          return {
            ...prev,
            [conn.id]: updated,
          };
        });
        setLastUpdated(new Date());
      } catch (error: any) {
        setErrors((prev) => ({
          ...prev,
          [conn.id]: (typeof error === "string" ? error : error?.message) || "Check-in failed",
        }));
      } finally {
        setCheckingInId(null);
      }
    },
    [checkingInId, fetchQuota],
  );

  const getDualModeAgentAuth = useCallback(
    (conn: QuotaConnection, quota?: QuotaData): WorkBuddyOAuthStatus | MiniMaxOAuthStatus | null => {
      if (conn.localAgentId === "workbuddy" || conn.localAgentId === "workbuddy_cn") {
        return quota?.raw?.workbuddyAuth ?? null;
      }
      if (conn.localAgentId === "minimaxcode") {
        return quota?.raw?.minimaxAuth ?? null;
      }
      return null;
    },
    [],
  );

  const openDualModeAuthModal = useCallback((conn: QuotaConnection) => {
    if (conn.localAgentId === "minimaxcode") {
      setMiniMaxAuthState({ conn });
      return;
    }
    setWorkBuddyAuthState({ conn });
  }, []);

  const handleSwitchDualAgentMode = useCallback(
    async (conn: QuotaConnection, nextMode: LocalAgentAccessMode) => {
      if (!conn.localAgentId || switchingModeId || checkingInId || disconnectingAuthId === conn.id) {
        return;
      }
      const isMiniMax = conn.localAgentId === "minimaxcode";
      const currentAuth = getDualModeAgentAuth(conn, quotaData[conn.id]);
      const currentMode: LocalAgentAccessMode = currentAuth?.mode === "browser" ? "browser" : "desktop";
      if (currentMode === nextMode) return;

      setSwitchingModeId(conn.id);
      setErrors((prev) => ({ ...prev, [conn.id]: null }));
      try {
        const updated = isMiniMax
          ? await setMiniMaxAccessMode(nextMode)
          : await setWorkBuddyAccessMode(conn.localAgentId, nextMode);
        setQuotaData((prev) => {
          // Clear stale quotas from the opposite mode while the fresh probe runs
          const nextSnapshot: QuotaData = {
            quotas: [],
            raw: {
              clientOffline: false,
              ...(isMiniMax
                ? { minimaxAuth: updated.status as MiniMaxOAuthStatus }
                : { workbuddyAuth: updated.status as WorkBuddyOAuthStatus }),
            },
          };
          setQuotaCache(conn.id, nextSnapshot);
          return { ...prev, [conn.id]: nextSnapshot };
        });

        await fetchQuota(conn.id, conn.provider, { force: true });
        setLastUpdated(new Date());

        if (nextMode === "browser" && !updated.status?.authorized) {
          openDualModeAuthModal(conn);
        }
      } catch (error: any) {
        setErrors((prev) => ({
          ...prev,
          [conn.id]:
            (typeof error === "string" ? error : error?.message) ||
            (isMiniMax
              ? "Failed to switch MiniMax Code access mode"
              : "Failed to switch WorkBuddy access mode"),
        }));
      } finally {
        setSwitchingModeId(null);
      }
    },
    [
      checkingInId,
      disconnectingAuthId,
      fetchQuota,
      getDualModeAgentAuth,
      openDualModeAuthModal,
      quotaData,
      switchingModeId,
    ],
  );

  const handleWorkBuddyAuthSuccess = useCallback(
    async (result: WorkBuddyOAuthPollResult) => {
      const target = workBuddyAuthState?.conn;
      setWorkBuddyAuthState(null);
      if (!target || !target.localAgentId) return;

      setErrors((prev) => ({ ...prev, [target.id]: null }));
      setQuotaData((prev) => {
        const current = prev[target.id] || { quotas: [] };
        const updated = {
          ...current,
          raw: {
            ...current.raw,
            clientOffline: false,
            workbuddyAuth: {
              mode: "browser" as WorkBuddyAccessMode,
              authorized: true,
              expired: false,
              accountLabel: result.accountLabel ?? current.raw?.workbuddyAuth?.accountLabel ?? null,
              expiresAtMs: result.expiresAtMs ?? null,
            },
          },
        };
        setQuotaCache(target.id, updated);
        return { ...prev, [target.id]: updated };
      });

      await fetchQuota(target.id, target.provider, { force: true });
      setLastUpdated(new Date());
    },
    [fetchQuota, workBuddyAuthState],
  );

  const handleMiniMaxAuthSuccess = useCallback(
    async (result: MiniMaxOAuthPollResult) => {
      const target = miniMaxAuthState?.conn;
      setMiniMaxAuthState(null);
      if (!target || !target.localAgentId) return;

      setErrors((prev) => ({ ...prev, [target.id]: null }));
      setQuotaData((prev) => {
        const current = prev[target.id] || { quotas: [] };
        const updated: QuotaData = {
          ...current,
          raw: {
            ...current.raw,
            clientOffline: false,
            minimaxAuth: {
              mode: "browser",
              authorized: true,
              expired: false,
              site: result.site ?? current.raw?.minimaxAuth?.site ?? "cn",
              accountLabel: result.accountLabel ?? current.raw?.minimaxAuth?.accountLabel ?? null,
              expiresAtMs: result.expiresAtMs ?? null,
            },
          },
        };
        setQuotaCache(target.id, updated);
        return { ...prev, [target.id]: updated };
      });

      await fetchQuota(target.id, target.provider, { force: true });
      setLastUpdated(new Date());
    },
    [fetchQuota, miniMaxAuthState],
  );

  const handleDisconnectDualAgentAuth = useCallback(
    async (conn: QuotaConnection) => {
      if (!conn.localAgentId || disconnectingAuthId) return;
      const isMiniMax = conn.localAgentId === "minimaxcode";
      const confirmText = isMiniMax
        ? translate(
            "Disconnect MiniMax Code browser authorization? Saved browser credentials will be removed and Orlaya will switch back to Desktop client mode.",
          )
        : translate(
            "Disconnect WorkBuddy browser authorization? Saved browser credentials will be removed and Orlaya will switch back to Desktop client mode.",
          );
      if (!confirm(confirmText)) {
        return;
      }
      setDisconnectingAuthId(conn.id);
      setErrors((prev) => ({ ...prev, [conn.id]: null }));
      try {
        if (isMiniMax) {
          await disconnectMiniMaxOAuth();
        } else {
          await disconnectWorkBuddyOAuth(conn.localAgentId);
        }
        await fetchQuota(conn.id, conn.provider, { force: true });
        setLastUpdated(new Date());
      } catch (error: any) {
        setErrors((prev) => ({
          ...prev,
          [conn.id]:
            (typeof error === "string" ? error : error?.message) ||
            (isMiniMax
              ? "Failed to disconnect MiniMax Code authorization"
              : "Failed to disconnect WorkBuddy authorization"),
        }));
      } finally {
        setDisconnectingAuthId(null);
      }
    },
    [disconnectingAuthId, fetchQuota],
  );

  // Open a session provider's official check-in dashboard in the browser/profile
  // from which the account cookie was originally imported, falling back cleanly
  const handleOpenSessionDashboard = useCallback(
    async (conn: QuotaConnection) => {
      if (!conn?.id || checkingInId) return;
      const fallbackUrl =
        SESSION_CHECKIN_URLS[conn.provider || ""] || "https://u1s1app.com/dashboard";

      setCheckingInId(conn.id);
      setErrors((prev) => ({ ...prev, [conn.id]: null }));
      try {
        const response = await fetch("/api/provider-link/open-dashboard", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connectionId: conn.id }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || "Failed to open dashboard");
        }
        if (data.browser) {
          setConnections((prev) =>
            prev.map((item) =>
              item.id === conn.id
                ? {
                    ...item,
                    providerSpecificData: {
                      ...(item.providerSpecificData || {}),
                      sourceBrowser: data.browser,
                      ...(data.profile ? { sourceProfile: data.profile } : {}),
                    },
                  }
                : item,
            ),
          );
        }
      } catch {
        window.open(fallbackUrl, "_blank", "noopener,noreferrer");
      } finally {
        setCheckingInId(null);
      }
    },
    [checkingInId],
  );

  // One-click account link: reads the dashboard JWT from local browser storage
  // for the clicked connection, or opens the account selector when multiple
  // live accounts exist across local browser profiles
  const handleLinkProviderToken = useCallback(
    async (connectionId: any, provider: any) => {
      if (linkingId) return;

      setLinkingId(connectionId);
      setErrors((prev) => ({ ...prev, [connectionId]: null }));

      try {
        const clickedConn = connections.find((c) => c.id === connectionId);
        const response = await fetch("/api/provider-link/browser", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connectionId, provider }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(translate(data.error || data.message || "Browser token linking failed"));
        }

        if (data.status === "multiple" && Array.isArray(data.candidates) && data.candidates.length > 0) {
          setBrowserPickerState({
            connectionId,
            provider,
            candidates: data.candidates,
            selectedFingerprints: data.candidates.map((c: BrowserAccountCandidate) => c.fingerprint),
            submitting: false,
            error: null,
            warning: typeof data.warning === "string" ? data.warning : null,
          });
          return;
        }

        if (data.status !== "linked") {
          throw new Error(data.message || translate("No login token found in local browser storage"));
        }

        const targetId =
          typeof data.connectionId === "string" && data.connectionId.trim()
            ? data.connectionId.trim()
            : connectionId;
        const refreshedConnections = (await fetchConnections()) || [];
        await fetchQuota(targetId, provider, { force: true });
        setLastUpdated(new Date());

        const targetConn = refreshedConnections.find((c) => c.id === targetId);
        const redirectNotice = getBrowserLinkRedirectNotice(
          connectionId,
          targetId,
          clickedConn,
          targetConn,
        );
        if (redirectNotice) {
          setErrors((prev) => ({ ...prev, [connectionId]: redirectNotice }));
          return;
        }

        if (targetId !== connectionId) {
          selectGroupAccount(provider, targetId);
        }
        setLinkedFlashId(targetId);
        window.setTimeout(() => setLinkedFlashId((prev) => (prev === targetId ? null : prev)), 2500);
      } catch (error: any) {
        setErrors((prev) => ({
          ...prev,
          [connectionId]: translate(error?.message || "Browser token linking failed"),
        }));
      } finally {
        setLinkingId(null);
      }
    },
    [connections, fetchConnections, fetchQuota, linkingId, selectGroupAccount],
  );

  const toggleBrowserCandidate = useCallback((fingerprint: string) => {
    setBrowserPickerState((prev) => {
      if (!prev || prev.submitting) return prev;
      const exists = prev.selectedFingerprints.includes(fingerprint);
      const selectedFingerprints = exists
        ? prev.selectedFingerprints.filter((item) => item !== fingerprint)
        : [...prev.selectedFingerprints, fingerprint];
      return { ...prev, selectedFingerprints, error: null };
    });
  }, []);

  const handleConfirmSingleBrowserAccount = useCallback(
    async (fingerprint: string) => {
      if (!browserPickerState || browserPickerState.submitting) return;
      const { connectionId, provider } = browserPickerState;
      setBrowserPickerState((prev) => (prev ? { ...prev, submitting: true, error: null } : prev));

      try {
        const response = await fetch("/api/provider-link/browser", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connectionId, provider, fingerprint }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(translate(data.error || data.message || "Browser token linking failed"));
        }
        if (data.status !== "linked") {
          throw new Error(data.message || translate("Browser token linking failed"));
        }

        setBrowserPickerState(null);
        setErrors((prev) => ({ ...prev, [connectionId]: null }));
        await fetchConnections();
        await fetchQuota(connectionId, provider, { force: true });
        setLastUpdated(new Date());
        setLinkedFlashId(connectionId);
        window.setTimeout(() => setLinkedFlashId((prev) => (prev === connectionId ? null : prev)), 2500);
      } catch (error: any) {
        setBrowserPickerState((prev) =>
          prev ? { ...prev, submitting: false, error: translate(error?.message || "Browser token linking failed") } : prev,
        );
      }
    },
    [browserPickerState, fetchConnections, fetchQuota],
  );

  const handleImportSelectedBrowserAccounts = useCallback(async () => {
    if (!browserPickerState || browserPickerState.submitting) return;
    const { connectionId, provider, selectedFingerprints } = browserPickerState;
    if (selectedFingerprints.length === 0) {
      setBrowserPickerState((prev) =>
        prev ? { ...prev, error: translate("Select at least one account") } : prev,
      );
      return;
    }

    setBrowserPickerState((prev) => (prev ? { ...prev, submitting: true, error: null } : prev));

    try {
      const response = await fetch("/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionId,
          provider,
          action: "import_accounts",
          fingerprints: selectedFingerprints,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(translate(data.error || "Browser token linking failed"));
      }
      if (data.status !== "imported") {
        throw new Error(data.message || translate("Browser token linking failed"));
      }

      const targetIds = Array.isArray(data.connectionIds) && data.connectionIds.length > 0
        ? data.connectionIds
        : [connectionId];
      const primaryId = data.primaryConnectionId || targetIds[0] || connectionId;

      setBrowserPickerState(null);
      setErrors((prev) => {
        const next = { ...prev, [connectionId]: null };
        for (const id of targetIds) next[id] = null;
        return next;
      });
      await fetchConnections();
      if (primaryId) {
        selectGroupAccount(provider, primaryId);
        setLinkedFlashId(primaryId);
        window.setTimeout(() => setLinkedFlashId((prev) => (prev === primaryId ? null : prev)), 2500);
      }
      await Promise.all(
        targetIds.map((id: string) => fetchQuota(id, provider, { force: true })),
      );
      setLastUpdated(new Date());
    } catch (error: any) {
      setBrowserPickerState((prev) =>
        prev ? { ...prev, submitting: false, error: translate(error?.message || "Browser token linking failed") } : prev,
      );
    }
  }, [browserPickerState, fetchConnections, fetchQuota, selectGroupAccount]);

  const handleLinkSession = useCallback(async () => {
    if (!sessionPromptState || sessionPromptState.submitting) return;
    const { connectionId, provider, session } = sessionPromptState;
    if (!session.trim()) {
      setSessionPromptState((prev) =>
        prev ? { ...prev, error: translate("Paste the dashboard session cookie first") } : prev,
      );
      return;
    }

    setSessionPromptState((prev) => (prev ? { ...prev, submitting: true, error: null } : prev));
    try {
      const response = await fetch("/api/provider-link/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId, provider, session }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.status !== "linked") {
        throw new Error(data.message || translate("Session linking failed"));
      }

      setSessionPromptState(null);
      setErrors((prev) => ({ ...prev, [connectionId]: null }));
      await fetchConnections();
      await fetchQuota(connectionId, provider, { force: true });
      setLastUpdated(new Date());
      setLinkedFlashId(connectionId);
      window.setTimeout(() => setLinkedFlashId((prev) => (prev === connectionId ? null : prev)), 2500);
    } catch (error: any) {
      setSessionPromptState((prev) =>
        prev ? { ...prev, submitting: false, error: translate(error?.message || "Session linking failed") } : prev,
      );
    }
  }, [sessionPromptState, fetchConnections, fetchQuota]);

  // Claude grants already arrive with the usage read; no extra fetch
  const handleViewClaudeResets = useCallback((connection: any, resetCredits: any) => {
    setResetCreditsState({ connection, loading: false, error: null, data: { kind: "claude", ...resetCredits } });
  }, []);

  const handleViewCodexResetCredits = useCallback(async (connection: any) => {
    setResetCreditsState({ connection, loading: true, error: null, data: null });
    try {
      let result: any = null;
      if (connection?.authType === "local_agent") {
        try {
          const fresh = await fetchLocalAgentQuota("codex", true);
          result = fresh?.raw?.resetCredits || quotaData[connection.id]?.raw?.resetCredits || { availableCount: 0, credits: [] };
        } catch (localError) {
          const cached = quotaData[connection.id]?.raw?.resetCredits;
          if (!cached) throw localError;
          result = cached;
        }
      } else {
        const response = await fetch(`/api/usage/${connection.id}/codex-reset-credits`, { cache: "no-store" });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(json.error || json.message || "Failed to load Codex reset credits");
        }
        result = json;
      }
      const credits = Array.isArray(result.credits) ? [...result.credits] : [];
      credits.sort((a, b) => {
        const aTime = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.POSITIVE_INFINITY;
        const bTime = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.POSITIVE_INFINITY;
        return aTime - bTime;
      });
      setResetCreditsState({ connection, loading: false, error: null, data: { ...result, credits } });
    } catch (error) {
      setResetCreditsState({
        connection,
        loading: false,
        error: (typeof error === "string" ? error : error?.message) || "Failed to load Codex reset credits",
        data: null,
      });
    }
  }, [quotaData]);

  const handleDeleteConnection = useCallback(
    async (conn: QuotaConnection) => {
      const id = conn.id;
      // Name the account in the prompt so grouped cards cannot delete the wrong one
      const label = getConnectionLabel(conn) || translate("this account");
      if (!confirm(`${translate("Delete this connection?")}\n${label}`)) return;
      setDeletingId(id);
      try {
        const res = await fetch(`/api/providers/${id}`, { method: "DELETE" });
        if (res.ok) {
          setQuotaData((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });
          setLoading((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });
          setErrors((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });

          if (typeof window !== "undefined") {
            try {
              const cache = getQuotaCache();
              if (cache[id]) {
                delete cache[id];
                window.localStorage.setItem(
                  QUOTA_CACHE_KEY,
                  JSON.stringify(cache),
                );
              }
            } catch (e) {
              console.error("Error deleting cache entry:", e);
            }
          }

          await fetchConnections();
        }
      } catch (error) {
        console.error("Error deleting connection:", error);
      } finally {
        setDeletingId(null);
      }
    },
    [fetchConnections],
  );

  const handleToggleConnectionActive = useCallback(
    async (id: any, isActive: any) => {
      setTogglingId(id);
      try {
        const res = await fetch(`/api/providers/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isActive }),
        });
        if (res.ok) {
          setQuotaData((prev) => {
            const next = { ...prev };
            return next;
          });
          await fetchConnections();
        }
      } catch (error) {
        console.error("Error updating connection status:", error);
      } finally {
        setTogglingId(null);
      }
    },
    [fetchConnections],
  );

  const handleUpdateConnection = useCallback(
    async (formData: any) => {
      if (!selectedConnection?.id) return;
      const connectionId = selectedConnection.id;
      const provider = selectedConnection.provider;
      try {
        const res = await fetch(`/api/providers/${connectionId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(formData),
        });
        if (res.ok) {
          await fetchConnections();
          setShowEditModal(false);
          setSelectedConnection(null);
          if (USAGE_SUPPORTED_PROVIDERS.includes(provider)) {
            await fetchQuota(connectionId, provider);
          }
        }
      } catch (error) {
        console.error("Error saving connection:", error);
      }
    },
    [selectedConnection, fetchConnections, fetchQuota],
  );

  useEffect(() => {
    let cancelled = false;
    fetch("/api/proxy-pools?isActive=true", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.proxyPools) {
          setProxyPools(data.proxyPools);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshAll = useCallback(async (force: boolean = false) => {
    if (refreshingAll) return;

    setRefreshingAll(true);
    setCountdown(60);

    // Throttle Claude: poll its quota every Nth auto-tick (manual force bypasses)
    const tick = (tickCountRef.current += 1);
    const claudeEvery = Math.round(CLAUDE_REFRESH_INTERVAL_MS / REFRESH_INTERVAL_MS);
    try {
      const allConnections = await fetchConnections();
      if (!allConnections) return;
      const targetConnections = allConnections.filter((conn) =>
        matchesQuotaAccountFilter(conn, accountFilter) &&
        shouldFetchQuotaConnection(conn, visibleIdsRef.current, force, tick, claudeEvery),
      );

      setErrors((prev) => filterQuotaStateByConnections(prev, allConnections));
      setQuotaData((prev) => filterQuotaStateByConnections(prev, allConnections));

      await fetchQuotasWithLimit(targetConnections, (id, provider) =>
        fetchQuota(id, provider, { force }),
      );

      setLastUpdated(new Date());
    } catch (error) {
      console.error("Error refreshing all providers:", error);
    } finally {
      setRefreshingAll(false);
    }
  }, [accountFilter, refreshingAll, fetchConnections, fetchQuota]);

  useEffect(() => {
    let cancelled = false;
    const initializeData = async () => {
      if (!initialSnapshot) {
        setConnectionsLoading(true);
      }
      fetchedIdsRef.current.clear();
      const allConnections = await fetchConnections({
        onProviderConnections: (partialConnections, partialTotals) => {
          if (cancelled) return;
          setConnections(partialConnections);
          setTotals(partialTotals);
          setConnectionsLoading(false);
          const partialCached = filterQuotaStateByConnections(getQuotaCache(), partialConnections);
          setQuotaData((prev) => ({ ...partialCached, ...prev }));
        },
      });
      if (cancelled) return;
      setConnectionsLoading(false);
      if (!allConnections) return;

      // Hydrate cached quotas first so the sidebar summary and counts show immediately
      const cached = filterQuotaStateByConnections(getQuotaCache(), allConnections);
      setErrors((prev) => filterQuotaStateByConnections(prev, allConnections));
      setQuotaData((prev) => ({ ...cached, ...prev }));
    };

    initializeData();
    return () => {
      cancelled = true;
    };
  }, [fetchConnections, initialSnapshot]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = window.localStorage.getItem(AUTO_REFRESH_STORAGE_KEY);
    setAutoRefresh(stored === null ? true : stored === "true");
    setHasHydratedAutoRefresh(true);
  }, []);

  // Persist auto-refresh preference
  useEffect(() => {
    if (typeof window === "undefined" || !hasHydratedAutoRefresh) return;
    window.localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, String(autoRefresh));
  }, [autoRefresh, hasHydratedAutoRefresh]);

  // Hydrate the remembered account tab of each grouped provider card
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY);
      if (raw) setActiveAccountByProvider(JSON.parse(raw));
    } catch (e) {
      console.error("Error reading active account tab:", e);
    }
  }, []);

  // Load auto-ping per-connection configs
  useEffect(() => {
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : {}))
      .then((s: any) => {
        setAutoPingConfigs({
          claude: s?.claudeAutoPing || {},
          codex: s?.codexAutoPing || {},
        });
        setQuotaVisibility(s?.quotaVisibility || {});
      })
      .catch(() => {});
  }, []);

  const handleSaveAutoPing = useCallback(async (connectionId: any, provider: any, { reactive, schedule }: { reactive: any; schedule: any }) => {
    const settingsKey = AUTO_PING_SETTINGS_KEYS[provider];
    if (!settingsKey) return;

    const previous = autoPingConfigs;
    const prevCfg = autoPingConfigs[provider] || {};
    const nextProviderCfg = {
      ...prevCfg,
      connections: { ...(prevCfg.connections || {}), [connectionId]: reactive },
      schedules: { ...(prevCfg.schedules || {}), [connectionId]: schedule },
    };
    const nextConfigs = { ...autoPingConfigs, [provider]: nextProviderCfg };
    setAutoPingConfigs(nextConfigs);

    try {
      const r = await fetch("/api/settings", { cache: "no-store" });
      const s = r.ok ? await r.json() : {};
      const fullCfg = {
        ...(s[settingsKey] || {}),
        connections: nextProviderCfg.connections,
        schedules: nextProviderCfg.schedules,
      };
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [settingsKey]: fullCfg }),
      });
    } catch {
      setAutoPingConfigs(previous);
    }
  }, [autoPingConfigs]);

  const updateQuotaVisibility = useCallback(async (nextVisibility: any, previousVisibility: any) => {
    setQuotaVisibility(nextVisibility);
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quotaVisibility: nextVisibility }),
      });
      if (!response.ok) throw new Error("Failed to update quota visibility");
    } catch (error) {
      console.error("Error updating quota visibility:", error);
      setQuotaVisibility(previousVisibility);
    }
  }, []);

  const handleHideQuota = useCallback((provider: string, quota: any) => {
    const key = getQuotaVisibilityKey(quota);
    if (!provider || !key) return;

    const previous = quotaVisibility;
    const providerVisibility: { hidden?: string[] } = previous[provider] || {};
    const hidden = new Set<string>(providerVisibility.hidden || []);
    hidden.add(key);
    if (provider === "antigravity") {
      if (key === "gemini") {
        for (const k of hidden) {
          if (k.startsWith("gemini-") && !k.includes("image")) hidden.delete(k);
        }
      } else if (key === "claude") {
        for (const k of hidden) {
          if (k.startsWith("claude-")) hidden.delete(k);
        }
      }
    }
    const next = {
      ...previous,
      [provider]: {
        ...providerVisibility,
        hidden: [...hidden],
      },
    };
    updateQuotaVisibility(next, previous);
  }, [quotaVisibility, updateQuotaVisibility]);

  const handleShowQuota = useCallback((provider: string, quota: any) => {
    const key = getQuotaVisibilityKey(quota);
    if (!provider || !key) return;

    const previous = quotaVisibility;
    const providerVisibility: { hidden?: string[] } = previous[provider] || {};
    const hidden = new Set<string>(providerVisibility.hidden || []);
    hidden.delete(key);
    if (provider === "antigravity") {
      if (key === "gemini") {
        for (const k of hidden) {
          if (k.startsWith("gemini-") && !k.includes("image")) hidden.delete(k);
        }
      } else if (key === "claude") {
        for (const k of hidden) {
          if (k.startsWith("claude-")) hidden.delete(k);
        }
      }
    }
    const next = {
      ...previous,
      [provider]: {
        ...providerVisibility,
        hidden: [...hidden],
      },
    };
    updateQuotaVisibility(next, previous);
  }, [quotaVisibility, updateQuotaVisibility]);

  // Auto-refresh interval
  useEffect(() => {
    if (!hasHydratedAutoRefresh || !autoRefresh) {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      if (countdownRef.current) {
        clearInterval(countdownRef.current);
        countdownRef.current = null;
      }
      return;
    }

    // Main refresh interval
    intervalRef.current = setInterval(() => {
      refreshAll();
    }, REFRESH_INTERVAL_MS);

    // Countdown interval
    countdownRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) return 60;
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, [autoRefresh, refreshAll, hasHydratedAutoRefresh]);

  // Pause auto-refresh when tab is hidden (Page Visibility API)
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
        if (countdownRef.current) {
          clearInterval(countdownRef.current);
          countdownRef.current = null;
        }
      } else if (autoRefresh && hasHydratedAutoRefresh) {
        // Resume auto-refresh when tab becomes visible
        intervalRef.current = setInterval(() => refreshAll(), REFRESH_INTERVAL_MS);
        countdownRef.current = setInterval(() => {
          setCountdown((prev) => (prev <= 1 ? 60 : prev - 1));
        }, 1000);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [autoRefresh, refreshAll, hasHydratedAutoRefresh]);

  const sortedConnections = useMemo(
    () =>
      sortVisibleConnections(
        connections,
        quotaData,
        sortMode === "expiring",
        "all",
        "default",
      ),
    [connections, quotaData, sortMode],
  );

  // Accounts of the same provider merge into one tabbed group card. Grouping
  // is by provider key (first-seen order preserved) so the group stays whole
  // even when expiring-first sorting would interleave accounts of a provider.
  const groupedConnections = useMemo(() => {
    const groups = new Map<string, QuotaConnection[]>();
    for (const conn of sortedConnections) {
      const key = conn.provider || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(conn);
    }
    return Array.from(groups.entries()).map(([provider, conns]) => ({ provider, conns }));
  }, [sortedConnections]);

  // Providers matching the search box, one row per provider
  const searchedGroups = useMemo(() => {
    return searchQuotaGroups(groupedConnections, searchQuery, providerLabel);
  }, [groupedConnections, searchQuery]);

  const focusedGroups = useMemo(
    () => searchedGroups.filter((group) => !focusProvider || group.provider === focusProvider),
    [searchedGroups, focusProvider],
  );
  const groupsByAccountStatus = useMemo(
    () => ({
      all: focusedGroups,
      active: focusedGroups.flatMap((group) => {
        const conns = group.conns.filter((conn) => matchesQuotaAccountFilter(conn, "active"));
        return conns.length ? [{ ...group, conns }] : [];
      }),
      inactive: focusedGroups.flatMap((group) => {
        const conns = group.conns.filter((conn) => matchesQuotaAccountFilter(conn, "inactive"));
        return conns.length ? [{ ...group, conns }] : [];
      }),
    }),
    [focusedGroups],
  );
  const scopedGroups = groupsByAccountStatus[accountFilter];
  const accountCounts = Object.fromEntries(
    ACCOUNT_FILTER_OPTIONS.map(({ value }) => [
      value,
      getQuotaSummaryConnections(groupsByAccountStatus[value], sourceView, statusFilter, quotaData, errors).length,
    ]),
  ) as Record<QuotaAccountFilter, number>;

  const statusMeta = useMemo(
    () => filterQuotaGroupsByStatus(scopedGroups, statusFilter, quotaData, errors).map((group) => ({
      group,
      source: getQuotaSource(group.provider),
    })),
    [scopedGroups, statusFilter, quotaData, errors],
  );

  const sourceCounts: Record<QuotaSourceView, number> = { all: 0, builtin: 0, browser: 0, local_agent: 0 };
  for (const { group, source } of statusMeta) {
    sourceCounts[source] += group.conns.length;
    sourceCounts.all += group.conns.length;
  }

  const statusCounts = Object.fromEntries(
    (["all", "critical", "balance", "window", "query-error"] as const).map((filter) => [
      filter,
      getQuotaSummaryConnections(scopedGroups, sourceView, filter, quotaData, errors).length,
    ]),
  );

  const matchingGroups = statusMeta
    .filter(({ source }) => sourceView === "all" || source === sourceView)
    .map(({ group }) => group);
  if (sortMode === "critical") {
    const priority = (group: QuotaGroup) =>
      Number(!matchesQuotaStatusFilter("critical", group.conns, quotaData, errors));
    matchingGroups.sort((a, b) => priority(a) - priority(b));
  }

  const sourceViewSlice = paginateItems(matchingGroups, viewPage, pageSize);

  // Accounts of the drill-down provider after search and sort
  const focusGroup = focusProvider
    ? groupedConnections.find((group) => group.provider === focusProvider) || null
    : null;
  const focusConnections = useMemo(() => {
    if (!focusGroup) return [] as QuotaConnection[];
    const list = statusMeta.find(({ group, source }) =>
      group.provider === focusGroup.provider && (sourceView === "all" || source === sourceView),
    )?.group.conns || [];
    if (focusSort === "default") return list;
    return [...list].sort((a, b) => {
      const diff =
        getConnectionQuotaRemaining(a, quotaData) - getConnectionQuotaRemaining(b, quotaData);
      return focusSort === "remaining-asc" ? diff : -diff;
    });
  }, [focusGroup, statusMeta, sourceView, focusSort, quotaData]);
  const focusSlice = paginateItems(focusConnections, focusPage, pageSize);

  const summaryConnections = flattenQuotaGroups(matchingGroups);

  // Effective selected account of a provider group, falls back to the first
  // account when nothing (or a stale id) is remembered for this provider
  const resolveGroupActiveConn = (conns: QuotaConnection[]): QuotaConnection => {
    const storedId = activeAccountByProvider[conns[0]?.provider || ""];
    return conns.find((c) => c.id === storedId) || conns[0];
  };

  // Connections currently on screen, used for lazy loading, auto-refresh and bulk actions
  const visibleConnections = focusGroup ? focusSlice.items : flattenQuotaGroups(sourceViewSlice.items);
  const visibleIdsKey = visibleConnections.map((conn) => String(conn.id)).sort().join(",");

  useEffect(() => {
    const ids = visibleIdsKey ? visibleIdsKey.split(",") : [];
    visibleIdsRef.current = new Set(ids);

    if (connectionsLoading || ids.length === 0) return;
    const pending: QuotaConnection[] = [];
    for (const conn of visibleConnections) {
      const id = String(conn.id);
      if (fetchedIdsRef.current.has(id)) continue;
      if (isQuotaEntryFresh(id, quotaDataRef.current)) {
        // Skip duplicate fetch on fast tab switches while cached data is still fresh
        fetchedIdsRef.current.add(id);
        continue;
      }
      pending.push(conn);
    }
    if (pending.length === 0) return;

    let cancelled = false;
    fetchQuotasWithLimit(pending, fetchQuota).then(() => {
      if (!cancelled) setLastUpdated(new Date());
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleIdsKey, connectionsLoading, fetchQuota]);

  // Back to the first page whenever the list scope changes
  const resetPaging = useCallback(() => {
    setViewPage(1);
    setFocusPage(1);
    setOpenMenuId(null);
  }, []);

  const changeSourceView = (view: QuotaSourceView) => {
    setSourceView(view);
    setFocusProvider(null);
    resetPaging();
  };

  const changePageSize = (size: number) => {
    setPageSize(size);
    resetPaging();
    try {
      window.localStorage.setItem(QUOTA_VIEW_PAGE_SIZE_STORAGE_KEY, String(size));
    } catch {
      // Ignore storage write failures
    }
  };

  const openFocusProvider = (provider: string) => {
    setFocusProvider(provider);
    setFocusSort("default");
    setFocusPage(1);
    setOpenMenuId(null);
  };

  const bulkSetActive = useCallback(
    async (targetIds: any[], isActive: boolean) => {
      if (!targetIds.length || bulkToggling) return;
      setBulkToggling(true);
      try {
        await Promise.all(
          targetIds.map((id) =>
            fetch(`/api/providers/${id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ isActive }),
            }),
          ),
        );
        await fetchConnections();
      } catch (error) {
        console.error("Error bulk toggling connections:", error);
      } finally {
        setBulkToggling(false);
      }
    },
    [bulkToggling, fetchConnections],
  );

  const bulkAccounts = bulkScope === "page" ? visibleConnections : summaryConnections;
  const disableIds: string[] = [];
  const enableIds: string[] = [];
  for (const conn of bulkAccounts) {
    if (conn.authType === "local_agent" || errors[conn.id] || loading[conn.id]) continue;
    const availability = getQuotaAvailabilityRank(conn, quotaData);
    if (conn.isActive !== false && availability === 1) disableIds.push(conn.id);
    if (conn.isActive === false && availability === 0) enableIds.push(conn.id);
  }

  // Group chip shows the most urgent status among the accounts plus how many
  // accounts share it (e.g. "Critical 1/2").
  const getGroupStatus = (conns: QuotaConnection[]): { label: string; tone: string } => {
    const statuses = conns.map((c) =>
      getQuotaAccountStatus(c, quotaData[c.id], errors[c.id]),
    );
    const worst = statuses.reduce((acc, s) =>
      GROUP_TONE_SEVERITY[s.tone] < GROUP_TONE_SEVERITY[acc.tone] ? s : acc,
    );
    const sameTone = statuses.filter((s) => s.tone === worst.tone).length;
    return { label: `${worst.label} ${sameTone}/${statuses.length}`, tone: worst.tone };
  };

  // Kiro-only per-account badges (auth method, region, test status, ARN copy).
  // Shared by the standalone card header and the grouped card body.
  const renderKiroBadges = (conn: QuotaConnection) => {
    if (conn.provider !== "kiro") return null;
    const isInactive = conn.isActive === false;
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <span className="rounded-full bg-brand-500/10 px-2 py-0.5 text-[10px] font-semibold text-brand-600 dark:text-brand-300">
          {kiroMethodLabel(conn)}
        </span>
        {kiroRegion(conn) && (
          <span className="rounded-full bg-info-soft px-2 py-0.5 text-[10px] font-semibold text-info">
            {kiroRegion(conn)}
          </span>
        )}
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            isInactive
              ? "bg-surface-2 text-text-muted"
              : conn.testStatus === "active" || conn.testStatus === "success"
                ? "bg-success-soft text-success"
                : conn.testStatus === "error" || conn.testStatus === "expired" || conn.testStatus === "unavailable"
                  ? "bg-danger-soft text-danger"
                  : "bg-surface-2 text-text-muted"
          }`}
        >
          {isInactive ? translate("disabled") : translate(conn.testStatus || "unknown")}
        </span>
        {conn.providerSpecificData?.profileArn && (
          <button
            type="button"
            onClick={() => copy(conn.providerSpecificData.profileArn, conn.id)}
            title={conn.providerSpecificData.profileArn}
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-border-subtle px-2 py-0.5 text-[10px] text-text-muted transition-colors hover:text-primary"
          >
            <span className="material-symbols-outlined text-[12px]">
              {copied === conn.id ? "check" : "content_copy"}
            </span>
            <code className="truncate font-mono">
              {conn.providerSpecificData.profileArn}
            </code>
          </button>
        )}
      </div>
    );
  };

  // Page of the account tabs of a grouped row, follows the selected account by default
  const getAccountTabPage = (provider: string, conns: QuotaConnection[], activeConn: QuotaConnection): number => {
    const totalPages = Math.max(1, Math.ceil(conns.length / ACCOUNT_TAB_PAGE_SIZE));
    const activeIndex = Math.max(0, conns.findIndex((c) => c.id === activeConn.id));
    const stored = accountPageByProvider[provider];
    return Math.min(stored ?? Math.floor(activeIndex / ACCOUNT_TAB_PAGE_SIZE) + 1, totalPages);
  };

  // Inline account pills of a grouped row, with a mini pager once the group is large
  const renderAccountTabs = (provider: string, conns: QuotaConnection[], activeConn: QuotaConnection) => {
    const totalPages = Math.max(1, Math.ceil(conns.length / ACCOUNT_TAB_PAGE_SIZE));
    const page = getAccountTabPage(provider, conns, activeConn);
    const visible = conns.slice((page - 1) * ACCOUNT_TAB_PAGE_SIZE, page * ACCOUNT_TAB_PAGE_SIZE);
    const setPage = (next: number) =>
      setAccountPageByProvider((prev) => ({ ...prev, [provider]: next }));

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {visible.map((c) => {
          const st = getQuotaAccountStatus(c, quotaData[c.id], errors[c.id]);
          const isActive = c.id === activeConn.id;
          const tabSecondary = getConnectionSecondaryLabel(c);
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => selectGroupAccount(provider, c.id)}
              title={`${getConnectionLabel(c) || providerLabel(provider)}${tabSecondary ? ` · ${tabSecondary}` : ""} · ${st.label}`}
              aria-pressed={isActive}
              className={`inline-flex h-6 min-w-0 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                isActive
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border-subtle bg-surface-2 text-text-muted hover:text-text-main"
              }`}
            >
              <span className={`size-1.5 shrink-0 rounded-full ${dotToneClass(st.tone)}`} />
              <span className="max-w-[240px] truncate">{getConnectionLabel(c) || translate("Account")}</span>
            </button>
          );
        })}
        {conns.length > ACCOUNT_DRILLDOWN_THRESHOLD && (
          <span className="inline-flex items-center gap-1 pl-1 text-[11px] tabular-nums text-text-muted">
            <button
              type="button"
              onClick={() => setPage(page - 1)}
              disabled={page <= 1}
              aria-label={translate("Prev")}
              className="flex h-5 w-5 items-center justify-center rounded border border-border-subtle bg-surface-2 text-text-main disabled:opacity-35"
            >
              ‹
            </button>
            <span>{page}/{totalPages}</span>
            <button
              type="button"
              onClick={() => setPage(page + 1)}
              disabled={page >= totalPages}
              aria-label={translate("Next")}
              className="flex h-5 w-5 items-center justify-center rounded border border-border-subtle bg-surface-2 text-text-main disabled:opacity-35"
            >
              ›
            </button>
          </span>
        )}
      </div>
    );
  };

  // Quota body of one account: rings, bars or balance, plus hidden rows to restore
  const renderQuotaBody = (conn: QuotaConnection) => {
    const quota = quotaData[conn.id];
    const isLoading = loading[conn.id];
    const error = errors[conn.id];
    const isZcode = conn.localAgentId === "zcode";
    const showZcodeCached = isZcode && quota?.isCachedSnapshot === true;
    const isAntigravity = conn.provider === "antigravity" ||
      conn.localAgentId === "antigravity" || conn.localAgentId === "antigravity_ide";
    const pendingPlans = isZcode ? quota?.raw?.pendingPlans ?? [] : [];
    const rawQuotas = quota?.quotas || [];
    const visibleQuotas = filterQuotasByVisibility(conn.provider, rawQuotas, quotaVisibility);
    const hiddenQuotaRows = getHiddenQuotaRows(conn.provider, rawQuotas, quotaVisibility);
    const isU1s1 = conn.provider === "u1s1" || conn.provider === "u1s1-cn";
    const isWorkBuddy = conn.localAgentId === "workbuddy" || conn.localAgentId === "workbuddy_cn";
    const isMiniMax = conn.localAgentId === "minimaxcode";
    const isDualModeAgent = isWorkBuddy || isMiniMax;
    const isTrae = conn.localAgentId === "trae" || conn.localAgentId === "trae_cn";
    const isCodex = conn.provider === "codex" || conn.localAgentId === "codex";
    // Built-in providers and local agents use the bar layout; only browser-linked rows may still ring
    const isLocalAgentRow = conn.authType === "local_agent";
    const isBuiltinProvider = getQuotaSource(conn.provider) === "builtin";

    const agentAuth = getDualModeAgentAuth(conn, quota);
    const agentMode: LocalAgentAccessMode = agentAuth?.mode === "browser" ? "browser" : "desktop";
    const modeBusy =
      Boolean(isLoading) ||
      switchingModeId === conn.id ||
      checkingInId === conn.id ||
      disconnectingAuthId === conn.id;
    const modeAuthorizedTip = isMiniMax
      ? translate("Using saved MiniMax Code browser authorization without opening the MiniMax app")
      : translate("Using saved browser authorization without opening WorkBuddy");

    return (
      <div className="min-w-0">
        {isDualModeAgent && (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div
              role="radiogroup"
              aria-label={isMiniMax ? translate("MiniMax Code access mode") : translate("WorkBuddy access mode")}
              className="inline-flex h-8 items-center rounded-lg border border-border-subtle bg-surface-2 p-0.5 text-[11px]"
            >
              <button
                type="button"
                role="radio"
                aria-checked={agentMode === "desktop"}
                disabled={modeBusy}
                onClick={() => handleSwitchDualAgentMode(conn, "desktop")}
                className={`inline-flex h-full items-center gap-1 whitespace-nowrap rounded-md px-2.5 font-medium transition-colors disabled:opacity-60 ${
                  agentMode === "desktop"
                    ? "bg-surface text-text-main shadow-xs"
                    : "text-text-muted hover:text-text-main"
                }`}
              >
                <span className="material-symbols-outlined text-[13px]">desktop_windows</span>
                <span>{translate("Desktop client")}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={agentMode === "browser"}
                disabled={modeBusy}
                onClick={() => handleSwitchDualAgentMode(conn, "browser")}
                className={`inline-flex h-full items-center gap-1 whitespace-nowrap rounded-md px-2.5 font-medium transition-colors disabled:opacity-60 ${
                  agentMode === "browser"
                    ? "bg-surface text-text-main shadow-xs"
                    : "text-text-muted hover:text-text-main"
                }`}
              >
                <span className="material-symbols-outlined text-[13px]">language</span>
                <span>{translate("Browser auth")}</span>
              </button>
            </div>
            {agentMode === "browser" && agentAuth?.authorized && (
              <span
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-[11px] text-text-main"
                title={
                  agentAuth.accountLabel
                    ? `${agentAuth.accountLabel} · ${modeAuthorizedTip}`
                    : modeAuthorizedTip
                }
              >
                <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
                <span className="max-w-[140px] truncate font-medium">
                  {agentAuth.accountLabel || translate("Authorized")}
                </span>
                <Tooltip text={translate("Disconnect browser authorization")}>
                  <button
                    type="button"
                    onClick={() => handleDisconnectDualAgentAuth(conn)}
                    disabled={modeBusy}
                    aria-label={translate("Disconnect browser authorization")}
                    className="ml-0.5 inline-flex size-4 items-center justify-center rounded text-text-muted transition-colors hover:bg-surface-3 hover:text-danger disabled:opacity-50"
                  >
                    <span className={`material-symbols-outlined text-[13px] ${disconnectingAuthId === conn.id ? "animate-pulse" : ""}`}>
                      close
                    </span>
                  </button>
                </Tooltip>
              </span>
            )}
          </div>
        )}
        {(pendingPlans.length === 0 || rawQuotas.length > 0 || isLoading || error) && (
          <QuotaDialPanel
            quotas={visibleQuotas}
            message={quota?.message}
            noteType={quota?.noteType}
            clientOffline={quota?.raw?.clientOffline === true}
            usageSummary={quota?.usageSummary}
            providerName={providerLabel(conn.provider)}
            error={error || (isTrae && traeNeedsLogin(conn.id) ? traeLoginMessage : undefined)}
            loading={isLoading}
            layout="row"
            preferBars={isLocalAgentRow || isBuiltinProvider || isU1s1 || isWorkBuddy || isMiniMax || isTrae || isZcode}
            showCachedLabel={showZcodeCached || (isTrae && quota?.isCachedSnapshot === true)}
            amountFirst={isU1s1 || isWorkBuddy || isMiniMax || isTrae || isZcode}
            timeKind={isU1s1 ? "token-expiry" : (isTrae || isMiniMax) ? "expiry" : isWorkBuddy ? "credit-cycle" : (isAntigravity || isCodex) ? "explicit-reset" : "reset"}
            onHideQuota={(quotaRow) => handleHideQuota(conn.provider, quotaRow)}
          />
        )}
        {isCodex && !isLoading && !error && quota && (rawQuotas.length > 0 || Boolean(quota?.raw?.resetCredits)) && (
          <CodexResetCreditsBar
            quota={quota}
            disabled={deletingId === conn.id || togglingId === conn.id || Boolean(resettingLimitId)}
            loading={resettingLimitId === conn.id}
            onUseCredit={() => setResetConfirmState({ connection: conn, resetCreditCount: getCodexResetCreditCount(quota) })}
            onViewDetails={() => handleViewCodexResetCredits(conn)}
          />
        )}
        {!isLoading && pendingPlans.map((plan, index) => {
          const started = hasZcodePlanStarted(plan);
          const status = translate(started ? "Awaiting balance sync" : "Pending activation");
          return (
            <div key={`${plan.name}-${index}`} className="space-y-1 py-1 text-xs">
              <div className="flex items-center justify-between gap-2 font-semibold text-text-main">
                <span>{plan.name}</span>
                {!started && <span className="tabular-nums">100%</span>}
              </div>
              <div
                role="progressbar"
                aria-label={`${plan.name} · ${status}`}
                aria-valuenow={started ? undefined : 100}
                className="h-1.5 overflow-hidden rounded-full bg-surface-3"
              >
                {!started && <div className="h-full w-full bg-primary" />}
              </div>
              <div className="flex flex-wrap gap-x-2 text-text-muted">
                <span className="whitespace-nowrap">
                  {status}{!started && plan.startsAt && ` ${formatResetTimeDisplay(plan.startsAt)}`}
                </span>
                {plan.expiresAt && (
                  <span className="whitespace-nowrap">
                    {translate("Expires At")} {formatResetTimeDisplay(plan.expiresAt)}
                  </span>
                )}
                {showZcodeCached && visibleQuotas.length === 0 && index === 0 && (
                  <span className="whitespace-nowrap">· {translate("Cached")}</span>
                )}
              </div>
            </div>
          );
        })}
        {isDualModeAgent &&
          !isLoading &&
          agentMode === "desktop" &&
          ((isWorkBuddy && quota?.raw?.clientOffline === true) ||
            (isMiniMax && rawQuotas.length === 0 && (quota?.noteType === "auth" || quota?.noteType === "credentials"))) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-text-muted">
            <button
              type="button"
              disabled={modeBusy}
              onClick={() => handleSwitchDualAgentMode(conn, "browser")}
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[14px]">language</span>
              {translate("Switch to Browser auth (no client needed)")}
            </button>
          </div>
        )}
        {hiddenQuotaRows.length > 0 && (
          <div className="mt-2 flex min-w-0 items-center gap-1.5 text-[11px] text-text-muted">
            <span className="material-symbols-outlined shrink-0 text-[14px]">visibility_off</span>
            <span className="shrink-0">{translate("Hidden:")}</span>
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap">
              {hiddenQuotaRows.map((quotaRow) => (
                <button
                  key={getQuotaVisibilityKey(quotaRow)}
                  type="button"
                  onClick={() => handleShowQuota(conn.provider, quotaRow)}
                  className="shrink-0 rounded-md border border-border-subtle bg-surface-2 px-1.5 py-0.5 transition-colors hover:text-text-main"
                  title={translate("Show this quota row")}
                >
                  + {quotaRow.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  // Compute the last-updated tooltip used on refresh triggers
  const getUpdatedTooltip = (): string =>
    `${translate("Updated")} ${lastUpdated ? translate(getRelativeTime(lastUpdated)) : "-"}`;

  // Check in every pending account of the given browser authorized rows, one at a time
  const handleCheckinAll = async (conns: QuotaConnection[]) => {
    for (const conn of conns) {
      if (!CHECKIN_PROVIDERS.has(conn.provider)) continue;
      const ui = getXingchiapiCheckinUiState(false, quotaData[conn.id], loading[conn.id], errors[conn.id]);
      if (ui.canCheckin) await handleProviderCheckin(conn.id, conn.provider);
    }
  };

  const countPendingCheckins = (conns: QuotaConnection[]): number =>
    conns.filter(
      (conn) =>
        CHECKIN_PROVIDERS.has(conn.provider) &&
        getXingchiapiCheckinUiState(false, quotaData[conn.id], loading[conn.id], errors[conn.id]).canCheckin,
    ).length;

  // Always visible primary actions plus an overflow menu of the rest
  const renderRowActions = (conn: QuotaConnection, groupSize: number, showExpand: boolean) => {
    const quota = quotaData[conn.id];
    const isLoading = loading[conn.id];
    const isCodex = conn.provider === "codex";
    const claudeReset = conn.provider === "claude" ? quota?.raw?.resetCredits : null;
    const resetLabel = isCodex ? "Codex reset credit" : "Claude limit reset";
    const resetCreditCount = getCodexResetCreditCount(quota);
    const isResettingLimit = resettingLimitId === conn.id;
    const rowBusy =
      deletingId === conn.id ||
      togglingId === conn.id ||
      isResettingLimit ||
      checkingInId === conn.id ||
      linkingId === conn.id;
    if (conn.authType === "local_agent") {
      const checkedIn = quota?.raw?.checkin?.done === true && quota.raw.checkinDate === getLocalDateKey();
      const isWorkBuddyAgent = conn.localAgentId === "workbuddy" || conn.localAgentId === "workbuddy_cn";
      const isMiniMaxAgent = conn.localAgentId === "minimaxcode";
      const isDualMode = isWorkBuddyAgent || isMiniMaxAgent;
      const dualAuth = getDualModeAgentAuth(conn, quota);
      const dualMode: LocalAgentAccessMode = dualAuth?.mode === "browser" ? "browser" : "desktop";
      const stackDualActions = isDualMode && dualMode === "browser" && conn.canCheckin;
      const actionHeightClass = stackDualActions
        ? "h-7 w-full justify-center whitespace-nowrap"
        : "h-8 whitespace-nowrap";
      const busy =
        isLoading ||
        Boolean(checkingInId) ||
        disconnectingAuthId === conn.id ||
        switchingModeId === conn.id;

      const checkinButtonNode = conn.localAgentId !== "zcode" && conn.canCheckin && !(conn.localAgentId === "trae_cn" && traeNeedsLogin(conn.id)) ? (
        checkedIn ? (
          <span className={`inline-flex ${actionHeightClass} cursor-default items-center gap-1 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-400`}>
            <span className="material-symbols-outlined text-[14px]">check_circle</span>
            {translate("Checked in today")}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => handleLocalAgentCheckin(conn)}
            disabled={busy}
            aria-label={translate("Check in now")}
            className={`inline-flex ${actionHeightClass} items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <span className={`material-symbols-outlined text-[14px] ${checkingInId === conn.id ? "animate-spin" : ""}`}>
              {checkingInId === conn.id ? "progress_activity" : "event_available"}
            </span>
            {translate("Check in now")}
          </button>
        )
      ) : null;

      const dualAuthActionNode =
        isDualMode && dualMode === "browser" ? (
          <Tooltip
            text={
              isMiniMaxAgent
                ? translate("Sign in via browser to query and check in without opening MiniMax Code")
                : translate("Sign in via browser to query and check in without opening WorkBuddy")
            }
            className={stackDualActions ? "w-full" : ""}
          >
            <button
              type="button"
              onClick={() => openDualModeAuthModal(conn)}
              disabled={busy}
              aria-label={
                dualAuth?.authorized || dualAuth?.expired
                  ? translate("Re-authorize")
                  : translate("Sign in via browser")
              }
              className={`inline-flex ${actionHeightClass} items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs text-text-main transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <span className="material-symbols-outlined text-[14px]">passkey</span>
              {dualAuth?.authorized || dualAuth?.expired
                ? translate("Re-authorize")
                : translate("Sign in via browser")}
            </button>
          </Tooltip>
        ) : null;

      return (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {stackDualActions ? (
            // Match browser-linked card layout so stacked check-in and auth controls never narrow the quota grid
            <div className="flex flex-col items-stretch gap-1.5" data-testid="workbuddy-actions-vertical-stack">
              {checkinButtonNode}
              {dualAuthActionNode}
            </div>
          ) : (
            <>
              {checkinButtonNode}
              {dualAuthActionNode}
            </>
          )}
          <Tooltip text={`${translate("Refresh quota")} · ${getUpdatedTooltip()}`}>
            <button
              type="button"
              onClick={() => refreshProvider(conn.id, conn.provider)}
              disabled={isLoading || checkingInId === conn.id || switchingModeId === conn.id}
              aria-label={translate("Refresh quota")}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-text-muted transition-colors hover:text-text-main disabled:opacity-50"
            >
              <span className={`material-symbols-outlined text-[15px] ${isLoading ? "animate-spin" : ""}`}>refresh</span>
            </button>
          </Tooltip>
        </div>
      );
    }
    const isSessionRow = SESSION_LINK_PROVIDERS.has(conn.provider || "");
    const checkinUi = CHECKIN_PROVIDERS.has(conn.provider)
      ? getXingchiapiCheckinUiState(checkingInId === conn.id, quota, isLoading, errors[conn.id])
      : isSessionRow
        ? getU1s1CheckinUiState(conn, quota)
        : null;
    const menuOpen = openMenuId === conn.id;
    const isBrowserRow = BROWSER_LINK_PROVIDERS.has(conn.provider || "");
    const refreshTooltip = `${translate("Refresh quota")} · ${getUpdatedTooltip()}`;
    const canAutoPing = Boolean(AUTO_PING_SETTINGS_KEYS[conn.provider]) && conn.authType === "oauth";
    const hasResetEntry = isCodex || Boolean(claudeReset);
    const hasResetButton = Boolean(claudeReset);
    const menuItemClass =
      "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-text-main transition-colors hover:bg-surface-2 disabled:opacity-50";

    const stackCheckinAndSync = Boolean(checkinUi && isBrowserRow);
    const primaryActionHeight = stackCheckinAndSync
      ? "h-7 w-full justify-center whitespace-nowrap"
      : "h-8 whitespace-nowrap";
    const primaryTooltipClass = stackCheckinAndSync ? "w-full" : "";

    const checkinNode = checkinUi
      ? checkinUi.checkedInToday
        ? (
          <Tooltip text={checkinUi.tooltip} className={primaryTooltipClass}>
            <span
              aria-label={checkinUi.ariaLabel}
              className={`inline-flex ${primaryActionHeight} cursor-default items-center gap-1 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-400`}
            >
              <span className="material-symbols-outlined text-[14px]">check_circle</span>
              {translate("Checked in today")}
            </span>
          </Tooltip>
        )
        : (
          <Tooltip text={checkinUi.tooltip} className={primaryTooltipClass}>
            <button
              type="button"
              onClick={() => {
                if (isSessionRow) {
                  handleOpenSessionDashboard(conn);
                  return;
                }
                handleProviderCheckin(conn.id, conn.provider);
              }}
              disabled={isLoading || rowBusy || (!isSessionRow && !checkinUi.canCheckin)}
              aria-label={checkinUi.ariaLabel}
              className={`inline-flex ${primaryActionHeight} items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <span className={`material-symbols-outlined text-[14px] ${checkingInId === conn.id ? "animate-spin" : ""}`}>
                {checkingInId === conn.id ? "progress_activity" : "event_available"}
              </span>
              {translate("Check in now")}
            </button>
          </Tooltip>
        )
      : null;

    const syncNode = isBrowserRow
      ? (
        <Tooltip text={translate("Link account from browser")} className={primaryTooltipClass}>
          <button
            type="button"
            onClick={() => handleLinkProviderToken(conn.id, conn.provider)}
            disabled={isLoading || rowBusy}
            aria-label={translate("Link provider account")}
            className={`inline-flex ${primaryActionHeight} items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs text-text-main transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <span className={`material-symbols-outlined text-[14px] ${linkingId === conn.id ? "animate-spin" : ""}`}>
              {linkingId === conn.id ? "progress_activity" : linkedFlashId === conn.id ? "check_circle" : "passkey"}
            </span>
            {linkedFlashId === conn.id ? translate("Authorized") : translate("Sync authorization")}
          </button>
        </Tooltip>
      )
      : null;

    return (
      <div className="relative flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {showExpand && (
          <button
            type="button"
            onClick={() => openFocusProvider(conn.provider || "")}
            className="inline-flex h-8 items-center rounded-lg border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
          >
            {translate("Expand all")} {groupSize} →
          </button>
        )}
        {hasResetButton && (
          <Tooltip
            text={translate(
              resetCreditCount > 0
                ? claudeReset
                  ? `Use your reset now (${resetCreditCount} left, use by ${formatCreditDate(claudeReset.expiresAt)}) · refills ${formatClaudeResetClears(claudeReset.clears)}`
                  : `Use one ${resetLabel}. Available: ${resetCreditCount}`
                : `No ${resetLabel}s available`,
            )}
          >
            <button
              type="button"
              onClick={() => setResetConfirmState({ connection: conn, resetCreditCount })}
              disabled={resetCreditCount <= 0 || isLoading || rowBusy}
              aria-label={translate(
                resetCreditCount > 0
                  ? `Use one ${resetLabel}. ${resetCreditCount} available.`
                  : `No ${resetLabel}s available`,
              )}
              className={`inline-flex h-8 min-w-8 items-center justify-center gap-0.5 rounded-lg border px-2 text-[11px] font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                resetCreditCount > 0
                  ? "border-primary/30 bg-primary/5 text-primary hover:bg-primary/10"
                  : "border-border-subtle bg-surface-2 text-text-muted"
              }`}
            >
              <span className={`material-symbols-outlined text-[14px] ${isResettingLimit ? "animate-spin" : ""}`}>
                {isResettingLimit ? "progress_activity" : "restart_alt"}
              </span>
              <span>{resetCreditCount}</span>
            </button>
          </Tooltip>
        )}
        {stackCheckinAndSync ? (
          // Stack check-in above sync authorization so the middle quota column keeps room
          <div className="flex flex-col items-stretch gap-1.5" data-testid="row-actions-vertical-stack">
            {checkinNode}
            {syncNode}
          </div>
        ) : (
          <>
            {checkinNode}
            {syncNode}
          </>
        )}
        {!isBrowserRow && (
          <Tooltip text={refreshTooltip}>
            <button
              type="button"
              onClick={() => refreshProvider(conn.id, conn.provider)}
              disabled={isLoading || rowBusy}
              aria-label={translate("Refresh quota")}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-text-muted transition-colors hover:text-text-main disabled:opacity-50"
            >
              <span className={`material-symbols-outlined text-[15px] ${isLoading ? "animate-spin" : ""}`}>refresh</span>
            </button>
          </Tooltip>
        )}
        <button
          type="button"
          onClick={() => setOpenMenuId(menuOpen ? null : conn.id)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={translate("More actions")}
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-text-muted transition-colors hover:text-text-main"
        >
          <span className="material-symbols-outlined text-[16px]">more_horiz</span>
        </button>
        {menuOpen && (
          <>
            <button
              type="button"
              className="fixed inset-0 z-30 cursor-default bg-transparent"
              aria-label={translate("Close menu")}
              onClick={() => setOpenMenuId(null)}
            />
            <div className="absolute right-0 top-9 z-40 w-48 rounded-xl border border-border-subtle bg-surface p-1 shadow-[var(--shadow-elevated)]">
              {isBrowserRow && (
                <button
                  type="button"
                  className={menuItemClass}
                  disabled={isLoading || rowBusy}
                  title={refreshTooltip}
                  onClick={() => {
                    setOpenMenuId(null);
                    refreshProvider(conn.id, conn.provider);
                  }}
                >
                  <span className={`material-symbols-outlined text-[14px] text-text-muted ${isLoading ? "animate-spin" : ""}`}>
                    refresh
                  </span>
                  {translate("Refresh quota")}
                </button>
              )}
              {isSessionRow && (
                <button
                  type="button"
                  className={menuItemClass}
                  onClick={() => {
                    setOpenMenuId(null);
                    setSessionPromptState({
                      connectionId: conn.id,
                      provider: conn.provider,
                      session: "",
                      submitting: false,
                      error: null,
                    });
                  }}
                >
                  <span className="material-symbols-outlined text-[14px] text-text-muted">content_paste</span>
                  {translate("Paste session")}
                </button>
              )}
              {hasResetEntry && (
                <button
                  type="button"
                  className={menuItemClass}
                  onClick={() => {
                    setOpenMenuId(null);
                    if (isCodex) handleViewCodexResetCredits(conn);
                    else handleViewClaudeResets(conn, claudeReset);
                  }}
                >
                  <span className="material-symbols-outlined text-[14px] text-text-muted">schedule</span>
                  {translate(isCodex ? "View Codex reset credit expiry" : "View Claude Code reset expiry")}
                </button>
              )}
              {canAutoPing && (
                <button
                  type="button"
                  className={menuItemClass}
                  onClick={() => {
                    setOpenMenuId(null);
                    setScheduleConnection(conn);
                  }}
                >
                  <span className="material-symbols-outlined text-[14px] text-text-muted">bolt</span>
                  {translate("Configure auto-ping")}
                </button>
              )}
              <button
                type="button"
                className={menuItemClass}
                disabled={rowBusy}
                onClick={() => {
                  setOpenMenuId(null);
                  setSelectedConnection(conn);
                  setShowEditModal(true);
                }}
              >
                <span className="material-symbols-outlined text-[14px] text-text-muted">edit</span>
                {translate("Edit connection")}
              </button>
              <button
                type="button"
                className={menuItemClass}
                disabled={rowBusy}
                onClick={() => {
                  setOpenMenuId(null);
                  handleToggleConnectionActive(conn.id, !(conn.isActive ?? true));
                }}
              >
                <span className="material-symbols-outlined text-[14px] text-text-muted">power_settings_new</span>
                {translate((conn.isActive ?? true) ? "Disable connection" : "Enable connection")}
              </button>
              <button
                type="button"
                className={menuItemClass}
                onClick={() => {
                  setOpenMenuId(null);
                  toggleProviderCollapse(conn.provider || "");
                }}
              >
                <span className="material-symbols-outlined text-[14px] text-text-muted">visibility_off</span>
                {translate("Collapse card")}
              </button>
              <div className="my-1 border-t border-border-subtle" />
              <button
                type="button"
                className={`${menuItemClass} !text-danger hover:!bg-danger-soft`}
                disabled={rowBusy}
                onClick={() => {
                  setOpenMenuId(null);
                  handleDeleteConnection(conn);
                }}
              >
                <span className={`material-symbols-outlined text-[14px] ${deletingId === conn.id ? "animate-pulse" : ""}`}>delete</span>
                {translate("Delete connection")}
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  const renderKimiFreeBadge = (conn: QuotaConnection) => {
    const freeTip = getKimiFreeTierTooltip(conn, quotaData[conn.id]);
    if (!freeTip) return null;
    return (
      <Tooltip text={freeTip}>
        <span
          className={`inline-flex cursor-help items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${chipToneClass("warn")}`}
          aria-label={`FREE: ${freeTip}`}
        >
          <span className="material-symbols-outlined text-[13px] leading-none" aria-hidden="true">error</span>
          FREE
        </span>
      </Tooltip>
    );
  };

  const renderClientOfflineBadge = (conn: QuotaConnection) => {
    const entry = quotaData[conn.id];
    const agCached = entry?.isCachedSnapshot && (conn.provider === "antigravity" ||
      conn.localAgentId === "antigravity" || conn.localAgentId === "antigravity_ide");
    const offlineBadge = agCached
      ? { label: translate("Cached"), tooltip: translate("The quota query failed") }
      : getClientOfflineBadgeInfo(entry);
    if (!offlineBadge) return null;
    return (
      <Tooltip text={offlineBadge.tooltip}>
        <span
          className="inline-flex cursor-help items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-text-muted"
          aria-label={`${offlineBadge.label}: ${offlineBadge.tooltip}`}
        >
          <span className="material-symbols-outlined text-[13px] leading-none" aria-hidden="true">error_outline</span>
          {offlineBadge.label}
        </span>
      </Tooltip>
    );
  };

  const renderDualModeAuthBadge = (conn: QuotaConnection) => {
    const dualAuth = getDualModeAgentAuth(conn, quotaData[conn.id]);
    const isMiniMax = conn.localAgentId === "minimaxcode";
    const isWorkBuddy = conn.localAgentId === "workbuddy" || conn.localAgentId === "workbuddy_cn";
    if (!isMiniMax && !isWorkBuddy) return null;
    const mode: LocalAgentAccessMode = dualAuth?.mode === "browser" ? "browser" : "desktop";
    if (mode === "desktop") {
      return (
        <Tooltip
          text={
            isMiniMax
              ? translate("Using local MiniMax Code credentials on this machine")
              : translate("Using the running WorkBuddy desktop app for quota checks and check-in")
          }
        >
          <span className="inline-flex cursor-help items-center gap-1 whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-text-muted">
            <span className="material-symbols-outlined text-[13px] leading-none" aria-hidden="true">desktop_windows</span>
            {translate("Desktop app")}
          </span>
        </Tooltip>
      );
    }
    if (dualAuth?.authorized) {
      const authorizedHint = isMiniMax
        ? translate("Using saved MiniMax Code browser authorization without opening the MiniMax app")
        : translate("Using saved browser authorization without opening WorkBuddy");
      const tip = dualAuth.accountLabel
        ? `${dualAuth.accountLabel} · ${authorizedHint}`
        : authorizedHint;
      return (
        <Tooltip text={tip}>
          <span className="inline-flex cursor-help items-center gap-1 whitespace-nowrap rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-medium text-success">
            <span className="material-symbols-outlined text-[13px] leading-none" aria-hidden="true">verified_user</span>
            {translate("Clientless")}
          </span>
        </Tooltip>
      );
    }
    if (dualAuth?.expired) {
      return (
        <Tooltip text={translate("Browser authorization expired, sign in again to continue using Browser mode")}>
          <span className={`inline-flex cursor-help items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${chipToneClass("warn")}`}>
            <span className="material-symbols-outlined text-[13px] leading-none" aria-hidden="true">warning</span>
            {translate("Auth expired")}
          </span>
        </Tooltip>
      );
    }
    return (
      <Tooltip
        text={
          isMiniMax
            ? translate("Sign in via browser to query quotas and check in without opening MiniMax Code")
            : translate("Sign in via browser to query quotas and check in without WorkBuddy")
        }
      >
        <span className={`inline-flex cursor-help items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${chipToneClass("warn")}`}>
          <span className="material-symbols-outlined text-[13px] leading-none" aria-hidden="true">key</span>
          {translate("Auth needed")}
        </span>
      </Tooltip>
    );
  };

  // Collapsed provider: one slim line with an expand action
  const renderCollapsedRow = (provider: string, conns: QuotaConnection[]) => {
    const status = conns.length > 1
      ? getGroupStatus(conns)
      : getQuotaAccountStatus(conns[0], quotaData[conns[0].id], errors[conns[0].id]);
    const collapsedConn = conns.length > 1 ? resolveGroupActiveConn(conns) : conns[0];
    return (
      <div
        key={provider}
        className="flex items-center justify-between gap-3 rounded-[14px] border border-border-subtle bg-surface px-5 py-2.5 opacity-80 shadow-[var(--shadow-soft)]"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded">
            {renderQuotaProviderIcon(provider, 24)}
          </div>
          <span className="truncate text-xs font-semibold text-text-main">{providerLabel(provider)}</span>
          {conns.length > 1 ? (
            <span className="shrink-0 rounded-full border border-border-subtle bg-surface-2 px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
              ×{conns.length}
            </span>
          ) : null}
          <span className="shrink-0 text-[11px] text-text-subtle">{translate("Collapsed")}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${chipToneClass(status.tone)}`}>
            <span className={`size-1.5 rounded-full ${dotToneClass(status.tone)}`} />
            {status.label}
          </span>
          {renderKimiFreeBadge(collapsedConn)}
          {renderDualModeAuthBadge(collapsedConn)}
          {renderClientOfflineBadge(collapsedConn)}
          <button
            type="button"
            onClick={() => toggleProviderCollapse(provider)}
            aria-label={translate("Expand card")}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 px-2 text-[11px] font-medium text-text-muted transition-colors hover:text-text-main"
          >
            <span className="material-symbols-outlined text-[13px]">visibility</span>
            {translate("Expand")}
          </button>
        </div>
      </div>
    );
  };

  // One provider row: identity | metrics | actions. accountMode renders a single account of a drill-down
  const renderProviderRow = (provider: string, conns: QuotaConnection[], accountMode = false) => {
    if (!accountMode && collapsedProviders[provider]) return renderCollapsedRow(provider, conns);

    const grouped = conns.length > 1 && !accountMode;
    const activeConn = grouped ? resolveGroupActiveConn(conns) : conns[0];
    const status = grouped
      ? getGroupStatus(conns)
      : getQuotaAccountStatus(activeConn, quotaData[activeConn.id], errors[activeConn.id]);
    const isInactive = activeConn.isActive === false;
    const secondary = getConnectionSecondaryLabel(activeConn);
    const title = accountMode
      ? getConnectionLabel(activeConn) || providerLabel(provider)
      : providerLabel(provider);
    const subtitle = accountMode
      ? secondary
      : grouped
        ? secondary
        : [getConnectionLabel(activeConn), secondary].filter(Boolean).join(" · ");
    const showExpand = grouped && conns.length > ACCOUNT_DRILLDOWN_THRESHOLD;

    return (
      <article
        key={accountMode ? activeConn.id : provider}
        className={`@container rounded-[14px] border border-border-subtle bg-surface px-5 py-4 shadow-[var(--shadow-soft)] transition-colors hover:border-border-hover ${
          isInactive ? "opacity-60" : ""
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-4 @[640px]:grid @[640px]:grid-cols-[192px_minmax(0,1fr)_auto] @[640px]:items-center @[640px]:gap-5">
          <div className="order-1 flex min-w-0 flex-1 items-start gap-3 @[640px]:flex-none">
            <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl">
              {renderQuotaProviderIcon(provider, 36)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="truncate text-sm font-semibold text-text-main">{title}</h3>
                {grouped ? (
                  <span className="shrink-0 rounded-full border border-border-subtle bg-surface-2 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-text-muted">
                    ×{conns.length}
                  </span>
                ) : null}
              </div>
              {subtitle ? (
                <p className="mt-0.5 truncate text-xs text-text-muted" title={subtitle}>{subtitle}</p>
              ) : null}
              {renderKiroBadges(activeConn)}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${chipToneClass(status.tone)}`}>
                  <span className={`size-1.5 rounded-full ${dotToneClass(status.tone)}`} />
                  {status.label}
                </span>
                {renderKimiFreeBadge(activeConn)}
                {renderDualModeAuthBadge(activeConn)}
                {renderClientOfflineBadge(activeConn)}
                {activeConn.providerSpecificData?.quotaOnly === true && (
                  <span className="inline-flex items-center rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                    {translate("Quota only")}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="order-3 basis-full min-w-0 space-y-2.5 @[640px]:order-2 @[640px]:basis-auto">
            {grouped && renderAccountTabs(provider, conns, activeConn)}
            {renderQuotaBody(activeConn)}
          </div>

          <div className="order-2 shrink-0 @[640px]:order-3">
            {renderRowActions(activeConn, conns.length, showExpand)}
          </div>
        </div>
      </article>
    );
  };

  const renderLocalAgentEmptyState = () => (
    <div className="rounded-[14px] border border-dashed border-border-subtle bg-surface px-6 py-10 text-center">
      <span className="material-symbols-outlined text-[32px] text-text-subtle">terminal</span>
      <h3 className="mt-2 text-sm font-semibold text-text-main">{translate("No local Agent quota data found")}</h3>
      <p className="mx-auto mt-1 max-w-md text-xs text-text-muted">
        {translate("Orlaya checks supported local Agent tools on this machine. Sign in to an Agent first, then refresh quotas.")}
      </p>
    </div>
  );

  const renderBrowserEmptyGuide = () => (
    <div className="rounded-[14px] border border-dashed border-border-subtle bg-surface px-6 py-10 text-center">
      <span className="material-symbols-outlined text-[32px] text-text-subtle">language</span>
      <h3 className="mt-2 text-sm font-semibold text-text-main">{translate("No browser-authorized sites connected yet")}</h3>
    </div>
  );

  const loadBrowserPresets = async (presetId?: string) => {
    setBrowserPresetRequest(presetId ?? "status");
    setBrowserPresetError(null);
    try {
      const response = await fetch("/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(presetId ? { action: "add-preset", presetId } : { action: "preset-status" }),
      });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.imported)) throw new Error();
      setImportedBrowserPresets(result.imported);
      if (presetId) await fetchConnections();
    } catch {
      setBrowserPresetError(presetId ? "Could not add browser quota preset" : "Could not load browser quota presets");
    } finally {
      setBrowserPresetRequest(null);
    }
  };

  const renderEmptyList = () => (
    <div className="rounded-[14px] border border-border-subtle bg-surface px-6 py-10 text-center text-xs text-text-muted">
      {translate("No providers match the current filters")}
    </div>
  );

  const renderLoadingSkeleton = () => (
    <div className="space-y-3" data-testid="quota-loading-skeleton" aria-busy="true">
      <div className="flex items-center gap-2 px-1 text-xs text-text-muted">
        <span className="material-symbols-outlined animate-spin text-[15px] text-primary" aria-hidden="true">
          progress_activity
        </span>
        <span>{translate("Loading...")}</span>
      </div>
      {[0, 1, 2, 3].map((idx) => (
        <div
          key={idx}
          className="@container rounded-[14px] border border-border-subtle bg-surface px-5 py-4 shadow-[var(--shadow-soft)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 @[640px]:grid @[640px]:grid-cols-[192px_minmax(0,1fr)_auto] @[640px]:items-center @[640px]:gap-5">
            <div className="order-1 flex min-w-0 flex-1 items-start gap-3 @[640px]:flex-none">
              <Skeleton className="size-9 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-24 rounded-md" />
                <Skeleton className="h-3 w-32 rounded-md" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
            </div>
            <div className="order-3 basis-full min-w-0 @[640px]:order-2 @[640px]:basis-auto">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2 rounded-xl border border-border-subtle/70 bg-surface-2/40 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <Skeleton className="h-3 w-20 rounded" />
                    <Skeleton className="h-3 w-10 rounded" />
                  </div>
                  <Skeleton className="h-2 w-full rounded-full" />
                </div>
                <div className="space-y-2 rounded-xl border border-border-subtle/70 bg-surface-2/40 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <Skeleton className="h-3 w-24 rounded" />
                    <Skeleton className="h-3 w-10 rounded" />
                  </div>
                  <Skeleton className="h-2 w-full rounded-full" />
                </div>
              </div>
            </div>
            <div className="order-2 flex shrink-0 items-center gap-1.5 @[640px]:order-3">
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="size-8 rounded-lg" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );

  // Drill-down: every account of one provider as its own row, paginated
  const renderFocusView = () => {
    if (connectionsLoading && connections.length === 0) return renderLoadingSkeleton();
    if (!focusGroup) return null;
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-border-subtle bg-surface px-5 py-3 shadow-[var(--shadow-soft)]">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setFocusProvider(null);
                resetPaging();
              }}
              className="inline-flex h-8 items-center rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-text-main transition-colors hover:bg-surface-3"
            >
              ← {translate("Back")}
            </button>
            <h2 className="truncate text-sm font-semibold text-text-main">
              {providerLabel(focusGroup.provider)}
              <span className="ml-2 text-xs font-normal tabular-nums text-text-muted">
                {focusConnections.length} {translate("accounts")}
              </span>
            </h2>
          </div>
          <select
            value={focusSort}
            onChange={(event) => {
              setFocusSort(event.target.value);
              setFocusPage(1);
            }}
            className="h-8 rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs text-text-main outline-none"
            aria-label={translate("Sort accounts")}
          >
            {QUOTA_SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {translate(option.label)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2.5">
          {focusSlice.items.length > 0
            ? focusSlice.items.map((conn) => renderProviderRow(conn.provider || "", [conn], true))
            : renderEmptyList()}
        </div>
        <QuotaPaginationBar
          slice={focusSlice}
          pageSize={pageSize}
          onPageChange={setFocusPage}
          onPageSizeChange={changePageSize}
        />
      </div>
    );
  };

  useEffect(() => {
    const closeBulkMenuOutside = (event: PointerEvent) => {
      const menu = bulkMenuRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false;
      }
    };
    document.addEventListener("pointerdown", closeBulkMenuOutside);
    return () => document.removeEventListener("pointerdown", closeBulkMenuOutside);
  }, []);

  const renderWorkspace = () => {
    if (connectionsLoading && connections.length === 0) {
      return renderLoadingSkeleton();
    }

    const hasEligibleConnections = totals.eligibleConnections > 0;
    const accountStatusCount = connections.filter((conn) => matchesQuotaAccountFilter(conn, accountFilter)).length;
    const hasVisibleConnections = accountStatusCount > 0;
    const emptyState = getConnectionsEmptyMessage(
      { ...totals, providerFilteredConnections: accountStatusCount },
      focusProvider || "all",
      accountFilter,
    );

    if (!connectionsLoading && !hasEligibleConnections) {
      return (
        <div className="mx-auto w-full max-w-7xl p-6 lg:p-10">
          <Card padding="lg">
            <div className="text-center py-12">
              <span className="material-symbols-outlined text-[64px] text-text-muted opacity-20">
                cloud_off
              </span>
              <h3 className="mt-4 text-lg font-semibold text-text-main">
                {translate("No Providers Connected")}
              </h3>
              <p className="mt-2 text-sm text-text-muted max-w-md mx-auto">
                {translate("Connect to providers with OAuth to track your API quota limits and usage.")}
              </p>
            </div>
          </Card>
        </div>
      );
    }

    if (!connectionsLoading && !hasVisibleConnections) {
      return (
        <div className="mx-auto w-full max-w-7xl p-6 lg:p-10">
          <Card padding="lg">
            <div className="text-center py-12">
              <span className="material-symbols-outlined text-[64px] text-text-muted opacity-20">
                {emptyState.icon}
              </span>
              <h3 className="mt-4 text-lg font-semibold text-text-main">
                {emptyState.title}
              </h3>
              <p className="mt-2 text-sm text-text-muted max-w-md mx-auto">
                {emptyState.description}
              </p>
            </div>
          </Card>
        </div>
      );
    }


    if (focusGroup) return renderFocusView();

    const hasSourceConnections = groupedConnections.some(
      (group) => getQuotaSource(group.provider) === sourceView,
    );

    if (sourceView === "local_agent" && sourceViewSlice.total === 0 && !hasSourceConnections) {
      return renderLocalAgentEmptyState();
    }

    if (sourceView === "browser" && sourceViewSlice.total === 0 && !hasSourceConnections) {
      return renderBrowserEmptyGuide();
    }

    const browserConnections = visibleConnections.filter((conn) => getQuotaSource(conn.provider) === "browser");
    const pendingCheckins = countPendingCheckins(browserConnections);

    return (
      <div className="space-y-3">
        {pendingCheckins > 0 && (
          <button
            type="button"
            onClick={() => handleCheckinAll(browserConnections)}
            disabled={Boolean(checkingInId)}
            className="text-xs font-medium text-primary hover:underline disabled:opacity-50"
          >
            {translate("Check in all")} ({pendingCheckins})
          </button>
        )}
        {sourceViewSlice.total === 0
          ? renderEmptyList()
          : sourceViewSlice.items.map((group) => renderProviderRow(group.provider, group.conns))}
        {sourceViewSlice.total > 0 && (
          <QuotaPaginationBar
            slice={sourceViewSlice}
            pageSize={pageSize}
            onPageChange={setViewPage}
            onPageSizeChange={changePageSize}
          />
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {/* Fixed global toolbar stays anchored directly below Header so cards never scroll above it */}
      <div
        data-testid="quota-sticky-toolbar"
        className="shrink-0 border-b border-border-subtle/80 bg-bg relative z-20"
      >
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-4 lg:px-10 lg:py-5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <span className="material-symbols-outlined pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[15px] text-text-subtle">
                search
              </span>
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => {
                  setSearchQuery(event.target.value);
                  resetPaging();
                }}
                placeholder={translate("Search providers or accounts")}
                aria-label={translate("Search providers or accounts")}
                className="h-8 w-48 rounded-lg border border-border-subtle bg-surface pl-8 pr-2.5 text-xs text-text-main outline-none transition-colors placeholder:text-text-subtle focus:border-primary/50 sm:w-56"
              />
            </div>

            {!focusGroup && (
              <label className="flex items-center gap-2 text-xs text-text-muted">
                {translate("Sort")}
                <select
                  value={sortMode}
                  onChange={(event) => {
                    const nextSort = event.target.value as "default" | "critical" | "expiring";
                    setSortMode(nextSort);
                    resetPaging();
                  }}
                  className="h-8 rounded-lg border border-border-subtle bg-surface px-2.5 text-xs text-text-main outline-none transition-colors hover:bg-surface-2"
                  aria-label={translate("Sort providers")}
                >
                  <option value="default">{translate("Default quota order")}</option>
                  <option value="critical">{translate("Critical first")}</option>
                  <option value="expiring">{translate("Next reset first")}</option>
                </select>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {sourceView === "browser" && (
              <button
                type="button"
                onClick={() => {
                  setShowBrowserPresets(true);
                  void loadBrowserPresets();
                }}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-2.5 text-xs text-text-main transition-colors hover:bg-surface-2"
              >
                <span className="material-symbols-outlined text-[14px]" aria-hidden="true">add</span>
                {translate("Import sites")}
              </button>
            )}
            <details
              ref={bulkMenuRef}
              className="group relative shrink-0 text-xs"
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !event.currentTarget.open) return;
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }}
            >
              <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-2.5 text-text-main transition-colors hover:bg-surface-2 group-open:bg-surface-2 [&::-webkit-details-marker]:hidden">
                {translate("Bulk operations")}
                <span className="material-symbols-outlined text-[14px] group-open:rotate-180" aria-hidden="true">
                  expand_more
                </span>
              </summary>
              <div className="absolute start-0 top-full z-20 mt-2 flex w-max max-w-[min(20rem,calc(100vw-3rem))] flex-col gap-2 rounded-xl border border-border-subtle bg-surface p-3 shadow-lg sm:start-auto sm:end-0">
                <div
                  role="group"
                  aria-label={translate("Switch the scope of bulk operations")}
                  className="flex gap-1 rounded-lg bg-surface-2 p-1"
                >
                  {([
                    ["page", "Current page"],
                    ["all", "All matching accounts"],
                  ] as const).map(([scope, label]) => (
                    <button
                      key={scope}
                      type="button"
                      aria-pressed={bulkScope === scope}
                      disabled={bulkToggling}
                      onClick={() => setBulkScope(scope)}
                      className={`flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 ${
                        bulkScope === scope ? "bg-surface font-medium text-text-main shadow-sm" : "text-text-muted hover:text-text-main"
                      }`}
                    >
                      {translate(label)}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={connectionsLoading || bulkToggling || disableIds.length === 0}
                  onClick={() => bulkSetActive(disableIds, false)}
                  className="flex h-8 items-center justify-between gap-3 rounded-lg px-2.5 text-start text-danger enabled:hover:bg-surface-2 disabled:opacity-50"
                >
                  {translate("Disable depleted accounts")}
                  <span className="tabular-nums">{disableIds.length}</span>
                </button>
                <button
                  type="button"
                  disabled={connectionsLoading || bulkToggling || enableIds.length === 0}
                  onClick={() => bulkSetActive(enableIds, true)}
                  className="flex h-8 items-center justify-between gap-3 rounded-lg px-2.5 text-start text-text-main enabled:hover:bg-surface-2 disabled:opacity-50"
                >
                  {translate("Turn on Available")}
                  <span className="tabular-nums">{enableIds.length}</span>
                </button>
              </div>
            </details>
            <div className="flex h-8 shrink-0 items-stretch divide-x divide-border-subtle rounded-lg border border-border-subtle bg-surface text-xs">
              <div className="flex items-center gap-2 px-2.5 text-text-muted">
                <Toggle
                  size="sm"
                  checked={autoRefresh}
                  onChange={setAutoRefresh}
                  aria-label={translate("Auto-refresh")}
                  title={translate("Auto-refresh only reloads the accounts on the current page")}
                />
                <span>{translate("Auto-refresh")}</span>
                {autoRefresh && (
                  <span className="min-w-[3ch] text-end font-medium tabular-nums text-text-muted">
                    {countdown}s
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => refreshAll(true)}
                disabled={refreshingAll}
                className="flex items-center gap-1.5 rounded-e-lg px-2.5 text-text-main transition-colors hover:bg-surface-2 disabled:opacity-50"
                title={`${translate("Refresh all")} · ${getUpdatedTooltip()}`}
              >
                <span className={`material-symbols-outlined text-[14px] ${refreshingAll ? "animate-spin" : ""}`} aria-hidden="true">
                  refresh
                </span>
                <span>{translate("Refresh all")}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable dual-pane workspace below the fixed toolbar */}
      <div
        data-testid="quota-scroll-workspace"
        className="flex-1 min-h-0 overflow-y-auto custom-scrollbar"
      >
        <div className="mx-auto w-full max-w-7xl px-6 pb-8 pt-5 lg:px-10">
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[196px_minmax(0,1fr)]">
            <aside className="space-y-3 xl:sticky xl:top-5 xl:self-start">
              <QuotaSummaryBar
                connections={summaryConnections}
                quotaData={quotaData}
                errors={errors}
                loading={connectionsLoading && connections.length === 0}
              />
              <QuotaSidebar
                accountFilter={accountFilter}
                accountCounts={accountCounts}
                onAccountFilterChange={(filter) => {
                  setAccountFilter(filter);
                  resetPaging();
                }}
                view={sourceView}
                sourceCounts={sourceCounts}
                onViewChange={changeSourceView}
                statusFilter={statusFilter}
                statusCounts={statusCounts}
                onStatusFilterChange={(filter) => {
                  setStatusFilter(filter);
                  setFocusProvider(null);
                  resetPaging();
                }}
                loading={connectionsLoading && connections.length === 0}
              />
            </aside>

            <section className="min-w-0">{renderWorkspace()}</section>
          </div>
        </div>
      </div>

      <ConfirmModal
        isOpen={Boolean(resetConfirmState)}
        onClose={() => {
          if (!resettingLimitId) setResetConfirmState(null);
        }}
        onConfirm={async () => {
          const connection = resetConfirmState?.connection;
          if (!connection) return;
          await handleResetCodexLimit(connection.id, connection.provider);
          setResetConfirmState(null);
        }}
        title={resetConfirmState?.connection?.provider === "claude" ? "Reset Claude limits?" : "Reset Codex limit?"}
        message={resetConfirmState?.connection?.provider === "claude"
          ? `Refills your ${formatClaudeResetClears(quotaData[resetConfirmState.connection.id]?.raw?.resetCredits?.clears)} now for ${getConnectionLabel(resetConfirmState.connection) || "this account"} · your weekly reset day stays ${formatCreditDate(quotaData[resetConfirmState.connection.id]?.raw?.resetCredits?.weeklyResetsAt)}. This cannot be undone. Resets left: ${resetConfirmState.resetCreditCount ?? 0}.`
          : `Use 1 Codex reset credit for ${getConnectionLabel(resetConfirmState?.connection || {}) || "this account"}. This cannot be undone. Remaining credits: ${resetConfirmState?.resetCreditCount ?? 0}.`}
        confirmText={translate("Reset limit")}
        cancelText={translate("Cancel")}
        variant="danger"
        loading={Boolean(resettingLimitId)}
      />

      {resetCreditsState && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-black/15 bg-white shadow-2xl ring-1 ring-black/10 dark:border-white/15 dark:bg-neutral-950 dark:ring-white/10">
            <div className="flex items-start justify-between gap-3 border-b border-black/10 bg-black/[0.03] px-4 py-3 dark:border-white/10 dark:bg-white/[0.04]">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-text-main">
                  {resetCreditsState.data?.kind === "claude" ? "Claude Code Limit Resets" : "Codex Reset Credit Expiry"}
                </h3>
                <p className="mt-0.5 truncate text-xs text-text-muted">
                  {getConnectionLabel(resetCreditsState.connection) || (resetCreditsState.data?.kind === "claude" ? "Claude account" : "Codex account")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetCreditsState(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-black/5 hover:text-text-main dark:hover:bg-white/5"
                aria-label={translate("Close reset credit expiry modal")}
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <div className="max-h-[70vh] overflow-auto bg-white p-4 dark:bg-neutral-950">
              {resetCreditsState.loading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-text-muted">
                  <span className="material-symbols-outlined animate-spin text-[20px]">progress_activity</span>

{translate("Loading reset credits...")}
</div>
              ) : resetCreditsState.error ? (
                <div className="rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger">
                  {resetCreditsState.error}
                </div>
              ) : resetCreditsState.data?.kind === "claude" && resetCreditsState.data.grants?.length ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-xl border border-black/10 bg-black/[0.02] px-3 py-2 text-xs text-text-muted dark:border-white/10 dark:bg-white/[0.03]">
                    <span>{resetCreditsState.data.availableCount ?? 0} reset{resetCreditsState.data.availableCount === 1 ? "" : "s"} left</span>
                    <span>{translate("Weekly reset day:")} {formatCreditDate(resetCreditsState.data.weeklyResetsAt)}</span>
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-black/10 dark:border-white/10">
                    <table className="w-full min-w-[560px] text-left text-sm">
                      <thead className="bg-black/[0.03] text-xs uppercase tracking-wide text-text-muted dark:bg-white/[0.04]">
                        <tr>
                          <th className="px-3 py-2 font-medium">{translate("Reset")}</th>
                          <th className="px-3 py-2 font-medium">{translate("Left")}</th>
                          <th className="px-3 py-2 font-medium">{translate("Refills")}</th>
                          <th className="px-3 py-2 font-medium">{translate("Use By")}</th>
                          <th className="px-3 py-2 font-medium">{translate("Remaining")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(resetCreditsState.data.grants || []).map((grant) => (
                          <tr key={grant.id} className="border-t border-black/5 dark:border-white/5">
                            <td className="px-3 py-2">
                              <div className="text-text-primary">{grant.label || grant.id}</div>
                              <span className="mt-1 inline-block rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                                {translate(claudeGrantStatus(grant))}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-medium tabular-nums text-text-primary">{grant.resetsLeft} / {grant.resetsTotal}</td>
                            <td className="px-3 py-2 text-text-muted">{translate(formatClaudeResetClears(grant.clears))}</td>
                            <td className="px-3 py-2 text-text-primary">{translate(formatCreditDate(grant.endsAt))}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-medium text-text-primary">{formatTimeRemaining(grant.endsAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : resetCreditsState.data?.credits?.length ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-xl border border-black/10 bg-black/[0.02] px-3 py-2 text-xs text-text-muted dark:border-white/10 dark:bg-white/[0.03]">
                    <span>{`${resetCreditsState.data.credits.length} ${resetCreditsState.data.credits.length === 1 ? "reset credit" : "reset credits"}`}</span>
                    <span>{`${resetCreditsState.data.availableCount ?? 0} available`}</span>
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-black/10 dark:border-white/10">
                    <table className="w-full min-w-[560px] text-left text-sm">
                      <thead className="bg-black/[0.03] text-xs uppercase tracking-wide text-text-muted dark:bg-white/[0.04]">
                        <tr>
                          <th className="px-3 py-2 font-medium">{translate("Status")}</th>
                          <th className="px-3 py-2 font-medium">{translate("Granted At")}</th>
                          <th className="px-3 py-2 font-medium">{translate("Expires At")}</th>
                          <th className="px-3 py-2 font-medium">{translate("Remaining")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {resetCreditsState.data.credits.map((credit, index) => (
                          <tr key={`${credit.status}-${credit.expiresAt || index}`} className="border-t border-black/5 dark:border-white/5">
                            <td className="px-3 py-2">
                              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                                {credit.status || "unknown"}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-text-muted">{translate(formatCreditDate(credit.grantedAt))}</td>
                            <td className="px-3 py-2 text-text-main">{translate(formatCreditDate(credit.expiresAt))}</td>
                            <td className="px-3 py-2 font-medium text-text-main">{formatTimeRemaining(credit.expiresAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-black/10 bg-black/[0.02] px-3 py-8 text-center text-sm text-text-muted dark:border-white/10 dark:bg-white/[0.03]">
                  {resetCreditsState.data?.kind === "claude" ? "No limit resets available for this account." : "No reset credit details returned for this account."}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <EditConnectionModal
        isOpen={showEditModal}
        connection={selectedConnection}
        proxyPools={proxyPools}
        onSave={handleUpdateConnection}
        onClose={() => {
          setShowEditModal(false);
          setSelectedConnection(null);
        }}
      />

      {scheduleConnection && (
        <AutoPingScheduleModal
          isOpen={!!scheduleConnection}
          onClose={() => setScheduleConnection(null)}
          connection={scheduleConnection}
          reactive={autoPingConfigs[scheduleConnection.provider]?.connections?.[scheduleConnection.id] === true}
          schedule={autoPingConfigs[scheduleConnection.provider]?.schedules?.[scheduleConnection.id] || null}
          onSave={(result) => handleSaveAutoPing(scheduleConnection.id, scheduleConnection.provider, result)}
        />
      )}

      <Modal
        isOpen={showBrowserPresets}
        onClose={() => {
          if (!browserPresetRequest) setShowBrowserPresets(false);
        }}
        title={translate("Import browser-authorized sites")}
        size="sm"
      >
        <p className="mb-3 text-xs text-text-muted">
          {translate("Add sites here, then sync browser authorization from their quota cards.")}
        </p>
        <ul className="space-y-2">
          {BROWSER_QUOTA_PRESETS.map((preset) => {
            const imported = importedBrowserPresets.includes(preset.id);
            return (
              <li key={preset.id} className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle px-3 py-2">
                <span className="text-sm font-medium">{translate(preset.label)}</span>
                {imported ? (
                  <span className="inline-flex items-center gap-1 text-xs text-success">
                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">check_circle</span>
                    {translate("Imported")}
                  </span>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(browserPresetRequest)}
                    loading={browserPresetRequest === preset.id}
                    onClick={() => void loadBrowserPresets(preset.id)}
                  >
                    {translate("Add")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {browserPresetError && (
          <p role="alert" className="mt-3 text-xs text-danger">{translate(browserPresetError)}</p>
        )}
      </Modal>

      <Modal
        isOpen={!!sessionPromptState}
        onClose={() => {
          if (!sessionPromptState?.submitting) setSessionPromptState(null);
        }}
        title={translate("Link dashboard session")}
        size="lg"
        footer={
          sessionPromptState ? (
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              {!sessionPromptState.submitting && (
                <Button variant="ghost" size="sm" onClick={() => setSessionPromptState(null)}>
                  {translate("Cancel")}
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                loading={sessionPromptState.submitting}
                onClick={handleLinkSession}
              >
                {translate("Link session")}
              </Button>
            </div>
          ) : null
        }
      >
        {sessionPromptState && (
          <div className="space-y-3">
            <p className="text-sm text-text-muted">
              {translate(
                "Sign in to the provider dashboard in your browser, copy the session cookie value from devtools, and paste it here. It is stored on this connection only and used solely to read quota.",
              )}
            </p>
            <textarea
              value={sessionPromptState.session}
              onChange={(event) =>
                setSessionPromptState((prev) =>
                  prev ? { ...prev, session: event.target.value, error: null } : prev,
                )
              }
              placeholder={translate("u1s1_session=...")}
              className="h-24 w-full rounded-xl border border-black/10 bg-black/[0.02] px-3 py-2 font-mono text-xs text-text-primary outline-none focus:border-primary dark:border-white/10 dark:bg-white/[0.03]"
            />
            {sessionPromptState.error && (
              <div className="rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger">
                {sessionPromptState.error}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        isOpen={!!browserPickerState}
        onClose={() => {
          if (!browserPickerState?.submitting) setBrowserPickerState(null);
        }}
        title={translate("Select Browser Account")}
        size="lg"
        footer={
          browserPickerState ? (
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              {!browserPickerState.submitting && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => setBrowserPickerState(null)}
                >
                  {translate("Cancel")}
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                loading={browserPickerState.submitting}
                disabled={browserPickerState.selectedFingerprints.length === 0}
                className="min-w-[176px] shrink-0 whitespace-nowrap"
                onClick={handleImportSelectedBrowserAccounts}
              >
                {translate(
                  browserPickerState.submitting
                    ? "Importing selected accounts..."
                    : "Import selected as switchable cards",
                )}
              </Button>
            </div>
          ) : null
        }
      >
        {browserPickerState && (
          <div className="space-y-3">
            <p className="text-xs text-text-muted">
              {translate("Choose an account to link to this card, or import selected accounts as switchable cards.")}
            </p>
            {browserPickerState.warning && (
              <p className="text-xs text-warning">{translate(browserPickerState.warning)}</p>
            )}
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {browserPickerState.candidates.map((candidate) => {
                const selected = browserPickerState.selectedFingerprints.includes(candidate.fingerprint);
                const primaryName = candidate.username || translate("Account");

                return (
                  <div
                    key={candidate.fingerprint}
                    className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 transition-colors ${
                      selected
                        ? "border-primary/40 bg-primary/5"
                        : "border-black/10 bg-black/[0.02] dark:border-white/10 dark:bg-white/[0.02]"
                    }`}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={browserPickerState.submitting}
                        onChange={() => toggleBrowserCandidate(candidate.fingerprint)}
                        className="mt-1 h-4 w-4 shrink-0 rounded border-black/20 text-primary focus:ring-primary/40"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-text-main">
                            {primaryName}
                          </span>
                          <span className="rounded bg-black/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-text-muted dark:bg-white/[0.08]">
                            {candidate.source}
                          </span>
                          {candidate.linked && (
                            <span className="rounded bg-success-soft px-1.5 py-0.5 text-[10px] font-medium text-success">
                              {translate("Already linked")}
                            </span>
                          )}
                        </div>
                        {candidate.balance !== null && candidate.balance !== undefined && (
                          <div className="mt-0.5 text-xs font-medium text-text-main">
                            {`${Number(candidate.balance).toFixed(2)} ${
                              browserPickerState.provider === "funtoken-api" ? "CNY" : "USD"
                            }`}
                          </div>
                        )}
                      </div>
                    </label>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={browserPickerState.submitting}
                      onClick={() => handleConfirmSingleBrowserAccount(candidate.fingerprint)}
                    >
                      {translate("Link to current card")}
                    </Button>
                  </div>
                );
              })}
            </div>
            {browserPickerState.error && (
              <div className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger">
                {browserPickerState.error}
              </div>
            )}
          </div>
        )}
      </Modal>

      <WorkBuddyAuthModal
        isOpen={!!workBuddyAuthState}
        tool={workBuddyAuthState?.conn.localAgentId ?? null}
        toolLabel={workBuddyAuthState?.conn ? providerLabel(workBuddyAuthState.conn.provider) : undefined}
        onSuccess={handleWorkBuddyAuthSuccess}
        onClose={() => setWorkBuddyAuthState(null)}
      />

      <MiniMaxAuthModal
        isOpen={!!miniMaxAuthState}
        toolLabel={miniMaxAuthState?.conn ? providerLabel(miniMaxAuthState.conn.provider) : undefined}
        initialSite={miniMaxAuthState?.conn ? quotaData[miniMaxAuthState.conn.id]?.raw?.minimaxAuth?.site ?? "cn" : "cn"}
        onSuccess={handleMiniMaxAuthSuccess}
        onClose={() => setMiniMaxAuthState(null)}
      />
    </div>
  );
}
