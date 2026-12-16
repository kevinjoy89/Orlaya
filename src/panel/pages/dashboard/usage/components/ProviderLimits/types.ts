/**
 * Shared types for the ProviderLimits quota panels
 */

export type QuotaUsageDetail = {
  name: string;
  usage: number;
};

/**
 * Normalized quota row produced by parseQuotaData
 */
export type QuotaRow = {
  name?: string;
  modelKey?: string;
  used?: number;
  total?: number;
  remaining?: number;
  remainingPercentage?: number;
  actualUsed?: number;
  actualTotal?: number;
  actualRemaining?: number;
  packCount?: number;
  expiringRemaining?: number;
  windowMinutes?: number;
  id?: string;
  monthlyCredits?: number;
  extraBalance?: number;
  usageDetails?: QuotaUsageDetail[];
  resetAt?: string | null;
  currency?: string;
  isCreditBalance?: boolean;
  unlimited?: boolean;
};

/**
 * Metered usage totals exposed by providers without quota windows
 */
export type QuotaUsageSummary = {
  range?: string | null;
  from?: string | null;
  until?: string | null;
  requests?: number;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  usd?: number;
};

export type LocalAgentAccessMode = "desktop" | "browser";

export type WorkBuddyAccessMode = LocalAgentAccessMode;

export type WorkBuddyOAuthStatus = {
  mode?: LocalAgentAccessMode;
  authorized?: boolean;
  expired?: boolean;
  accountLabel?: string | null;
  expiresAtMs?: number | null;
};

export type MiniMaxSiteRegion = "cn" | "en";

export type MiniMaxOAuthStatus = {
  mode?: LocalAgentAccessMode;
  authorized?: boolean;
  expired?: boolean;
  site?: MiniMaxSiteRegion | null;
  accountLabel?: string | null;
  expiresAtMs?: number | null;
};

export type QuotaRawState = {
  pendingPlans?: { name: string; startsAt?: string | null; expiresAt?: string | null }[];
  checkin?: {
    done?: boolean;
  } | null;
  resetCredits?: {
    availableCount?: number;
    nextGrantId?: string | null;
    clears?: unknown;
    expiresAt?: string | null;
    weeklyResetsAt?: string | null;
    credits?: {
      status?: string;
      grantedAt?: string | null;
      expiresAt?: string | null;
    }[];
  } | null;
  lastCheckinDate?: string | null;
  lastCheckinMessage?: string | null;
  lastCheckinOk?: boolean | null;
  canCheckin?: boolean | null;
  checkedInToday?: boolean | null;
  checkinDisabled?: boolean | null;
  checkinDisabledReason?: string | null;
  checkinStatusError?: string | null;
  membershipLevel?: string | null;
  clientOffline?: boolean | null;
  preserveCached?: boolean | null;
  checkinDate?: string | null;
  workbuddyAuth?: WorkBuddyOAuthStatus | null;
  minimaxAuth?: MiniMaxOAuthStatus | null;
};

/**
 * Per-connection quota payload returned by the usage API
 */
export type QuotaData = {
  quotas?: QuotaRow[];
  plan?: string | null;
  message?: string;
  noteType?: string;
  usageSummary?: QuotaUsageSummary | null;
  raw?: QuotaRawState | null;
  cachedAt?: string | null;
  isCachedSnapshot?: boolean;
};

/**
 * Minimal connection shape consumed by the quota panels
 */
export type QuotaConnection = {
  id: string;
  name?: string;
  email?: string;
  displayName?: string;
  provider?: string;
  authType?: string;
  localAgentId?: string;
  canCheckin?: boolean;
  isActive?: boolean;
  testStatus?: string;
  providerSpecificData?: {
    profileArn?: string;
    quotaOnly?: boolean;
    xingchiUserId?: string | null;
    xingchiUsername?: string | null;
    funtokenUserId?: string | null;
    funtokenUsername?: string | null;
    u1s1UserId?: string | null;
    u1s1Username?: string | null;
    sourceBrowser?: string | null;
    sourceProfile?: string | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
};

/**
 * Error state keyed by connection id
 */
export type QuotaErrors = Record<string, string | undefined>;
