import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { getStatusVariant as getConnectionStatusVariant } from "@/shared/utils/connectionStatus";
import PropTypes from "prop-types";
import { Toggle, Tooltip } from "@/shared/components";
import { cn } from "@/shared/utils/cn";
import { translate } from "@/i18n/runtime";
import CooldownTimer from "./CooldownTimer";
import CopyProviderKey from "./CopyProviderKey";

function formatRelativeTime(value) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return null;
  const diff = Date.now() - timestamp;
  if (diff < 0) return translate("just now");
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return translate("just now");
  if (diff < hour) return translate(`${Math.floor(diff / minute)}m ago`);
  if (diff < day) return translate(`${Math.floor(diff / hour)}h ago`);
  if (diff < 7 * day) return translate(`${Math.floor(diff / day)}d ago`);
  return new Date(value).toLocaleDateString();
}

export default function ConnectionRow({ connection, proxyPools, isOAuth, isFirst, isLast, onMoveUp, onMoveDown, onToggleActive, onUpdateProxy, onEdit, onDelete, oneByOneStatus = null, autoPing = null }: any) {
  const [showProxyDropdown, setShowProxyDropdown] = useState(false);
  const [updatingProxy, setUpdatingProxy] = useState(false);
  const proxyDropdownRef = useRef(null);
  const proxyBtnRef = useRef(null);
  const [proxyDropdownStyle, setProxyDropdownStyle] = useState(null);

  const proxyPoolMap = new Map((proxyPools || []).map((pool) => [pool.id, pool]));
  const boundProxyPoolId = connection.providerSpecificData?.proxyPoolId || null;
  const boundProxyPool = boundProxyPoolId ? proxyPoolMap.get(boundProxyPoolId) : null;
  const hasLegacyProxy = connection.providerSpecificData?.connectionProxyEnabled === true && !!connection.providerSpecificData?.connectionProxyUrl;
  const hasAnyProxy = !!boundProxyPoolId || hasLegacyProxy;
  const proxyDisplayText = boundProxyPool
    ? translate(`Pool: ${(boundProxyPool as any).name}`)
    : boundProxyPoolId
      ? translate(`Pool: ${boundProxyPoolId} (inactive/missing)`)
      : hasLegacyProxy
        ? translate(`Legacy: ${connection.providerSpecificData?.connectionProxyUrl}`)
        : "";
  const autoPingTooltip = (() => {
    if (!autoPing) return "";
    const activeModes = [];
    if (autoPing.reactiveOn) activeModes.push("On reset");
    if (autoPing.scheduleOn) activeModes.push("Scheduled (" + (autoPing.scheduleSummary || "active") + ")");
    if (activeModes.length > 0) {
      return translate(`Auto-ping active: ${activeModes.join(" + ")}. Click to configure.`);
    }
    return autoPing.provider === "codex"
      ? translate("Auto-starts the next 5h Codex window after reset or on schedule. Click to configure.")
      : translate("Auto-starts a new window on quota reset or fixed schedule. Click to configure.");
  })();

  let maskedProxyUrl = "";
  if ((boundProxyPool as any)?.proxyUrl || connection.providerSpecificData?.connectionProxyUrl) {
    const rawProxyUrl = (boundProxyPool as any)?.proxyUrl || connection.providerSpecificData?.connectionProxyUrl;
    try {
      const parsed = new URL(rawProxyUrl);
      maskedProxyUrl = parsed.protocol + "//" + parsed.hostname + (parsed.port ? ":" + parsed.port : "");
    } catch {
      maskedProxyUrl = rawProxyUrl;
    }
  }

  const noProxyText = (boundProxyPool as any)?.noProxy || connection.providerSpecificData?.connectionNoProxy || "";

  // Render via portal + fixed positioning so ancestor overflow (scrollable
  // connections list) can't clip the dropdown
  const toggleProxyDropdown = () => {
    if (showProxyDropdown) {
      setShowProxyDropdown(false);
      return;
    }
    const rect = proxyBtnRef.current?.getBoundingClientRect();
    if (!rect) {
      setShowProxyDropdown(true);
      return;
    }
    const estimatedHeight = ((proxyPools?.length || 0) + 1) * 30 + 14;
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipUp = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    setProxyDropdownStyle({
      position: "fixed",
      right: window.innerWidth - rect.right,
      ...(flipUp
        ? { bottom: window.innerHeight - rect.top + 4, maxHeight: Math.max(rect.top - 8, 120) }
        : { top: rect.bottom + 4, maxHeight: Math.max(spaceBelow - 8, 120) }),
    });
    setShowProxyDropdown(true);
  };

  // Close dropdown when clicking outside, scrolling, or resizing
  useEffect(() => {
    if (!showProxyDropdown) return;
    const handleClick = (e) => {
      if (
        proxyDropdownRef.current?.contains(e.target) ||
        proxyBtnRef.current?.contains(e.target)
      ) return;
      setShowProxyDropdown(false);
    };
    const close = () => setShowProxyDropdown(false);
    document.addEventListener("mousedown", handleClick);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [showProxyDropdown]);

  const handleSelectProxy = async (poolId) => {
    setUpdatingProxy(true);
    try {
      await onUpdateProxy(poolId === "__none__" ? null : poolId);
    } finally {
      setUpdatingProxy(false);
      setShowProxyDropdown(false);
    }
  };

  const rowAuthType = connection.authType || (isOAuth ? "oauth" : "apikey");
  const isOAuthConnection = rowAuthType === "oauth";
  const isCookieConnection = rowAuthType === "cookie";
  const isQuotaOnly = !isOAuthConnection && !isCookieConnection && connection.providerSpecificData?.quotaOnly === true;
  const authIcon = isCookieConnection ? "cookie" : isOAuthConnection ? "lock" : "key";
  const authLabel = isOAuthConnection ? "OAuth" : isCookieConnection ? "Cookie" : isQuotaOnly ? "Quota only" : "API Key";
  const displayName = connection.name?.trim()
    || connection.email?.trim()
    || connection.displayName?.trim()
    || translate(isOAuthConnection ? "OAuth Account" : isCookieConnection ? "Cookie Account" : "API Key");
  const secondaryDisplayName = connection.name?.trim() && connection.email?.trim() && connection.name.trim() !== connection.email.trim()
    ? connection.email.trim()
    : connection.name?.trim() && connection.displayName?.trim() && connection.name.trim() !== connection.displayName.trim()
      ? connection.displayName.trim()
      : null;

  // Use useState + useEffect for impure Date.now() to avoid calling during render
  const [isCooldown, setIsCooldown] = useState(false);

  // Get earliest model lock timestamp (useEffect handles the Date.now() comparison)
  const modelLockUntil = Object.entries(connection)
    .filter(([k]) => k.startsWith("modelLock_"))
    .map(([, v]) => v)
    .filter(v => !!v)
    .sort()[0] || null;

  useEffect(() => {
    const checkCooldown = () => {
      const until = Object.entries(connection)
        .filter(([k]) => k.startsWith("modelLock_"))
        .map(([, v]) => v)
        .filter(v => v && new Date(v as any).getTime() > Date.now())
        .sort()[0] || null;
      setIsCooldown(!!until);
    };

    checkCooldown();
    const interval = modelLockUntil ? setInterval(checkCooldown, 1000) : null;
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [modelLockUntil]);

  // Determine effective status (override unavailable if cooldown expired)
  const effectiveStatus = (connection.testStatus === "unavailable" && !isCooldown)
    ? "active"  // Cooldown expired -> treat as active
    : connection.testStatus;

  const getStatusVariant = () => getConnectionStatusVariant(connection.isActive, effectiveStatus);

  const getOneByOneVariant = () => {
    if (!oneByOneStatus) return "default";
    if (oneByOneStatus.state === "success") return "success";
    if (oneByOneStatus.state === "failed") return "error";
    if (oneByOneStatus.state === "testing") return "primary";
    return "default";
  };

  const getOneByOneLabel = () => {
    if (!oneByOneStatus) return null;
    if (oneByOneStatus.state === "queued") return "queued";
    if (oneByOneStatus.state === "testing") return "testing";
    if (oneByOneStatus.state === "success") return "success";
    if (oneByOneStatus.state === "failed") return "failed";
    return null;
  };

  const statusLabel = translate(connection.isActive === false ? "disabled" : (effectiveStatus || "Unknown"));
  const statusTagClass = connection.isActive === false
    ? "pa-tag-sm"
    : effectiveStatus === "active"
      ? "pa-tag-sm pa-tag-green"
      : effectiveStatus === "error" || effectiveStatus === "unavailable"
        ? "pa-tag-sm pa-tag-rose"
        : "pa-tag-sm pa-tag-amber";
  const healthPct = connection.isActive === false
    ? 28
    : effectiveStatus === "active"
      ? 100
      : effectiveStatus === "error" || effectiveStatus === "unavailable"
        ? 52
        : 68;
  const oneByOneTagClass = getOneByOneVariant() === "success"
    ? "pa-tag-sm pa-tag-green"
    : getOneByOneVariant() === "error"
      ? "pa-tag-sm pa-tag-rose"
      : "pa-tag-sm pa-tag-blue";
  const lastUsedLabel = formatRelativeTime(connection.lastUsedAt || connection.updatedAt);
  const consecutiveUseCount = Number(connection.consecutiveUseCount || 0);
  // Keep failure details in the metadata row once so Row 1 and Row 2 never repeat the same error
  const oneByOneLabel = getOneByOneLabel();
  const showOneByOneBadge = Boolean(
    oneByOneLabel &&
      !(oneByOneStatus?.state === "failed" && effectiveStatus === "error" && connection.isActive !== false),
  );
  const displayError =
    oneByOneStatus?.state === "testing" || oneByOneStatus?.state === "success"
      ? null
      : oneByOneStatus?.state === "failed"
        ? (oneByOneStatus.error || connection.lastError || null)
        : (connection.isActive !== false ? connection.lastError : null);

  return (
    <div className={cn("pa-conn", connection.isActive === false && "is-disabled")}>
      {/* Priority arrows */}
      <div className="pa-priority">
        <button onClick={onMoveUp} disabled={isFirst} aria-label={translate("Move up")}>
          <span className="material-symbols-outlined">keyboard_arrow_up</span>
        </button>
        <span className="pa-priority-index">#{connection.priority ?? "-"}</span>
        <button onClick={onMoveDown} disabled={isLast} aria-label={translate("Move down")}>
          <span className="material-symbols-outlined">keyboard_arrow_down</span>
        </button>
      </div>

      {/* Credential tile, tinted by auth type */}
      <div className={cn("pa-key-tile", isCookieConnection && "is-cookie", isOAuthConnection && "is-oauth")}>
        <span className="material-symbols-outlined">{authIcon}</span>
      </div>

      <div className="pa-conn-main">
        <div className="pa-conn-name-row">
          <span className="pa-conn-name" title={displayName}>{displayName}</span>
          <span className={statusTagClass}>{statusLabel}</span>
          <span className={isQuotaOnly ? "pa-tag-sm pa-tag-amber" : "pa-tag-sm"}>{translate(authLabel)}</span>
          {hasAnyProxy && <span className="pa-tag-sm pa-tag-blue">{translate("Proxy")}</span>}
          {isCooldown && connection.isActive !== false && <CooldownTimer until={modelLockUntil} />}
          {connection.globalPriority && <span className="pa-tag-sm">{translate("Auto:")} {connection.globalPriority}</span>}
          {showOneByOneBadge && <span className={oneByOneTagClass}>{translate(oneByOneLabel)}</span>}
        </div>

        <div className="pa-conn-meta">
          {rowAuthType === "apikey" && connection.apiKeyMasked && (
            <CopyProviderKey id={connection.id} mask={connection.apiKeyMasked} />
          )}
          {secondaryDisplayName && <span className="pa-conn-sub">{secondaryDisplayName}</span>}
          {lastUsedLabel && (
            <span title={connection.lastUsedAt || connection.updatedAt}>
              {translate("Last used:")} {lastUsedLabel}
            </span>
          )}
          {consecutiveUseCount > 0 && (
            <span>
              {translate("Consecutive uses:")} {consecutiveUseCount}
            </span>
          )}
          <span className="pa-health" title={translate(`Health ${healthPct}%`)}>
            <i style={{ width: healthPct + "%" }} />
          </span>
          {displayError && (
            <span
              className="pa-tag-sm pa-tag-rose"
              title={translate(displayError)}
              style={{ maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis" }}
            >
              {translate(displayError)}
            </span>
          )}
        </div>

        {hasAnyProxy && (
          <div className="pa-conn-extra">
            <span title={proxyDisplayText}>{proxyDisplayText}</span>
            {maskedProxyUrl && <code>{maskedProxyUrl}</code>}
            {noProxyText && <span title={noProxyText}>{translate("no_proxy:")} {noProxyText}</span>}
          </div>
        )}
      </div>

      <div className="pa-conn-actions">
        {(proxyPools || []).length > 0 && (
          <div>
            <button
              ref={proxyBtnRef}
              onClick={toggleProxyDropdown}
              className={cn("pa-mini", hasAnyProxy && "is-active")}
              disabled={updatingProxy}
              title={translate("Proxy pool")}
            >
              <span className="material-symbols-outlined">{updatingProxy ? "progress_activity" : "lan"}</span>
            </button>
            {showProxyDropdown && createPortal(
              <div
                ref={proxyDropdownRef}
                style={proxyDropdownStyle}
                className="pa-pop max-w-[78vw] min-w-[168px] overflow-y-auto"
              >
                <button
                  onClick={() => handleSelectProxy("__none__")}
                  className={cn("pa-pop-item", !boundProxyPoolId && "is-on")}
                >
                  <span className="material-symbols-outlined">block</span>
                  {translate("None")}
                </button>
                {(proxyPools || []).map((pool) => (
                  <button
                    key={pool.id}
                    onClick={() => handleSelectProxy(pool.id)}
                    className={cn("pa-pop-item", boundProxyPoolId === pool.id && "is-on")}
                  >
                    <span className="material-symbols-outlined">lan</span>
                    {pool.name}
                  </button>
                ))}
              </div>,
              document.body
            )}
          </div>
        )}
        {autoPing && (
          <Tooltip text={autoPingTooltip}>
            <button
              onClick={autoPing.onConfigure}
              className={cn("pa-mini", autoPing.isActive && "is-active")}
              title={translate("Auto-ping")}
            >
              <span className="material-symbols-outlined">bolt</span>
            </button>
          </Tooltip>
        )}
        <button onClick={onEdit} className="pa-mini" title={translate("Edit connection")}>
          <span className="material-symbols-outlined">edit</span>
        </button>
        <button onClick={onDelete} className="pa-mini is-danger" title={translate("Delete connection")}>
          <span className="material-symbols-outlined">delete</span>
        </button>
        <span className="pa-divider-v" />
        <Toggle
          size="sm"
          checked={connection.isActive ?? true}
          onChange={onToggleActive}
          title={(connection.isActive ?? true) ? translate("Disable connection") : translate("Enable connection")}
        />
      </div>
    </div>
  );
}

ConnectionRow.propTypes = {
  connection: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    email: PropTypes.string,
    displayName: PropTypes.string,
    modelLockUntil: PropTypes.string,
    testStatus: PropTypes.string,
    isActive: PropTypes.bool,
    lastError: PropTypes.string,
    priority: PropTypes.number,
    globalPriority: PropTypes.number,
  }).isRequired,
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    proxyUrl: PropTypes.string,
    noProxy: PropTypes.string,
    isActive: PropTypes.bool,
  })),
  isOAuth: PropTypes.bool.isRequired,
  isFirst: PropTypes.bool.isRequired,
  isLast: PropTypes.bool.isRequired,
  onMoveUp: PropTypes.func.isRequired,
  onMoveDown: PropTypes.func.isRequired,
  onToggleActive: PropTypes.func.isRequired,
  onUpdateProxy: PropTypes.func,
  onEdit: PropTypes.func.isRequired,
  onDelete: PropTypes.func.isRequired,
  oneByOneStatus: PropTypes.shape({
    state: PropTypes.string,
    error: PropTypes.string,
  }),
  autoPing: PropTypes.shape({
    isActive: PropTypes.bool,
    provider: PropTypes.string,
    reactiveOn: PropTypes.bool,
    scheduleOn: PropTypes.bool,
    scheduleSummary: PropTypes.string,
    onConfigure: PropTypes.func,
  }),
};
