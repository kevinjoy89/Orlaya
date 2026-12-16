import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  backfillCodexEmails: vi.fn(),
}));


vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
}));

vi.mock("@/lib/oauth/providers", () => ({
  backfillCodexEmails: mocks.backfillCodexEmails,
}));

vi.mock("@/shared/constants/providers", () => ({
  USAGE_SUPPORTED_PROVIDERS: ["claude", "kiro"],
  USAGE_APIKEY_PROVIDERS: ["kiro"],
}));

import { GET } from "@/server/routes/api/providers/client/route.js";

function makeConnections(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `conn-${index + 1}`,
    provider: "claude",
    authType: "oauth",
    isActive: true,
    priority: index + 1,
    name: `Account ${index + 1}`,
  }));
}

async function callGet(query = "") {
  const response = await GET(
    new Request(`http://localhost/api/providers/client${query}`),
  );
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.backfillCodexEmails.mockResolvedValue(undefined);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/api/providers/client pagination", () => {
  it("keeps the default page size when no pagination parameters are supplied", async () => {
    mocks.getProviderConnections.mockResolvedValue(makeConnections(30));

    const { body } = await callGet();

    expect(body.connections).toHaveLength(20);
    expect(body.pagination).toMatchObject({
      page: 1,
      pageSize: 20,
      total: 30,
      totalPages: 2,
      truncated: false,
    });
  });

  it("treats an empty pageSize parameter as the default instead of a full-list request", async () => {
    mocks.getProviderConnections.mockResolvedValue(makeConnections(30));

    const { body } = await callGet("?pageSize=");

    expect(body.connections).toHaveLength(20);
    expect(body.pagination).toMatchObject({ pageSize: 20, total: 30 });
  });

  it("returns the full list only when all=1 is explicit", async () => {
    mocks.getProviderConnections.mockResolvedValue(makeConnections(30));

    const { body } = await callGet("?all=1");

    expect(body.connections).toHaveLength(30);
    expect(body.pagination).toMatchObject({
      page: 1,
      pageSize: 30,
      total: 30,
      totalPages: 1,
      truncated: false,
    });
  });

  it("caps all=1 at MAX_ALL_PAGE_SIZE and reports truncation", async () => {
    mocks.getProviderConnections.mockResolvedValue(makeConnections(2001));

    const { body } = await callGet("?all=1");

    expect(body.connections).toHaveLength(2000);
    expect(body.pagination).toMatchObject({
      pageSize: 2000,
      total: 2001,
      truncated: true,
    });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("capped at 2000"),
    );
  });

  it("clamps an oversized pageSize to MAX_PAGE_SIZE", async () => {
    mocks.getProviderConnections.mockResolvedValue(makeConnections(30));

    const { body } = await callGet("?pageSize=10000");

    expect(body.connections).toHaveLength(30);
    expect(body.pagination).toMatchObject({ pageSize: 500, total: 30 });
  });

  it("slices the requested page", async () => {
    mocks.getProviderConnections.mockResolvedValue(makeConnections(30));

    const { body } = await callGet("?page=2&pageSize=10");

    expect(body.connections).toHaveLength(10);
    expect(body.connections[0].id).toBe("conn-11");
    expect(body.pagination).toMatchObject({ page: 2, pageSize: 10, totalPages: 3 });
  });
});
