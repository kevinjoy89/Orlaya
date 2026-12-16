// The quick panel usage endpoint must inherit the deny-by-default /api/*
// guard: without a dashboard session (or CLI token) it must never answer, so a
// remote caller cannot read aggregated usage.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: mocks.verifyDashboardAuthToken,
}));

const { dispatchGuard } = await import("../../src/server/guard.js");

const USAGE_PATH = "/api/quick-panel/usage/summary?source=gateway&period=day";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NODE_ENV = "production";
  mocks.getSettings.mockResolvedValue({ requireLogin: true });
  mocks.validateApiKey.mockResolvedValue(false);
  mocks.getConsistentMachineId.mockResolvedValue("cli-token");
  mocks.verifyDashboardAuthToken.mockResolvedValue(false);
});

describe("quick panel usage endpoint authorization", () => {
  it("rejects an unauthenticated request instead of serving usage", async () => {
    const response = await dispatchGuard(new Request(`http://localhost:20128${USAGE_PATH}`));
    expect(response).not.toBeNull();
    expect(response!.status).toBe(401);
  });

  it("allows a request with a valid dashboard session", async () => {
    mocks.verifyDashboardAuthToken.mockResolvedValue(true);
    const response = await dispatchGuard(
      new Request(`http://localhost:20128${USAGE_PATH}`, {
        headers: { cookie: "orlaya_session=token" },
      }),
    );
    expect(response).toBeNull();
  });
});
