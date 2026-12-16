import { isTauriEnvironment } from "@/shared/utils/tauri";
import type {
  LocalAgentAccessMode,
  MiniMaxOAuthStatus,
  MiniMaxSiteRegion,
  QuotaConnection,
  QuotaData,
  WorkBuddyAccessMode,
  WorkBuddyOAuthStatus,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";

export type LocalAgentConnection = QuotaConnection & {
  authType: "local_agent";
  localAgentId: string;
  canCheckin: boolean;
};

export type LocalAgentSnapshot = {
  connections: LocalAgentConnection[];
  quotaData: Record<string, QuotaData>;
};

export type LocalAgentCheckinResult = {
  ok: boolean;
  done: boolean;
  message: string;
};

export type LocalAgentConsumeResetCreditResult = {
  ok: boolean;
  code?: string;
  windows_reset?: number;
};

export type WorkBuddyOAuthStartResult = {
  state: string;
  authUrl: string;
  pollIntervalMs: number;
  timeoutMs: number;
};

export type WorkBuddyOAuthPollResult = {
  status: "pending" | "authorized" | "error";
  mode?: WorkBuddyAccessMode;
  accountLabel?: string | null;
  expiresAtMs?: number | null;
  message?: string;
};

export type WorkBuddyAccessModeResult = {
  ok: boolean;
  status: WorkBuddyOAuthStatus;
};

export type MiniMaxOAuthStartResult = {
  state: string;
  authUrl: string;
  userCode: string;
  site: MiniMaxSiteRegion;
  pollIntervalMs: number;
  timeoutMs: number;
};

export type MiniMaxOAuthPollResult = {
  status: "pending" | "authorized" | "error";
  mode?: LocalAgentAccessMode;
  site?: MiniMaxSiteRegion;
  accountLabel?: string | null;
  expiresAtMs?: number | null;
  slowDownMs?: number;
  message?: string;
};

export type MiniMaxAccessModeResult = {
  ok: boolean;
  status: MiniMaxOAuthStatus;
};

export async function fetchLocalAgentSnapshot(force = false): Promise<LocalAgentSnapshot> {
  if (!isTauriEnvironment()) return { connections: [], quotaData: {} };
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<LocalAgentSnapshot>("local_agent_quota_snapshot", { force });
}

export async function fetchLocalAgentQuota(tool: string, force = false): Promise<QuotaData> {
  if (!isTauriEnvironment()) throw new Error("Local Agent quota probes require the Orlaya desktop app.");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QuotaData>("local_agent_quota", { tool, force });
}

export async function checkinLocalAgent(tool: string): Promise<LocalAgentCheckinResult> {
  if (!isTauriEnvironment()) throw new Error("Local Agent check-in requires the Orlaya desktop app.");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<LocalAgentCheckinResult>("local_agent_checkin", { tool });
}

export async function consumeLocalAgentCodexResetCredit(): Promise<LocalAgentConsumeResetCreditResult> {
  if (!isTauriEnvironment()) throw new Error("Local Agent reset credit consumption requires the Orlaya desktop app.");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<LocalAgentConsumeResetCreditResult>("local_agent_consume_codex_reset_credit");
}

/**
 * Start a browser OAuth session for a local WorkBuddy agent
 *
 * @param {string} tool Local agent identifier
 * @return {Promise<WorkBuddyOAuthStartResult>} Pending OAuth state and browser sign-in URL
 */
export async function startWorkBuddyOAuth(tool: string): Promise<WorkBuddyOAuthStartResult> {
  if (!isTauriEnvironment()) {
    throw new Error("WorkBuddy browser authorization requires the Orlaya desktop app.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<WorkBuddyOAuthStartResult>("local_agent_workbuddy_oauth_start", { tool });
}

/**
 * Poll the completion status of an in-flight WorkBuddy browser OAuth session
 *
 * @param {string} tool Local agent identifier
 * @param {string} state Server-issued OAuth state token
 * @return {Promise<WorkBuddyOAuthPollResult>} Current polling status
 */
export async function pollWorkBuddyOAuth(
  tool: string,
  state: string,
): Promise<WorkBuddyOAuthPollResult> {
  if (!isTauriEnvironment()) {
    throw new Error("WorkBuddy browser authorization requires the Orlaya desktop app.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<WorkBuddyOAuthPollResult>("local_agent_workbuddy_oauth_poll", { tool, state });
}

/**
 * Fetch non-secret browser OAuth authorization metadata for a local WorkBuddy agent
 *
 * @param {string} tool Local agent identifier
 * @return {Promise<WorkBuddyOAuthStatus>} Stored authorization status
 */
export async function fetchWorkBuddyOAuthStatus(tool: string): Promise<WorkBuddyOAuthStatus> {
  if (!isTauriEnvironment()) {
    return { authorized: false, expired: false };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<WorkBuddyOAuthStatus>("local_agent_workbuddy_oauth_status", { tool });
}

/**
 * Remove stored WorkBuddy browser OAuth credentials for a local agent
 *
 * @param {string} tool Local agent identifier
 * @return {Promise<{ ok: boolean }>} Operation outcome
 */
export async function disconnectWorkBuddyOAuth(tool: string): Promise<{ ok: boolean }> {
  if (!isTauriEnvironment()) {
    return { ok: false };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<{ ok: boolean }>("local_agent_workbuddy_oauth_disconnect", { tool });
}

/**
 * Switch the explicit access mode between desktop client IPC and browser OAuth for a WorkBuddy tool
 *
 * @param {string} tool Local agent identifier
 * @param {WorkBuddyAccessMode} mode Selected WorkBuddy access mode
 * @return {Promise<WorkBuddyAccessModeResult>} Updated mode and stored browser authorization metadata
 */
export async function setWorkBuddyAccessMode(
  tool: string,
  mode: WorkBuddyAccessMode,
): Promise<WorkBuddyAccessModeResult> {
  if (!isTauriEnvironment()) {
    return { ok: false, status: { mode, authorized: false, expired: false } };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<WorkBuddyAccessModeResult>("local_agent_workbuddy_set_mode", { tool, mode });
}

/**
 * Start a device OAuth PKCE session for MiniMax Code
 *
 * @param {MiniMaxSiteRegion} [site] Target site region (cn or en)
 * @return {Promise<MiniMaxOAuthStartResult>} Pending device code state and verification URL
 */
export async function startMiniMaxOAuth(
  site: MiniMaxSiteRegion = "cn",
): Promise<MiniMaxOAuthStartResult> {
  if (!isTauriEnvironment()) {
    throw new Error("MiniMax browser authorization requires the Orlaya desktop app.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MiniMaxOAuthStartResult>("local_agent_minimax_oauth_start", { site });
}

/**
 * Poll the completion status of an in-flight MiniMax Code device OAuth session
 *
 * @param {string} state Pending device flow token
 * @return {Promise<MiniMaxOAuthPollResult>} Current polling status
 */
export async function pollMiniMaxOAuth(state: string): Promise<MiniMaxOAuthPollResult> {
  if (!isTauriEnvironment()) {
    throw new Error("MiniMax browser authorization requires the Orlaya desktop app.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MiniMaxOAuthPollResult>("local_agent_minimax_oauth_poll", { state });
}

/**
 * Fetch non-secret device OAuth metadata for MiniMax Code
 *
 * @return {Promise<MiniMaxOAuthStatus>} Stored authorization status
 */
export async function fetchMiniMaxOAuthStatus(): Promise<MiniMaxOAuthStatus> {
  if (!isTauriEnvironment()) {
    return { authorized: false, expired: false };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MiniMaxOAuthStatus>("local_agent_minimax_oauth_status");
}

/**
 * Remove stored MiniMax Code browser OAuth credentials and revert to desktop credential mode
 *
 * @return {Promise<{ ok: boolean }>} Operation outcome
 */
export async function disconnectMiniMaxOAuth(): Promise<{ ok: boolean }> {
  if (!isTauriEnvironment()) {
    return { ok: false };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<{ ok: boolean }>("local_agent_minimax_oauth_disconnect");
}

/**
 * Switch the explicit access mode between local desktop credentials and browser OAuth for MiniMax Code
 *
 * @param {LocalAgentAccessMode} mode Selected MiniMax access mode
 * @return {Promise<MiniMaxAccessModeResult>} Updated mode and stored browser authorization metadata
 */
export async function setMiniMaxAccessMode(
  mode: LocalAgentAccessMode,
): Promise<MiniMaxAccessModeResult> {
  if (!isTauriEnvironment()) {
    return { ok: false, status: { mode, authorized: false, expired: false } };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MiniMaxAccessModeResult>("local_agent_minimax_set_mode", { mode });
}
