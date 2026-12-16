// Browser-storage account link for providers whose sign-in cannot complete reliably
// inside an embedded WebView without triggering system/Turnstile prompts
//
// Reads browser localStorage files, verifies live sessions upstream, and either
// links one account or imports multiple accounts as switchable quota tabs

import crypto from "node:crypto";
import { BROWSER_QUOTA_PRESETS } from "@/shared/constants/browserQuotaPresets";
import {
  createProviderConnection,
  getProviderConnectionById,
  getProviderConnections,
  updateProviderConnection,
} from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import {
  findBrowserSessions,
  findDashboardToken,
  findDashboardTokens,
  type BrowserLinkProviderId,
  type BrowserTokenCandidate,
  type MultiStorageScanResult,
} from "@/lib/providerLinkStorage";
import {
  fetchXingchiapiActiveApiKey,
  fetchXingchiapiProfile,
} from "engine/services/usage/xingchiapi.js";
import {
  fetchOpenMindsActiveApiKey,
  fetchOpenMindsProfile,
} from "engine/services/usage/openminds.js";
import { fetchFuntokenProfile } from "engine/services/usage/funtoken-api.js";
import { fetchU1s1Profile, type U1s1Site } from "engine/services/usage/u1s1.js";

const PROFILE_PROBE_CONCURRENCY = 6;

interface ProviderLinkSpec {
  id: BrowserLinkProviderId;
  userIdPsdKey: "xingchiUserId" | "openmindsUserId" | "funtokenUserId" | "u1s1UserId";
  usernamePsdKey: "xingchiUsername" | "openmindsUsername" | "funtokenUsername" | "u1s1Username";
  // Prefer the full email over local-part truncation when different domains share a prefix
  preferFullEmail?: boolean;
  // Save source browser and profile so external check-in links can reopen the matching profile
  persistBrowserSource?: boolean;
  fallbackLabel: string;
  expiredMessage: string;
  missingMessage: string;
  probe: (
    candidate: BrowserTokenCandidate,
    proxyOptions: any,
  ) => Promise<{
    ok: boolean;
    authError?: boolean;
    userId?: string | null;
    email?: string | null;
    username?: string | null;
    balance: number;
    token?: string;
    refreshToken?: string | null;
    deviceId?: string | null;
  }>;
  fetchApiKey?: (
    accessToken: string,
    proxyOptions: any,
  ) => Promise<string | null>;
}

function buildU1s1Spec(
  id: "u1s1" | "u1s1-cn",
  site: U1s1Site,
  label: string,
  host: string,
): ProviderLinkSpec {
  return {
    id,
    userIdPsdKey: "u1s1UserId",
    usernamePsdKey: "u1s1Username",
    preferFullEmail: true,
    persistBrowserSource: true,
    fallbackLabel: `${label}账号`,
    expiredMessage: `浏览器里的登录会话已失效，请在浏览器里重新登录 ${label} (${host})`,
    missingMessage: `浏览器里没有找到可用的 ${label} 登录会话`,
    probe: async (candidate, proxyOptions) => {
      if (typeof fetchU1s1Profile !== "function") {
        return { ok: false, balance: 0 };
      }
      const res = await fetchU1s1Profile(candidate.token, proxyOptions, site);
      return {
        ok: res.ok,
        authError: res.authError,
        userId: res.userId,
        email: res.email,
        username: res.username,
        balance: res.balance,
      };
    },
  };
}

async function probeSub2ApiCandidate(
  candidate: BrowserTokenCandidate,
  proxyOptions: any,
  fetcher: typeof fetchXingchiapiProfile | typeof fetchOpenMindsProfile,
) {
  if (typeof fetcher !== "function") {
    return { ok: false, balance: 0 };
  }
  const res = candidate.refreshToken
    ? await fetcher(
        {
          accessToken: candidate.token,
          refreshToken: candidate.refreshToken,
          userId: candidate.claims?.userId || null,
        },
        proxyOptions,
      )
    : await fetcher(candidate.token, proxyOptions);
  return {
    ok: res.ok,
    authError: res.authError,
    userId: res.userId,
    email: res.email,
    username: res.username,
    balance: res.balance,
    token: res.updatedCredentials?.accessToken || candidate.token,
    refreshToken:
      res.updatedCredentials?.refreshToken ?? candidate.refreshToken ?? null,
  };
}

const PROVIDER_SPECS: Record<BrowserLinkProviderId, ProviderLinkSpec> = {
  xingchiapi: {
    id: "xingchiapi",
    userIdPsdKey: "xingchiUserId",
    usernamePsdKey: "xingchiUsername",
    preferFullEmail: true,
    fetchApiKey: fetchXingchiapiActiveApiKey,
    fallbackLabel: "星驰账号",
    expiredMessage: "浏览器里的登录令牌已失效，请在浏览器里重新登录星驰API",
    missingMessage: "浏览器里没有找到可用的星驰API 登录令牌",
    probe: (candidate, proxyOptions) =>
      probeSub2ApiCandidate(candidate, proxyOptions, fetchXingchiapiProfile),
  },
  openminds: {
    id: "openminds",
    userIdPsdKey: "openmindsUserId",
    usernamePsdKey: "openmindsUsername",
    preferFullEmail: true,
    fetchApiKey: fetchOpenMindsActiveApiKey,
    fallbackLabel: "OpenMinds账号",
    expiredMessage: "浏览器里的登录令牌已失效，请在浏览器里重新登录 OpenMinds",
    missingMessage: "浏览器里没有找到可用的 OpenMinds 登录令牌",
    probe: (candidate, proxyOptions) =>
      probeSub2ApiCandidate(candidate, proxyOptions, fetchOpenMindsProfile),
  },
  "funtoken-api": {
    id: "funtoken-api",
    userIdPsdKey: "funtokenUserId",
    usernamePsdKey: "funtokenUsername",
    fallbackLabel: "FunToken账号",
    expiredMessage: "浏览器里的登录令牌已失效，请在浏览器里重新登录 FunTokenAPI",
    missingMessage: "浏览器里没有找到可用的 FunTokenAPI 登录会话",
    probe: async (candidate, proxyOptions) => {
      if (typeof fetchFuntokenProfile !== "function") {
        return { ok: false, balance: 0 };
      }
      const res = await fetchFuntokenProfile(
        {
          accessToken: candidate.token,
          refreshToken: candidate.refreshToken || null,
          deviceId: candidate.deviceId || candidate.claims?.deviceId || null,
          userId: candidate.claims?.userId || null,
        },
        proxyOptions,
      );
      return {
        ok: res.ok,
        authError: res.authError,
        userId: res.userId,
        email: res.email,
        username: res.username,
        balance: res.balance,
        token: res.updatedCredentials?.accessToken || candidate.token,
        refreshToken:
          res.updatedCredentials?.refreshToken ?? candidate.refreshToken ?? null,
        deviceId:
          res.updatedCredentials?.funtokenDeviceId ??
          candidate.deviceId ??
          candidate.claims?.deviceId ??
          null,
      };
    },
  },
  u1s1: buildU1s1Spec("u1s1", "global", "u1s1", "u1s1.dev"),
  "u1s1-cn": buildU1s1Spec("u1s1-cn", "cn", "u1s1 CN", "u1s1app.com"),
};

interface DiscoveredAccount {
  fingerprint: string;
  token: string;
  apiKey?: string;
  refreshToken?: string | null;
  deviceId?: string | null;
  userId: string | null;
  email?: string | null;
  username: string;
  hasExplicitIdentity?: boolean;
  source: string;
  browser?: string | null;
  profile?: string | null;
  balance: number | null;
  linkedConnectionId: string | null;
}

export interface BrowserAccountCandidateSummary {
  fingerprint: string;
  username: string;
  source: string;
  balance: number | null;
  linked: boolean;
}

function isSupportedProvider(value: string): value is BrowserLinkProviderId {
  return (
    value === "xingchiapi" ||
    value === "openminds" ||
    value === "funtoken-api" ||
    value === "u1s1" ||
    value === "u1s1-cn"
  );
}

function tokenFingerprint(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
}

function resolveDisplayUsername(
  spec: ProviderLinkSpec,
  username?: string | null,
  email?: string | null,
  userId?: string | null,
): string {
  const cleanEmail = typeof email === "string" ? email.trim() : "";
  if (spec.preferFullEmail && cleanEmail) return cleanEmail;

  const cleanUser = typeof username === "string" ? username.trim() : "";
  if (cleanUser) return cleanUser;

  const localPart = cleanEmail.split("@")[0]?.trim();
  if (localPart) return localPart;

  return userId ? `${spec.fallbackLabel} ${userId}` : spec.fallbackLabel;
}

function accountIdentityKey(account: DiscoveredAccount): string {
  if (account.userId) return `uid:${account.userId}`;
  const cleanEmail = typeof account.email === "string" ? account.email.trim().toLowerCase() : "";
  if (cleanEmail) return `email:${cleanEmail}`;
  return `user:${account.username.toLowerCase()}`;
}

function scanProviderTokens(provider: BrowserLinkProviderId): MultiStorageScanResult {
  if (provider !== "xingchiapi") {
    return findBrowserSessions(provider);
  }
  if (typeof findDashboardTokens === "function") {
    return findDashboardTokens();
  }
  if (typeof findDashboardToken === "function") {
    const legacy = findDashboardToken();
    if (!legacy.token) {
      return { tokens: [], scannedDirs: legacy.scannedDirs, message: legacy.message };
    }
    return {
      scannedDirs: legacy.scannedDirs,
      tokens: [
        {
          token: legacy.token,
          expiry: null,
          mtimeMs: 0,
          isAuthKey: true,
          browser: "Browser",
          profile: "Default",
          claims: {},
        },
      ],
    };
  }
  return { tokens: [], scannedDirs: 0, message: PROVIDER_SPECS[provider].missingMessage };
}

async function resolveSafeProxyOptions(providerSpecificData: unknown) {
  if (typeof resolveConnectionProxyConfig !== "function") return null;
  try {
    const cfg = await resolveConnectionProxyConfig(providerSpecificData as any);
    if (!cfg || !cfg.connectionProxyEnabled) return null;
    return {
      connectionProxyEnabled: true,
      connectionProxyUrl: cfg.connectionProxyUrl || "",
      connectionNoProxy: cfg.connectionNoProxy || "",
      vercelRelayUrl: cfg.vercelRelayUrl || "",
      strictProxy: false,
    };
  } catch {
    return null;
  }
}

async function probeCandidate(
  spec: ProviderLinkSpec,
  candidate: BrowserTokenCandidate,
  proxyOptions: any,
): Promise<{ account: DiscoveredAccount | null; authRejected: boolean }> {
  const fingerprint = tokenFingerprint(candidate.token);
  const claims = candidate.claims || {};
  const rawBrowser = typeof candidate.browser === "string" ? candidate.browser.trim() : "";
  const browser = rawBrowser && rawBrowser !== "Browser" ? rawBrowser : null;
  const rawProfile = typeof candidate.profile === "string" ? candidate.profile.trim() : "";
  const profileDir = rawProfile || null;
  const source = browser
    ? `${browser} · ${profileDir || "Default"}`
    : profileDir || "Default";

  const profile = await spec.probe(candidate, proxyOptions);
  if (!profile.ok && profile.authError) {
    return { account: null, authRejected: true };
  }

  const userId =
    normalizeId(profile.ok ? profile.userId : null) || normalizeId(claims.userId) || null;
  const rawUsername = (profile.ok ? profile.username : null) || claims.username || null;
  const rawEmail = (profile.ok ? profile.email : null) || claims.email || null;
  const hasExplicitIdentity = Boolean(
    (typeof rawEmail === "string" && rawEmail.trim()) ||
    (typeof rawUsername === "string" && rawUsername.trim()),
  );
  const activeToken = (profile.ok && profile.token ? profile.token : candidate.token).trim();
  const refreshToken = profile.refreshToken ?? candidate.refreshToken ?? null;
  const deviceId = profile.deviceId ?? candidate.deviceId ?? claims.deviceId ?? null;

  return {
    authRejected: false,
    account: {
      fingerprint,
      token: activeToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(deviceId ? { deviceId } : {}),
      userId,
      email: typeof rawEmail === "string" && rawEmail.trim() ? rawEmail.trim() : null,
      username: resolveDisplayUsername(spec, rawUsername, rawEmail, userId),
      hasExplicitIdentity,
      source,
      browser,
      profile: profileDir,
      balance: profile.ok ? profile.balance : null,
      linkedConnectionId: null,
    },
  };
}

function normalizeId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  return null;
}

function normalizeText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed || null;
}

function extractEmailLocalPart(email: string | null): string | null {
  if (!email) return null;
  const idx = email.indexOf("@");
  if (idx <= 0) return null;
  const local = email.slice(0, idx).trim();
  return local || null;
}

function getConnectionUserId(spec: ProviderLinkSpec, conn: any): string | null {
  return normalizeId(conn?.providerSpecificData?.[spec.userIdPsdKey]);
}

function getConnectionEmail(conn: any): string | null {
  return normalizeText(conn?.email) || normalizeText(conn?.providerSpecificData?.email) || null;
}

function getConnectionUsername(spec: ProviderLinkSpec, conn: any): string | null {
  const raw = normalizeText(conn?.providerSpecificData?.[spec.usernamePsdKey]);
  if (!raw || raw === spec.fallbackLabel.toLowerCase()) return null;
  return raw;
}

function isPlaceholderConnectionName(spec: ProviderLinkSpec, name: unknown): boolean {
  const normalized = normalizeText(name);
  if (!normalized) return true;
  if (normalized === spec.fallbackLabel.toLowerCase()) return true;
  return /^(?:key|api\s*key|密钥|连接)(?:\s*#?\d+)?$/i.test(normalized);
}

function hasBoundAccountIdentity(spec: ProviderLinkSpec, conn: any): boolean {
  if (getConnectionUserId(spec, conn)) return true;
  if (getConnectionUsername(spec, conn)) return true;
  if (getConnectionEmail(conn)) return true;
  const apiKey = typeof conn?.apiKey === "string" ? conn.apiKey.trim() : "";
  const accessToken =
    typeof conn?.providerSpecificData?.accessToken === "string"
      ? conn.providerSpecificData.accessToken.trim()
      : "";
  // Named connections with credentials represent a real account even before userId is saved
  return Boolean((apiKey || accessToken) && !isPlaceholderConnectionName(spec, conn?.name));
}

function getAccountUsernameCandidates(spec: ProviderLinkSpec, account: DiscoveredAccount): Set<string> {
  const candidates = new Set<string>();
  const acctUsername = normalizeText(account.username);
  if (acctUsername && acctUsername !== spec.fallbackLabel.toLowerCase()) {
    candidates.add(acctUsername);
  }
  const acctEmail = normalizeText(account.email);
  if (acctEmail) {
    if (spec.preferFullEmail) {
      candidates.add(acctEmail);
    } else {
      const localPart = extractEmailLocalPart(acctEmail);
      if (localPart) candidates.add(localPart);
    }
  }
  return candidates;
}

function hasConflictingIdentity(
  spec: ProviderLinkSpec,
  account: DiscoveredAccount,
  conn: any,
): boolean {
  const acctUserId = normalizeId(account.userId);
  const connUserId = getConnectionUserId(spec, conn);
  if (acctUserId && connUserId && acctUserId !== connUserId) return true;

  const acctEmail = normalizeText(account.email);
  const connEmail = getConnectionEmail(conn);
  if (acctEmail && connEmail && acctEmail !== connEmail) return true;

  return false;
}

function hasConflictingBoundAccount(
  spec: ProviderLinkSpec,
  account: DiscoveredAccount,
  conn: any,
): boolean {
  if (hasConflictingIdentity(spec, account, conn)) return true;

  const connUserId = getConnectionUserId(spec, conn);
  if (connUserId && !normalizeId(account.userId)) return true;

  const connEmail = getConnectionEmail(conn);
  if (connEmail && !normalizeText(account.email)) return true;

  const connUsername = getConnectionUsername(spec, conn);
  if (connUsername) {
    const candidates = getAccountUsernameCandidates(spec, account);
    const localPart = extractEmailLocalPart(normalizeText(account.email));
    if (!candidates.has(connUsername) && connUsername !== localPart) return true;
  }

  const acctKey = typeof account.apiKey === "string" ? account.apiKey.trim() : "";
  const connKey = typeof conn?.apiKey === "string" ? conn.apiKey.trim() : "";
  if (acctKey && connKey && acctKey !== connKey) return true;

  // Reject overwriting named browser-linked connections that failed to match the selected account
  const connAccessToken =
    typeof conn?.providerSpecificData?.accessToken === "string"
      ? conn.providerSpecificData.accessToken.trim()
      : "";
  return Boolean(connAccessToken && hasBoundAccountIdentity(spec, conn));
}

/**
 * Assign each discovered account to at most one existing connection from strongest
 * identity signal to weakest while blocking cross-account collisions
 *
 * @param spec provider link specification
 * @param accounts discovered browser accounts
 * @param existingConnections persisted connections for this provider
 * @param preferredConnectionId clicked connection id preferred as tie-breaker within the same tier
 * @return accounts annotated with deduplicated linkedConnectionId matches
 */
function assignMatchingConnections(
  spec: ProviderLinkSpec,
  accounts: DiscoveredAccount[],
  existingConnections: any[],
  preferredConnectionId?: string | null,
): DiscoveredAccount[] {
  if (accounts.length === 0 || existingConnections.length === 0) {
    return accounts.map((account) => ({ ...account, linkedConnectionId: null }));
  }

  // Prefer enabled connections first, breaking ties in favor of the clicked card
  const orderedConnections = [...existingConnections].sort((a, b) => {
    const aActive = a?.isActive !== false ? 0 : 2;
    const bActive = b?.isActive !== false ? 0 : 2;
    const aPref = preferredConnectionId && a?.id === preferredConnectionId ? 0 : 1;
    const bPref = preferredConnectionId && b?.id === preferredConnectionId ? 0 : 1;
    return aActive + aPref - (bActive + bPref);
  });

  const localPartCounts = new Map<string, number>();
  for (const account of accounts) {
    const localPart = extractEmailLocalPart(normalizeText(account.email));
    if (localPart) {
      localPartCounts.set(localPart, (localPartCounts.get(localPart) || 0) + 1);
    }
  }

  const tiers: Array<(account: DiscoveredAccount, conn: any) => boolean> = [
    (account, conn) => {
      const acctUserId = normalizeId(account.userId);
      const connUserId = getConnectionUserId(spec, conn);
      return Boolean(acctUserId && connUserId && acctUserId === connUserId);
    },
    (account, conn) => {
      const acctEmail = normalizeText(account.email);
      const connEmail = getConnectionEmail(conn);
      return Boolean(acctEmail && connEmail && acctEmail === connEmail);
    },
    (account, conn) => {
      const acctKey = typeof account.apiKey === "string" ? account.apiKey.trim() : "";
      const connKey = typeof conn?.apiKey === "string" ? conn.apiKey.trim() : "";
      return Boolean(acctKey && connKey && acctKey === connKey);
    },
    (account, conn) => {
      const acctToken = account.token.trim();
      const connToken =
        typeof conn?.providerSpecificData?.accessToken === "string"
          ? conn.providerSpecificData.accessToken.trim()
          : "";
      return Boolean(acctToken && connToken && acctToken === connToken);
    },
    (account, conn) => {
      const connUserId = getConnectionUserId(spec, conn);
      if (connUserId && !normalizeId(account.userId)) return false;
      const connUsername = getConnectionUsername(spec, conn);
      if (!connUsername) return false;
      if (getAccountUsernameCandidates(spec, account).has(connUsername)) return true;
      const localPart = extractEmailLocalPart(normalizeText(account.email));
      return Boolean(localPart && localPartCounts.get(localPart) === 1 && connUsername === localPart);
    },
    (account, conn) => {
      const connUserId = getConnectionUserId(spec, conn);
      const acctUserId = normalizeId(account.userId);
      if (connUserId && !acctUserId) return false;
      const connName = normalizeText(conn?.name);
      if (!connName || isPlaceholderConnectionName(spec, connName)) return false;
      const candidates = getAccountUsernameCandidates(spec, account);
      const connUsername = getConnectionUsername(spec, conn);
      if (connUsername && !candidates.has(connUsername)) return false;
      if (candidates.has(connName)) return true;
      const acctUsername = normalizeText(account.username);
      return Boolean(
        acctUserId && acctUsername && connName === `${acctUsername} (${acctUserId.toLowerCase()})`,
      );
    },
    (account, conn) => {
      const connUserId = getConnectionUserId(spec, conn);
      if (connUserId && !normalizeId(account.userId)) return false;
      const connName = normalizeText(conn?.name);
      if (!connName || isPlaceholderConnectionName(spec, connName)) return false;
      const localPart = extractEmailLocalPart(normalizeText(account.email));
      if (!localPart || localPartCounts.get(localPart) !== 1) return false;
      const candidates = getAccountUsernameCandidates(spec, account);
      const connUsername = getConnectionUsername(spec, conn);
      if (connUsername && !candidates.has(connUsername) && connUsername !== localPart) return false;
      return connName === localPart;
    },
  ];

  const matchedByIndex = new Map<number, string>();
  const claimedConnectionIds = new Set<string>();

  for (const matchesTier of tiers) {
    for (let i = 0; i < accounts.length; i += 1) {
      if (matchedByIndex.has(i)) continue;
      const account = accounts[i];
      const match = orderedConnections.find((conn) => {
        if (!conn?.id || claimedConnectionIds.has(conn.id)) return false;
        if (hasConflictingIdentity(spec, account, conn)) return false;
        return matchesTier(account, conn);
      });
      if (match?.id) {
        matchedByIndex.set(i, match.id);
        claimedConnectionIds.add(match.id);
      }
    }
  }

  return accounts.map((account, index) => ({
    ...account,
    linkedConnectionId: matchedByIndex.get(index) || null,
  }));
}

async function discoverAccounts(
  spec: ProviderLinkSpec,
  candidates: BrowserTokenCandidate[],
  existingConnections: any[],
  proxyOptions: any,
  preferredConnectionId?: string | null,
): Promise<{ accounts: DiscoveredAccount[]; anyAuthRejected: boolean }> {
  const probed: Array<{ account: DiscoveredAccount | null; authRejected: boolean }> =
    new Array(candidates.length);
  let cursor = 0;

  const workers = Array.from(
    { length: Math.min(PROFILE_PROBE_CONCURRENCY, candidates.length) },
    async () => {
      while (cursor < candidates.length) {
        const idx = cursor++;
        probed[idx] = await probeCandidate(spec, candidates[idx], proxyOptions);
      }
    },
  );
  await Promise.all(workers);

  let anyAuthRejected = false;
  const deduped = new Map<string, DiscoveredAccount>();
  for (const item of probed) {
    if (!item) continue;
    if (item.authRejected) anyAuthRejected = true;
    if (!item.account) continue;
    const key = accountIdentityKey(item.account);
    if (!deduped.has(key)) deduped.set(key, item.account);
  }

  const accounts = assignMatchingConnections(
    spec,
    Array.from(deduped.values()),
    existingConnections,
    preferredConnectionId,
  );

  return { accounts, anyAuthRejected };
}

function buildLinkedPsd(
  spec: ProviderLinkSpec,
  existingPsd: Record<string, unknown>,
  account: DiscoveredAccount,
  quotaOnly?: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...existingPsd,
    accessToken: account.token,
    lastCheckinDate: null,
    lastCheckinMessage: null,
    lastCheckinOk: null,
  };
  if (account.refreshToken) next.refreshToken = account.refreshToken;
  if (account.deviceId) next.funtokenDeviceId = account.deviceId;
  if (account.userId) next[spec.userIdPsdKey] = account.userId;
  if (
    account.username &&
    account.username !== spec.fallbackLabel &&
    (account.hasExplicitIdentity || !existingPsd[spec.usernamePsdKey])
  ) {
    next[spec.usernamePsdKey] = account.username;
  }
  if (spec.persistBrowserSource) {
    if (account.browser) next.sourceBrowser = account.browser;
    else delete next.sourceBrowser;
    if (account.profile) next.sourceProfile = account.profile;
    else delete next.sourceProfile;
  }
  if (account.apiKey) {
    delete next.quotaOnly;
  } else if (quotaOnly !== undefined) {
    next.quotaOnly = quotaOnly;
  }
  return next;
}

function pickUniqueConnectionName(account: DiscoveredAccount, usedNames: Set<string>): string {
  if (!usedNames.has(account.username)) {
    usedNames.add(account.username);
    return account.username;
  }
  if (account.userId) {
    const withId = `${account.username} (${account.userId})`;
    if (!usedNames.has(withId)) {
      usedNames.add(withId);
      return withId;
    }
  }
  let index = 2;
  while (usedNames.has(`${account.username} #${index}`)) index += 1;
  const unique = `${account.username} #${index}`;
  usedNames.add(unique);
  return unique;
}

function toCandidateSummary(account: DiscoveredAccount): BrowserAccountCandidateSummary {
  return {
    fingerprint: account.fingerprint,
    username: account.username,
    source: account.source,
    balance: account.balance,
    linked: Boolean(account.linkedConnectionId),
  };
}

function collectUsedNames(existingConnections: any[]): Set<string> {
  return new Set<string>(
    existingConnections
      .map((c: any) => (typeof c.name === "string" ? c.name.trim() : ""))
      .filter(Boolean),
  );
}

async function createAccountConnection(
  providerId: BrowserLinkProviderId,
  spec: ProviderLinkSpec,
  account: DiscoveredAccount,
  usedNames: Set<string>,
) {
  return createProviderConnection({
    provider: providerId,
    authType: "apikey",
    apiKey: account.apiKey || "",
    name: pickUniqueConnectionName(account, usedNames),
    ...(spec.preferFullEmail && account.email ? { email: account.email } : {}),
    isActive: true,
    allowOverwrite: false,
    providerSpecificData: buildLinkedPsd(spec, {}, account, true),
  });
}

async function applyAccountUpdate(
  spec: ProviderLinkSpec,
  connection: any,
  account: DiscoveredAccount,
  proxyOptions: any,
  options?: { skipApiKeyFetch?: boolean },
): Promise<string> {
  const accountWithKey = options?.skipApiKeyFetch
    ? account
    : await resolveProviderApiKey(spec, account, proxyOptions);
  const latest = (await getProviderConnectionById(connection.id)) || connection;
  const psd = (latest.providerSpecificData || {}) as Record<string, unknown>;
  const update: Record<string, unknown> = {
    providerSpecificData: buildLinkedPsd(spec, psd, accountWithKey),
  };
  if (spec.preferFullEmail && accountWithKey.email) {
    update.email = accountWithKey.email;
  }
  if (accountWithKey.apiKey) update.apiKey = accountWithKey.apiKey;
  await updateProviderConnection(latest.id, update);
  return latest.id as string;
}

async function resolveProviderApiKey(
  spec: ProviderLinkSpec,
  account: DiscoveredAccount,
  proxyOptions: any,
): Promise<DiscoveredAccount> {
  if (!spec.fetchApiKey) return account;
  try {
    const apiKey = await spec.fetchApiKey(account.token, proxyOptions);
    return apiKey ? { ...account, apiKey } : account;
  } catch {
    return account;
  }
}

async function browserPresetStatus() {
  const connections = await getProviderConnections();
  const providers = new Set(connections.map((connection) => connection.provider));
  return BROWSER_QUOTA_PRESETS
    .filter((preset) => preset.providers.every((provider) => providers.has(provider)))
    .map((preset) => preset.id);
}

async function addBrowserPreset(presetId: unknown) {
  const preset = BROWSER_QUOTA_PRESETS.find(({ id }) => id === presetId);
  if (!preset) return Response.json({ error: "Unknown browser quota preset" }, { status: 400 });

  for (const provider of preset.providers) {
    if ((await getProviderConnections({ provider })).length > 0) continue;
    try {
      await createProviderConnection({
        provider,
        authType: "apikey",
        apiKey: "",
        name: PROVIDER_SPECS[provider].fallbackLabel,
        isActive: true,
        allowOverwrite: false,
        providerSpecificData: { quotaOnly: true },
      });
    } catch (error) {
      if ((error as { code?: string })?.code !== "PROVIDER_NAME_CONFLICT") {
        return Response.json({ error: "Could not add browser quota preset" }, { status: 500 });
      }
    }
  }
  return Response.json({ imported: await browserPresetStatus() });
}

/**
 * Scan local Chromium storage and link one browser account to the clicked
 * connection, return verified candidates for selection, or import selected
 * browser accounts
 *
 * @param request incoming request carrying { connectionId, provider, fingerprint?, action?, fingerprints? }
 * @return linked, multiple, imported, or failed payload
 */
export async function POST(request?: Request) {
  const body = request ? await request.json().catch(() => ({})) : {};
  if (body?.action === "preset-status") {
    return Response.json({ imported: await browserPresetStatus() });
  }
  if (body?.action === "add-preset") {
    return addBrowserPreset(body.presetId);
  }
  const requestedProvider = typeof body?.provider === "string" ? body.provider.trim() : "";
  if (requestedProvider && !isSupportedProvider(requestedProvider)) {
    return Response.json(
      { error: `Provider ${requestedProvider} does not support browser token linking` },
      { status: 400 },
    );
  }

  const connectionId = typeof body?.connectionId === "string" ? body.connectionId.trim() : "";
  let connection: any = null;
  if (connectionId) {
    connection = await getProviderConnectionById(connectionId);
    if (!connection) {
      return Response.json({ error: "Connection not found" }, { status: 404 });
    }
    if (!isSupportedProvider(connection.provider)) {
      return Response.json(
        { error: `Connection ${connectionId} does not support browser token linking` },
        { status: 400 },
      );
    }
    if (requestedProvider && connection.provider !== requestedProvider) {
      return Response.json(
        { error: `Connection ${connectionId} does not belong to ${requestedProvider}` },
        { status: 400 },
      );
    }
  } else {
    const targetProvider = isSupportedProvider(requestedProvider)
      ? requestedProvider
      : "xingchiapi";
    const connections = await getProviderConnections({ provider: targetProvider, isActive: true });
    connection = (connections || [])[0] || null;
    if (!connection) {
      return Response.json({ error: "No active connection for this provider" }, { status: 404 });
    }
  }

  const providerId: BrowserLinkProviderId = connection.provider;
  const spec = PROVIDER_SPECS[providerId];
  const scan = scanProviderTokens(providerId);
  if (scan.tokens.length === 0) {
    return Response.json({ status: "failed", message: scan.message });
  }

  const proxyOptions = await resolveSafeProxyOptions(connection.providerSpecificData);
  const action = typeof body?.action === "string" ? body.action.trim() : "";
  const requestedFingerprint =
    typeof body?.fingerprint === "string" ? body.fingerprint.trim() : "";

  const rawConnections = (await getProviderConnections({ provider: providerId })) || [];
  const existingConnections = rawConnections.some((c: any) => c?.id === connection.id)
    ? rawConnections
    : [connection, ...rawConnections];

  // Always run discovery and deduplication even when only 1 token is found so
  // an expired/different connection can never be overwritten by another account
  const { accounts, anyAuthRejected } = await discoverAccounts(
    spec,
    scan.tokens,
    existingConnections,
    proxyOptions,
    connection.id,
  );

  if (accounts.length === 0) {
    return Response.json({
      status: "failed",
      message: anyAuthRejected ? spec.expiredMessage : scan.message || spec.missingMessage,
    });
  }

  if (action === "import_accounts") {
    const requestedFingerprints = Array.isArray(body?.fingerprints)
      ? body.fingerprints.filter((v: unknown): v is string => typeof v === "string" && v.trim().length > 0)
      : [];
    const selectedSet = new Set(requestedFingerprints);
    const chosen = requestedFingerprints.length > 0
      ? accounts.filter((a) => selectedSet.has(a.fingerprint))
      : accounts;

    if (chosen.length === 0) {
      return Response.json({ error: "Select at least one account" }, { status: 400 });
    }

    // Resolve API keys before matching so manual key-only connections still match by apiKey
    const resolvedByFp = new Map<string, DiscoveredAccount>();
    for (const account of chosen) {
      resolvedByFp.set(account.fingerprint, await resolveProviderApiKey(spec, account, proxyOptions));
    }
    const rematchedAccounts = assignMatchingConnections(
      spec,
      accounts.map((account) => resolvedByFp.get(account.fingerprint) || account),
      existingConnections,
      connection.id,
    );
    const chosenFingerprints = new Set(chosen.map((a) => a.fingerprint));
    const chosenToImport = rematchedAccounts.filter((a) => chosenFingerprints.has(a.fingerprint));

    const usedNames = collectUsedNames(existingConnections);
    const claimedIds = new Set<string>(
      rematchedAccounts.map((a) => a.linkedConnectionId).filter((id): id is string => Boolean(id)),
    );
    let canReuseClickedConnection =
      !claimedIds.has(connection.id) &&
      !hasBoundAccountIdentity(spec, connection);

    const connectionIds: string[] = [];
    for (const account of chosenToImport) {
      const existingMatch = account.linkedConnectionId
        ? existingConnections.find((c: any) => c.id === account.linkedConnectionId)
        : null;

      if (existingMatch) {
        connectionIds.push(
          await applyAccountUpdate(spec, existingMatch, account, proxyOptions, {
            skipApiKeyFetch: true,
          }),
        );
        continue;
      }

      if (canReuseClickedConnection) {
        canReuseClickedConnection = false;
        connectionIds.push(
          await applyAccountUpdate(spec, connection, account, proxyOptions, {
            skipApiKeyFetch: true,
          }),
        );
        continue;
      }

      const created = await createAccountConnection(providerId, spec, account, usedNames);
      if (created?.id) connectionIds.push(created.id);
    }

    return Response.json({
      status: "imported",
      connectionIds,
      primaryConnectionId: connectionIds[0] || connection.id,
    });
  }

  if (requestedFingerprint) {
    const selected = accounts.find((a) => a.fingerprint === requestedFingerprint);
    if (!selected) {
      return Response.json(
        { error: "Selected browser account not found or expired" },
        { status: 400 },
      );
    }

    const resolvedSelected = await resolveProviderApiKey(spec, selected, proxyOptions);
    const rematched = assignMatchingConnections(
      spec,
      accounts.map((account) =>
        account.fingerprint === resolvedSelected.fingerprint ? resolvedSelected : account,
      ),
      existingConnections,
      connection.id,
    );
    const matchedSelected =
      rematched.find((account) => account.fingerprint === resolvedSelected.fingerprint) ||
      resolvedSelected;

    if (matchedSelected.linkedConnectionId && matchedSelected.linkedConnectionId !== connection.id) {
      return Response.json(
        { error: "This browser account is already linked to another connection" },
        { status: 409 },
      );
    }

    if (
      matchedSelected.linkedConnectionId !== connection.id &&
      hasConflictingBoundAccount(spec, matchedSelected, connection)
    ) {
      return Response.json(
        { error: "This connection is already linked to a different account" },
        { status: 409 },
      );
    }

    const linkedId = await applyAccountUpdate(spec, connection, matchedSelected, proxyOptions, {
      skipApiKeyFetch: true,
    });
    return Response.json({ status: "linked", connectionId: linkedId });
  }

  if (accounts.length === 1) {
    const resolvedSingle = await resolveProviderApiKey(spec, accounts[0], proxyOptions);
    const [matchedSingle] = assignMatchingConnections(
      spec,
      [resolvedSingle],
      existingConnections,
      connection.id,
    );
    const matchedConn = matchedSingle.linkedConnectionId
      ? existingConnections.find((c: any) => c.id === matchedSingle.linkedConnectionId)
      : null;
    if (matchedConn) {
      const linkedId = await applyAccountUpdate(spec, matchedConn, matchedSingle, proxyOptions, {
        skipApiKeyFetch: true,
      });
      return Response.json({ status: "linked", connectionId: linkedId });
    }
    if (!hasBoundAccountIdentity(spec, connection)) {
      const linkedId = await applyAccountUpdate(spec, connection, matchedSingle, proxyOptions, {
        skipApiKeyFetch: true,
      });
      return Response.json({ status: "linked", connectionId: linkedId });
    }
    const usedNames = collectUsedNames(existingConnections);
    const created = await createAccountConnection(providerId, spec, matchedSingle, usedNames);
    return Response.json({
      status: "linked",
      connectionId: created?.id || connection.id,
    });
  }

  return Response.json({
    status: "multiple",
    connectionId: connection.id,
    candidates: accounts.map(toCandidateSummary),
    ...(scan.warning ? { warning: scan.warning } : {}),
  });
}
