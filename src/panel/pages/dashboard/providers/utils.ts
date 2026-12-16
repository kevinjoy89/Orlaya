import { getErrorCode, getRelativeTime } from "@/shared/utils";

export const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
  { value: "none", label: "No connection" },
];

// noAuth providers (e.g. free proxies) are always usable even though they
// never have a stored connection record, so they never fall into "none".
export function getConnectionStatus(stats, isNoAuth = false) {
  if (isNoAuth) return "active";
  if (!stats || stats.total === 0) return "none";
  return stats.allDisabled ? "inactive" : "active";
}

export function matchesStatusFilter(statusFilter, stats, isNoAuth = false) {
  if (statusFilter === "all") return true;
  return getConnectionStatus(stats, isNoAuth) === statusFilter;
}

/**
 * Resolve the effective status of a connection: model cooldown still counts as usable
 *
 * @param {object} conn connection record
 * @return {string} effective status
 */
export function getEffectiveConnectionStatus(conn) {
  const isCooldown = Object.entries(conn).some(
    ([key, value]) =>
      key.startsWith("modelLock_") && value && new Date(String(value)).getTime() > Date.now(),
  );
  return conn.testStatus === "unavailable" && !isCooldown
    ? "active"
    : conn.testStatus;
}

/**
 * Derive a short error tag from a connection record
 *
 * @param {object} connection connection record
 * @return {string} error tag
 */
export function getConnectionErrorTag(connection) {
  if (!connection) return null;

  const explicitType = connection.lastErrorType;
  if (explicitType === "runtime_error") return "RUNTIME";
  if (
    explicitType === "upstream_auth_error" ||
    explicitType === "auth_missing" ||
    explicitType === "token_refresh_failed" ||
    explicitType === "token_expired"
  )
    return "AUTH";
  if (explicitType === "upstream_rate_limited") return "429";
  if (explicitType === "upstream_unavailable") return "5XX";
  if (explicitType === "network_error") return "NET";

  const numericCode = Number(connection.errorCode);
  if (Number.isFinite(numericCode) && numericCode >= 400)
    return String(numericCode);

  const fromMessage = getErrorCode(connection.lastError);
  if (fromMessage === "401" || fromMessage === "403") return "AUTH";
  if (fromMessage && fromMessage !== "ERR") return fromMessage;

  const msg = (connection.lastError || "").toLowerCase();
  if (
    msg.includes("runtime") ||
    msg.includes("not runnable") ||
    msg.includes("not installed")
  )
    return "RUNTIME";
  if (
    msg.includes("invalid api key") ||
    msg.includes("token invalid") ||
    msg.includes("revoked") ||
    msg.includes("unauthorized")
  )
    return "AUTH";

  return "ERR";
}

/**
 * Map connection stats to the status label shown on provider cards
 *
 * @param {object} stats connection stats
 * @param {boolean} [isNoAuth] whether the provider needs no auth
 * @return {object} status semantics: tone is ok / danger / muted, label is the display text
 */
export function resolveProviderStatus(stats, isNoAuth = false) {
  const {
    connected = 0,
    error = 0,
    total = 0,
    allDisabled = false,
  } = stats || {};

  if (isNoAuth) return { tone: "ok", label: "Ready", connected };
  if (allDisabled) return { tone: "muted", label: "Disabled", connected };
  if (total === 0) return { tone: "muted", label: "No connections", connected };
  if (error > 0) return { tone: "danger", label: "Error", connected };
  return { tone: "ok", label: "Connected", connected };
}

/**
 * Aggregate connection status for a provider, shared by list cards and the detail page
 *
 * @param {Array} connections all connection records
 * @param {string} providerId provider id
 * @param {string|string[]} authType auth type, may be an array
 * @return {object} connection stats
 */
export function computeProviderStats(connections, providerId, authType) {
  const authTypes = Array.isArray(authType) ? authType : [authType];
  const providerConnections = (connections || []).filter(
    (c) => c.provider === providerId && authTypes.includes(c.authType),
  );

  const connected = providerConnections.filter((c) => {
    const status = getEffectiveConnectionStatus(c);
    return status === "active" || status === "success";
  }).length;

  const errorConns = providerConnections.filter((c) => {
    const status = getEffectiveConnectionStatus(c);
    return status === "error" || status === "expired" || status === "unavailable";
  });

  const error = errorConns.length;
  const total = providerConnections.length;
  const allDisabled =
    total > 0 && providerConnections.every((c) => c.isActive === false);

  const latestError = errorConns.sort(
    (a, b) => new Date(b.lastErrorAt || 0).getTime() - new Date(a.lastErrorAt || 0).getTime(),
  )[0];
  const errorCode = latestError ? getConnectionErrorTag(latestError) : null;
  const errorTime = latestError?.lastErrorAt
    ? getRelativeTime(latestError.lastErrorAt)
    : null;

  return { connected, error, total, errorCode, errorTime, allDisabled };
}
