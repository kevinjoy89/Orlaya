import { describe, it, expect, vi, beforeEach } from "vitest";

// 共享守卫：同一份判定必须同时服务于 providers/validate、providers/[id]/models
// 与连接测试路径，避免「只修一个实例」的漏网
//
// The check resolves the hostname (a name that only resolves to an intranet
// address has to be blocked as well), so it is asynchronous.

const { localFlag } = vi.hoisted(() => ({ localFlag: { value: false } }));

vi.mock("@/server/guard.js", () => ({ isLocalRequest: () => localFlag.value }));

const { isNodeUrlAllowed } = await import("../../src/server/nodeUrlGuard.js");

const request = new Request("http://localhost/api/x");

beforeEach(() => {
  localFlag.value = false;
});

describe("isNodeUrlAllowed", () => {
  it("allows a public URL for a remote caller", async () => {
    expect(await isNodeUrlAllowed(request, "https://api.example.com/v1")).toBe(true);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data",
    "http://127.0.0.1:11434/v1",
    "http://10.0.0.5:8080",
    "http://192.168.1.10/v1",
    "http://localhost:8080",
  ])("rejects internal target %s for a remote caller", async (url) => {
    expect(await isNodeUrlAllowed(request, url)).toBe(false);
  });

  it("keeps internal targets reachable for the local host", async () => {
    localFlag.value = true;
    expect(await isNodeUrlAllowed(request, "http://127.0.0.1:11434/v1")).toBe(true);
  });

  it("refuses when the caller context is unknown", async () => {
    expect(await isNodeUrlAllowed(null, "http://127.0.0.1:11434/v1")).toBe(false);
  });

  it("treats a missing URL as allowed", async () => {
    expect(await isNodeUrlAllowed(request, "")).toBe(true);
  });
});
