// Shell-gated startup contract: the gateway refuses to run without the
// desktop-shell guard environment, and rejects invalid startup arguments
// instead of guessing (migration plan: startup must refuse on bad input).
import { describe, it, expect, afterEach } from "vitest";
import { isShellLaunchEnv } from "../../src/server/panelGuard.js";
import { parseStandaloneArgs } from "../../src/server/main.js";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env.ORLAYA_PANEL_GUARD = ORIGINAL_ENV.ORLAYA_PANEL_GUARD;
  process.env.ORLAYA_PANEL_GUARD_TOKEN = ORIGINAL_ENV.ORLAYA_PANEL_GUARD_TOKEN;
});

describe("shell launch environment gate", () => {
  it("refuses without guard env", () => {
    delete process.env.ORLAYA_PANEL_GUARD;
    delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    expect(isShellLaunchEnv()).toBe(false);
  });

  it("refuses with guard flag but no token", () => {
    process.env.ORLAYA_PANEL_GUARD = "1";
    delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    expect(isShellLaunchEnv()).toBe(false);
  });

  it("accepts guard flag plus token", () => {
    process.env.ORLAYA_PANEL_GUARD = "1";
    process.env.ORLAYA_PANEL_GUARD_TOKEN = "some-token";
    expect(isShellLaunchEnv()).toBe(true);
  });
});

describe("standalone argument parsing", () => {
  it("parses a valid port", () => {
    expect(parseStandaloneArgs(["--port", "20128"])).toEqual({ port: 20128, host: undefined });
    expect(parseStandaloneArgs(["--port=20128", "--host", "127.0.0.1"])).toEqual({ port: 20128, host: "127.0.0.1" });
  });

  it("rejects a missing port", () => {
    expect(() => parseStandaloneArgs([])).toThrow(/Missing required --port/);
  });

  it("rejects a non-numeric port", () => {
    expect(() => parseStandaloneArgs(["--port", "abc"])).toThrow(/Invalid --port value/);
  });

  it("rejects an out-of-range port", () => {
    expect(() => parseStandaloneArgs(["--port", "0"])).toThrow(/Invalid --port value/);
    expect(() => parseStandaloneArgs(["--port", "70000"])).toThrow(/Invalid --port value/);
  });

  it("rejects unknown arguments", () => {
    expect(() => parseStandaloneArgs(["--port", "20128", "--wat"])).toThrow(/Unknown argument/);
  });
});
