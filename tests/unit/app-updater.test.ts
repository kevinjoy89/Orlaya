import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mocks = vi.hoisted(() => ({
  execSync: vi.fn(),
}));

vi.mock("child_process", () => ({
  spawn: vi.fn(),
  execSync: mocks.execSync,
}));

import { killAppProcesses } from "../../src/lib/appUpdater.js";

// The npm-based CLI updater was removed; appUpdater now only coordinates the
// process cleanup used by POST /api/version/shutdown.
describe("appUpdater process cleanup", () => {
  it("matches only Orlaya-branded and server processes, never unrelated ones", async () => {
    // ps aux format: USER PID %CPU %MEM ... COMMAND
    const psOutput = [
      "wei  1001   0.1 /Applications/Orlaya.app/Contents/MacOS/Orlaya --port 20128",
      "wei  1002   0.3 orlaya-node custom-server.js --port 20128",
      "wei  1003   0.2 next-server (v16)",
      "wei  1004   0.0 /usr/bin/vim config.txt",
      "wei  1005   1.0 Safari",
    ].join("\n");
    mocks.execSync.mockReturnValue(psOutput);

    vi.mock("../../src/lib/dataDir", () => ({ DATA_DIR: "/tmp/orlaya-app-updater-test" }));

    await killAppProcesses();

    const killed = mocks.execSync.mock.calls
      .map((c) => String(c[0]))
      .filter((cmd) => cmd.includes("kill -9"))
      .join(" ");
    for (const pid of ["1001", "1002", "1003"]) {
      expect(killed).toContain(`kill -9 ${pid}`);
    }
    expect(killed).not.toContain("kill -9 1004");
    expect(killed).not.toContain("kill -9 1005");
  });

  it("excludes explicit PIDs and never kills its own process", async () => {
    mocks.execSync.mockReset();
    const own = String(process.pid);
    mocks.execSync.mockImplementation((cmd: string) => {
      if (String(cmd).startsWith("ps ")) {
        return "wei  2001   0.2 orlaya-node custom-server.js\nwei  2002   0.2 orlaya-node custom-server.js";
      }
      return "";
    });

    await killAppProcesses([2002]);

    const killed = mocks.execSync.mock.calls
      .map((c) => String(c[0]))
      .filter((cmd) => cmd.includes("kill -9"))
      .join(" ");
    expect(killed).toContain("kill -9 2001");
    expect(killed).not.toContain("kill -9 2002");
    expect(killed).not.toContain(`kill -9 ${own}`);
  });

  it("the module no longer ships an npm updater", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../../src/lib/appUpdater.ts"),
      "utf8",
    );
    expect(src).not.toContain("prepareUpdater");
    expect(src).not.toContain("npmPackageName");
    expect(src).not.toContain("npx");
  });
});
