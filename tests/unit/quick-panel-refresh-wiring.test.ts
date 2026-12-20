import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

describe("quick panel page refresh wiring", () => {
  const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");

  it("reads the panel refresh preference and passes its interval to the overview", () => {
    expect(page).toContain("useQuickPanelRefresh");
    expect(page).toContain("intervalMs: refreshSettings.intervalMs");
    expect(page).toContain("sessionStatus: state.status");
    expect(page).toContain("identity,");
  });

  it("shows the last successful update, the failure note and the manual refresh in the footer", () => {
    expect(page).toContain("updatedAt={freshness.updatedAt}");
    expect(page).toContain("refreshing={freshness.refreshing}");
    expect(page).toContain("refreshError={freshness.error");
  });

  it("clears panel data as soon as the session locks", () => {
    expect(page).toContain("clearQuickPanelQuotaCache()");
    expect(page).toContain('state.status === "locked"');
  });

  it("keeps the footer stamp on an offline page and keeps refresh failures out of the shared hints", () => {
    // A page whose details are not being fetched still shows the last success,
    // so an empty details list must not erase the stamp
    expect(page).toContain('state.status === "ready" ? details : [overview.state]');
    const hints = page.match(/<AlertHints[\s\S]*?\/>/)?.[0];
    expect(hints).toBeDefined();
    expect(hints).not.toContain("refreshError");
    expect(hints).not.toContain("onRefresh");
  });

  it("keeps the routing page mounted while the panel is hidden", () => {
    // The feed closes its stream on the hidden event and keeps the last
    // snapshot, so unmounting the page would throw that snapshot away
    expect(page).not.toContain('activeTab === "routing" && panelVisible');
  });

  it("reads the shared interval only through tray defaults", () => {
    // The tray interval is a desktop shell setting; the panel must never read
    // or write it from the panel window
    expect(page).not.toContain("trayUsageInterval");
    const refresh = read("src/panel/pages/quick-panel/useQuickPanelRefresh.ts");
    expect(refresh).not.toContain("trayUsageInterval");
    expect(refresh).toContain("quickPanelBridge.trayDefaults()");
    expect(refresh).toContain("parsePanelPreferences");
  });

  it("stops the overview polling on collapse and restarts it on every reopen", () => {
    const hook = read("src/panel/pages/quick-panel/useUsageOverview.ts");
    const session = read("src/panel/pages/quick-panel/useQuickPanelSession.ts");
    expect(session).toContain("QUICK_PANEL_HIDDEN_EVENT");
    expect(hook).toContain("store.stop()");
    expect(hook).toContain("store.start()");
    expect(session).toContain("visibilitychange");
  });
});

describe("quick panel account identity reaches the cache", () => {
  it("publishes the probe identity from the session hook and passes it to the overview", () => {
    const hook = read("src/panel/pages/quick-panel/useQuickPanelSession.ts");
    expect(hook).toContain("CACHE_IDENTITY_LOCKED");
    expect(hook).toContain("setIdentity(result.identity");
    expect(hook).toContain("return { state, identity, refresh, visible, expire }");
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("<SessionPanel key={identity} {...session}");
    expect(page).toContain("onUnauthorized: expire");
  });
});

describe("quick panel refresh settings live in the desktop shell", () => {
  it("is absent from the gateway settings row", () => {
    const settings = read("src/lib/db/repos/settingsRepo.ts");
    expect(settings).not.toContain("quickPanelAutoRefresh");
    expect(settings).not.toContain("quickPanelRefreshInterval");
    const route = read("src/server/routes/api/settings/route.ts");
    expect(route).not.toContain("quickPanelAutoRefresh");
    expect(route).not.toContain("quickPanelRefreshInterval");
  });

  it("is served to the panel by the narrow read-only shell command", () => {
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    expect(rust).toContain("quickPanelAutoRefresh");
    expect(rust).toContain('"refreshInterval": settings.tray_usage_interval');
    // The panel ACL grants only the narrow commands; the settings command is
    // still listed as forbidden in the same module's capability assertion
    expect(rust).toContain("allow-shell-get-settings");
  });
});

it("reports the oldest visible success and a failed or incomplete refresh", async () => {
  const { pageFreshness } = await import("@/panel/pages/quick-panel/refresh/freshness");
  const usage = { updatedAt: 20, refreshing: false, error: false };
  const cost = { updatedAt: 10, refreshing: false, error: true };
  expect(pageFreshness([usage, cost])).toEqual(cost);
  expect(pageFreshness([usage, { ...cost, updatedAt: null, refreshing: true }]))
    .toMatchObject({ updatedAt: null, refreshing: true });
});

it("alerts on stale visible costs and rankings but ignores a hidden overview failure", async () => {
  const { visibleUsageFreshness } = await import("@/panel/pages/quick-panel/refresh/freshness");
  const fresh = { updatedAt: 20, refreshing: false, error: false };
  const failed = { updatedAt: 10, refreshing: false, error: true };
  for (const tab of ["overview", "usage"] as const) {
    for (const details of [[failed, fresh], [fresh, failed]]) {
      expect(visibleUsageFreshness(tab, fresh, details))
        .toMatchObject({ error: true, retainedError: true, updatedAt: 10 });
    }
  }
  expect(visibleUsageFreshness("usage", failed, [fresh, fresh]))
    .toMatchObject({ error: false, retainedError: false });
  expect(visibleUsageFreshness("overview", failed, [fresh, fresh]).retainedError).toBe(true);
  expect(visibleUsageFreshness("usage", fresh, [{ ...failed, updatedAt: null }]))
    .toMatchObject({ error: true, retainedError: false });
});
