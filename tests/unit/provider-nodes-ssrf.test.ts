import { describe, it, expect, vi, beforeEach } from "vitest";

// provider-nodes 写入侧是 executor / validate / test 全链路的内网地址入口，
// 必须在入库前拦截，否则下游所有 buildUrl 都会拿到内部目标

const { createNodeMock, updateNodeMock, getNodeMock, localFlag } = vi.hoisted(() => ({
  createNodeMock: vi.fn(),
  updateNodeMock: vi.fn(),
  getNodeMock: vi.fn(),
  localFlag: { value: false },
}));

vi.mock("@/server/nodeUrlGuard.js", async () => {
  const { assertPublicUrl } = await import("../../engine/utils/ssrfGuard.js");
  return {
    isNodeUrlAllowed: (request: unknown, url: string) => {
      if (!url) return true;
      if (!request) return false;
      if (localFlag.value) return true;
      try {
        assertPublicUrl(url);
        return true;
      } catch {
        return false;
      }
    },
  };
});
vi.mock("@/models", () => ({
  createProviderNode: createNodeMock,
  getProviderNodes: vi.fn(async () => []),
  getProviderNodeById: getNodeMock,
  updateProviderNode: updateNodeMock,
  deleteProviderNode: vi.fn(),
  deleteProviderConnectionsByProvider: vi.fn(),
  getProviderConnections: vi.fn(async () => []),
  updateProviderConnection: vi.fn(),
}));

const { POST } = await import("../../src/server/routes/api/provider-nodes/route.js");
const { PUT } = await import(
  "../../src/server/routes/api/provider-nodes/[id]/route.js"
);

const params = { params: Promise.resolve({ id: "node-1" }) };

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api/provider-nodes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function put(body: Record<string, unknown>) {
  return new Request("http://localhost/api/provider-nodes/node-1", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const NODE_BODY = {
  name: "n",
  prefix: "px",
  apiType: "chat",
  type: "openai-compatible",
};

beforeEach(() => {
  createNodeMock.mockReset();
  updateNodeMock.mockReset();
  getNodeMock.mockReset();
  localFlag.value = false;
  createNodeMock.mockResolvedValue({ id: "node-1" });
  updateNodeMock.mockResolvedValue({ id: "node-1" });
  getNodeMock.mockResolvedValue({ id: "node-1", type: "openai-compatible" });
});

describe("provider-nodes write-side SSRF guard", () => {
  it("rejects an internal baseUrl on create for a remote caller", async () => {
    const res = await POST(post({ ...NODE_BODY, baseUrl: "http://169.254.169.254" }));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(createNodeMock).not.toHaveBeenCalled();
  });

  it("rejects an internal baseUrl on update for a remote caller", async () => {
    const res = await PUT(put({ ...NODE_BODY, baseUrl: "http://10.0.0.5:8080" }), params);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(updateNodeMock).not.toHaveBeenCalled();
  });

  it("accepts a public baseUrl on create", async () => {
    const res = await POST(post({ ...NODE_BODY, baseUrl: "https://api.example.com/v1" }));

    expect(res.status).toBe(201);
    expect(createNodeMock).toHaveBeenCalled();
  });

  it("keeps a self-hosted baseUrl usable for the local host", async () => {
    localFlag.value = true;
    const res = await POST(post({ ...NODE_BODY, baseUrl: "http://127.0.0.1:11434/v1" }));

    expect(res.status).toBe(201);
    expect(createNodeMock).toHaveBeenCalled();
  });
});
