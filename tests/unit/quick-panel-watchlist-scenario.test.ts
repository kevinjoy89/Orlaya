import { describe, expect, it, vi } from "vitest";
import {
  computeLowestRemaining,
  resolveWatchScope,
  selectTightestWindow,
  toWatchlistItems,
  toggleStar,
  type WatchlistItem,
} from "@/panel/pages/quick-panel/watchlist/model";
import { buildOverviewReminders, type ReminderInput } from "@/panel/pages/quick-panel/watchlist/reminders";
import { buildQuotaItems } from "@/panel/pages/quick-panel/quota/model";
import type { QuotaConnection, QuotaData } from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";

const FUTURE = "2026-12-17T05:00:00.000Z";

function connection(overrides: Partial<QuotaConnection>): QuotaConnection {
  return {
    id: "conn",
    provider: "claude",
    authType: "oauth",
    name: "Work",
    isActive: true,
    ...overrides,
  } as QuotaConnection;
}

function quota(rows: Array<{ name: string; percent: number | null }>, noteType = "none"): QuotaData {
  return {
    noteType,
    quotas: rows.map((row) => ({
      name: row.name,
      ...(row.percent === null
        ? {}
        : { remainingPercentage: row.percent, remaining: row.percent }),
      resetAt: row.percent === null ? null : FUTURE,
    })),
  } as QuotaData;
}

/**
 * Simulated quick panel project set used by the scenario checks below.
 *
 * - `healthy`: enabled, one comfortable window
 * - `tight`: enabled, two windows where the weekly one is the tightest
 * - `disabled`: turned off in the main window but still listed on the quota page
 * - `unknown`: enabled, authorized, but reports no comparable percentage
 * - `local`: enabled local tool
 */
function simulatedProjects() {
  return buildQuotaItems([
    { connection: connection({ id: "healthy", provider: "claude" }), quota: quota([{ name: "5h", percent: 80 }]) },
    {
      connection: connection({ id: "tight", provider: "codex" }),
      quota: quota([{ name: "5h", percent: 45 }, { name: "Weekly", percent: 8 }]),
    },
    {
      connection: connection({ id: "disabled", provider: "gemini", isActive: false }),
      quota: quota([{ name: "daily", percent: 2 }]),
    },
    { connection: connection({ id: "unknown", provider: "kiro" }), quota: quota([{ name: "plan", percent: null }]) },
    {
      connection: connection({
        id: "local-agent-codex",
        provider: "local-agent-codex",
        authType: "local_agent",
        localAgentId: "codex",
        name: undefined,
      }),
      quota: quota([{ name: "Weekly", percent: 55 }]),
    },
  ]);
}

function reminderInputs(): ReminderInput[] {
  return simulatedProjects().map((item) => ({
    ...toWatchlistItems([item])[0],
    providerLabel: item.providerLabel,
    accountLabel: item.accountLabel,
    ...selectTightestWindow(item.windows),
  }));
}

function watchItems(): WatchlistItem[] {
  return toWatchlistItems(simulatedProjects());
}

describe("simulated projects scenario", () => {
  it("defaults to every enabled quota-capable project and keeps disabled ones out", () => {
    const scope = resolveWatchScope(watchItems(), []);
    expect(scope.starredActive).toBe(false);
    expect(scope.watched.map((entry) => entry.id).sort()).toEqual([
      "healthy",
      "local-agent-codex",
      "tight",
      "unknown",
    ]);
    expect(scope.excluded.map((entry) => entry.id)).toEqual(["disabled"]);
    // The quota page still lists every simulated project
    expect(simulatedProjects()).toHaveLength(5);
  });

  it("uses the tightest window of a multi-window project", () => {
    const tight = simulatedProjects().find((item) => item.id === "tight")!;
    expect(tight.windows).toHaveLength(2);
    expect(tight.worstPercent).toBe(8);
    expect(tight.level).toBe("tight");
  });

  it("reports the lowest remaining quota across the default scope", () => {
    const lowest = computeLowestRemaining(resolveWatchScope(watchItems(), []).watched);
    expect(lowest.status).toBe("known");
    // 8% from the multi-window project beats 55% and 80%; unknown is skipped
    expect(lowest.percent).toBe(8);
    expect(lowest.sampleSize).toBe(3);
  });

  it("shows the tight project as the only reminder and skips the unknown one", () => {
    const reminders = buildOverviewReminders(reminderInputs(), []);
    expect(reminders.mode).toBe("reminders");
    expect(reminders.entries.map((entry) => entry.id)).toEqual(["tight"]);
    expect(reminders.entries[0].windowName).toBe("Weekly");
    expect(reminders.entries[0].windowResetAt).toBe(FUTURE);
    expect(reminders.lowest.percent).toBe(8);
  });

  it("narrows to a starred project and recomputes the lowest quota", () => {
    const stars = ["healthy"];
    const reminders = buildOverviewReminders(reminderInputs(), stars);
    expect(reminders.mode).toBe("healthy");
    expect(reminders.summary).toEqual({ count: 1, lowestPercent: 80 });
    expect(reminders.lowest.percent).toBe(80);
  });

  it("keeps an unknown-only starred scope unknown and hides the block", () => {
    const stars = ["unknown"];
    const reminders = buildOverviewReminders(reminderInputs(), stars);
    expect(reminders.mode).toBe("hidden");
    expect(reminders.lowest.status).toBe("unknown");
    expect(reminders.lowest.percent).toBeNull();
    // The unknown star never widens the scope to a comparable project
    expect(reminders.watchedCount).toBe(1);
  });

  it("ignores a star on a disabled project instead of watching it", () => {
    const stars = ["disabled"];
    const scope = resolveWatchScope(watchItems(), stars);
    expect(scope.starredActive).toBe(true);
    expect(scope.watched).toEqual([]);
    expect(scope.excluded.map((entry) => entry.id)).toEqual(["disabled"]);
    const reminders = buildOverviewReminders(reminderInputs(), stars);
    expect(reminders.mode).toBe("hidden");
  });

  it("returns to the default scope when every star is cleared", () => {
    let stars: string[] = [];
    stars = toggleStar(stars, "tight");
    expect(resolveWatchScope(watchItems(), stars).watched.map((entry) => entry.id)).toEqual(["tight"]);
    stars = toggleStar(stars, "tight");
    expect(stars).toEqual([]);
    const scope = resolveWatchScope(watchItems(), stars);
    expect(scope.starredActive).toBe(false);
    expect(scope.watched).toHaveLength(4);
  });

  it("turns an auth-required project into a needs-authorization reminder", () => {
    const [expired] = buildQuotaItems([
      { connection: connection({ id: "expired", provider: "claude" }), quota: quota([], "auth") },
    ]);
    expect(expired.authRequired).toBe(true);
    expect(expired.windows).toEqual([]);
    const inputs: ReminderInput[] = [{
      ...toWatchlistItems([expired])[0],
      providerLabel: expired.providerLabel,
      accountLabel: expired.accountLabel,
      ...selectTightestWindow(expired.windows),
    }];
    expect(inputs[0].quotaCapable).toBe(false);
    expect(resolveWatchScope(inputs, []).watched).toEqual([]);

    const reminders = buildOverviewReminders(inputs, []);
    expect(reminders.mode).toBe("reminders");
    expect(reminders.entries.map((entry) => entry.id)).toEqual(["expired"]);
    expect(reminders.entries[0].level).toBe("auth");
    expect(reminders.entries[0].worstPercent).toBeNull();
    expect(reminders.lowest.status).toBe("unknown");
  });

  it("keeps an auth reminder inside the active starred scope only when starred", () => {
    const [expired] = buildQuotaItems([
      { connection: connection({ id: "expired", provider: "claude" }), quota: quota([], "auth") },
    ]);
    const inputs = [
      ...reminderInputs(),
      {
        ...toWatchlistItems([expired])[0],
        providerLabel: expired.providerLabel,
        accountLabel: expired.accountLabel,
        ...selectTightestWindow(expired.windows),
      },
    ];
    const defaultScope = buildOverviewReminders(inputs, []);
    expect(defaultScope.entries.map((entry) => entry.id)).toContain("expired");
    const healthyStarred = buildOverviewReminders(inputs, ["healthy"]);
    expect(healthyStarred.entries.map((entry) => entry.id)).not.toContain("expired");
    const starredAuth = buildOverviewReminders(inputs, ["expired"]);
    expect(starredAuth.mode).toBe("reminders");
    expect(starredAuth.entries.map((entry) => entry.id)).toEqual(["expired"]);
  });

  it("keeps the same scope after a simulated reopen", () => {
    const stars = ["tight", "healthy"];
    const before = resolveWatchScope(watchItems(), stars);
    // A reopen re-reads the persisted list and rebuilds the scope
    const persisted = JSON.parse(JSON.stringify(stars)) as string[];
    const after = resolveWatchScope(watchItems(), persisted);
    expect(after.watched.map((entry) => entry.id)).toEqual(before.watched.map((entry) => entry.id));
    expect(computeLowestRemaining(after.watched).percent).toBe(
      computeLowestRemaining(before.watched).percent,
    );
  });

  it("persists stars through a single shared settings write per toggle", async () => {
    const writeWatchlist = vi.fn(async (next: string[]) => ({ ok: true, stars: next }));
    let stars: string[] = [];
    for (const id of ["tight", "healthy"]) {
      const result = await writeWatchlist(toggleStar(stars, id));
      stars = result.stars;
    }
    expect(writeWatchlist).toHaveBeenCalledTimes(2);
    expect(stars).toEqual(["tight", "healthy"]);
  });
});
