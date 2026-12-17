import { expect, it, vi } from "vitest";
import { GET, PATCH } from "@/server/routes/api/quick-panel/quota/route";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(async (): Promise<Record<string, unknown>> => ({ quotaWatchlist: ["a"], password: "secret" })),
  write: vi.fn(),
  usage: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/lib/db/index.js", () => ({
  getSettings: mocks.settings,
  updateSettings: mocks.write,
  getProviderConnectionById: async () => ({ provider: "claude" }),
}));
vi.mock("@/server/routes/api/providers/client/route", () => ({ GET: mocks.list }));
vi.mock("@/server/routes/api/usage/[connectionId]/route", () => ({ GET: mocks.usage }));

const url = "http://localhost/api/quick-panel/quota";
const row = {
  id: "a", provider: "claude", authType: "oauth", email: "private@example.invalid",
  proxyUrl: "secret", lastError: "secret", accessToken: "secret",
};

it("projects the connection list before returning it to the panel", async () => {
  mocks.list.mockImplementation(() => Response.json({ connections: [row] }));
  const response = await GET(new Request(url));
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({ connections: [{
    id: "a", provider: "claude", authType: "oauth", isActive: true, name: "p***@example.invalid",
  }] });
  mocks.settings.mockResolvedValueOnce({ quotaWatchlist: [], password: "secret", maskAccountInfo: false });
  const unmasked = await (await GET(new Request(url))).json();
  expect(unmasked.connections[0].name).toBe(row.email);
  expect(JSON.stringify(unmasked)).not.toContain("secret");
});

it("projects quota rows and preserves auth status without diagnostics", async () => {
  const request = new Request(url + "?connectionId=a&force=1");
  mocks.usage.mockResolvedValueOnce(Response.json({
    error: "secret", accessToken: "secret",
    quotas: { session: { total: 100, used: 95, remaining: 5, remainingPercentage: 5, token: "secret" } },
  }));
  const result = await (await GET(request)).json();
  expect(result.quotas[0].remainingPercentage).toBe(5);
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(mocks.usage).toHaveBeenCalledWith(request, { params: { connectionId: "a" } });
  mocks.usage.mockResolvedValueOnce(Response.json({ error: "secret" }, { status: 401 }));
  const denied = await GET(request);
  expect(denied.status).toBe(401);
  expect(await denied.json()).toEqual({ error: "quota_unavailable" });
});

it("limits preference reads and writes to panel fields", async () => {
  expect(await (await GET(new Request(url + "?preferences=1"))).json())
    .toEqual({ quotaWatchlist: ["a"], maskAccountInfo: true });
  const request = (quotaWatchlist: unknown) => new Request(url, {
    method: "PATCH", body: JSON.stringify({ quotaWatchlist, requireLogin: false }),
  });
  expect((await PATCH(request([" "]))).status).toBe(400);
  expect(mocks.write).not.toHaveBeenCalled();
  expect(await (await PATCH(request(["b"]))).json()).toEqual({ ok: true });
  expect(mocks.write).toHaveBeenCalledWith({ quotaWatchlist: ["b"] });
});
