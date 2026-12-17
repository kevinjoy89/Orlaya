import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

describe("watchlist wiring", () => {
  it("passes stars and the star toggle from the quota section into the view", () => {
    const section = read("src/panel/pages/quick-panel/quota/QuotaSection.tsx");
    expect(section).toContain("stars={state.stars}");
    expect(section).toContain("onToggleStar=");
    expect(section).toContain("starError=");
    expect(section).toContain("runtime.toggleStar");
  });

  it("renders the reminder block in the overview reminder slot", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("QuotaReminders");
    expect(page).toContain("reminders:");
    expect(page).toContain("slots={{");
    expect(page).toContain("onOpenQuota");
  });

  it("does not widen the quota page by the watch scope", () => {
    const view = read("src/panel/pages/quick-panel/quota/QuotaView.tsx");
    // The visible list must come from the source filter only
    expect(view).toContain("filterQuotaItems(accounts, activeFilter)");
    expect(view).not.toContain("filterQuotaItems(watchScope");
  });

  it("keeps the watchlist persistence in the gateway settings so both windows share it", () => {
    const storage = read("src/panel/pages/quick-panel/watchlist/storage.ts");
    expect(storage).toContain('"/api/quick-panel/quota?preferences=1"');
    expect(storage).toContain("WATCHLIST_SETTINGS_KEY");
    const repo = read("src/lib/db/repos/settingsRepo.ts");
    expect(repo).toContain("quotaWatchlist");
    const route = read("src/server/routes/api/settings/route.ts");
    expect(route).toContain("quotaWatchlist");
  });
});
