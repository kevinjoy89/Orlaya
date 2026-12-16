import { describe, expect, it } from "vitest";
import fs from "node:fs";

// POST /api/version/update was retired with the npm-based CLI updater: the
// route must respond 410 Gone so stale clients get an explicit answer instead
// of a destructive npm install from an unverified channel.
describe("POST /api/version/update", () => {
  it("is retired with a 410 Gone response", () => {
    const src = fs.readFileSync(
      new URL("../../src/server/routes/api/version/update/route.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain("status: 410");
    expect(src).toContain("Updates are handled by the desktop shell");
    expect(src).not.toContain("spawnUpdater");
    expect(src).not.toContain("prepareUpdater");
    expect(src).not.toContain("killAppProcesses");
  });
});
