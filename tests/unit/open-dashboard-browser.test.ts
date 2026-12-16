/**
 * Verify source-aware browser launching and POST /api/provider-link/open-dashboard
 * without launching real desktop windows
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const realOpenInBrowser = await vi.importActual<typeof import("@/lib/openInBrowser")>(
  "@/lib/openInBrowser",
);
const { openInTargetBrowser } = realOpenInBrowser;

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  findBrowserSessions: vi.fn(),
  openInTargetBrowser: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  updateProviderConnection: mocks.updateProviderConnection,
}));

vi.mock("@/lib/providerLinkStorage", () => ({
  findBrowserSessions: mocks.findBrowserSessions,
}));

vi.mock("@/lib/openInBrowser", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    openInTargetBrowser: mocks.openInTargetBrowser,
  };
});

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://127.0.0.1/api/provider-link/open-dashboard", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("openInTargetBrowser helper", () => {
  it("opens Edge directly via bundle id on macOS when single profile is active", async () => {
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "" }));

    const result = await openInTargetBrowser(
      { url: "https://u1s1app.com/dashboard", browser: "Edge", profile: "Default" },
      { platform: "darwin", runCommand, countProfiles: () => 1 },
    );

    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand).toHaveBeenCalledWith(expect.stringMatching(/open$/), [
      "-b",
      "com.microsoft.edgemac",
      "https://u1s1app.com/dashboard",
    ]);
    expect(result).toEqual({
      opened: true,
      browser: "Edge",
      profile: "Default",
      fallbackUsed: false,
    });
  });

  it("passes --profile-directory when Edge has multiple profiles or non-Default profile", async () => {
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "" }));

    const result = await openInTargetBrowser(
      { url: "https://u1s1app.com/dashboard", browser: "Chrome", profile: "Profile 1" },
      { platform: "darwin", runCommand, countProfiles: () => 2 },
    );

    expect(runCommand).toHaveBeenCalledWith(expect.stringMatching(/open$/), [
      "-b",
      "com.google.Chrome",
      "-n",
      "--args",
      "--profile-directory=Profile 1",
      "https://u1s1app.com/dashboard",
    ]);
    expect(result).toEqual({
      opened: true,
      browser: "Chrome",
      profile: "Profile 1",
      fallbackUsed: false,
    });

    runCommand.mockClear();
    await openInTargetBrowser(
      { url: "https://u1s1app.com/dashboard", browser: "Edge", profile: "Default" },
      { platform: "darwin", runCommand, countProfiles: () => 2 },
    );
    expect(runCommand).toHaveBeenCalledWith(expect.stringMatching(/open$/), [
      "-b",
      "com.microsoft.edgemac",
      "-n",
      "--args",
      "--profile-directory=Default",
      "https://u1s1app.com/dashboard",
    ]);
  });

  it("never forwards untrusted profile strings or non-http URLs", async () => {
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "" }));

    await expect(
      openInTargetBrowser(
        { url: "file:///etc/passwd", browser: "Chrome", profile: "Default" },
        { platform: "darwin", runCommand },
      ),
    ).rejects.toThrow("Unsupported URL protocol");
    expect(runCommand).not.toHaveBeenCalled();

    await openInTargetBrowser(
      { url: "https://u1s1app.com/dashboard", browser: "Safari", profile: "Profile 9f8a12cd" },
      { platform: "darwin", runCommand, countProfiles: () => 3 },
    );
    expect(runCommand).toHaveBeenCalledWith(expect.stringMatching(/open$/), [
      "-b",
      "com.apple.Safari",
      "https://u1s1app.com/dashboard",
    ]);
  });

  it("falls back to default OS browser when the target browser is unavailable", async () => {
    const runCommand = vi.fn(async (_bin: string, args: string[]) => {
      if (args.includes("-b") || args.includes("-a")) {
        throw new Error("Unable to find application");
      }
      return { stdout: "", stderr: "" };
    });

    const result = await openInTargetBrowser(
      { url: "https://u1s1app.com/dashboard", browser: "Brave", profile: "Default" },
      { platform: "darwin", runCommand, countProfiles: () => 1 },
    );

    expect(runCommand).toHaveBeenLastCalledWith(expect.stringMatching(/open$/), [
      "https://u1s1app.com/dashboard",
    ]);
    expect(result).toEqual({
      opened: true,
      browser: null,
      profile: null,
      fallbackUsed: true,
    });
  });

  it("passes profile directory on Windows desktop", async () => {
    const openWithPackage = vi.fn(async () => undefined);

    const result = await openInTargetBrowser(
      { url: "https://u1s1app.com/dashboard", browser: "Edge", profile: "Profile 2" },
      { platform: "win32", openWithPackage },
    );

    expect(openWithPackage).toHaveBeenCalledWith("https://u1s1app.com/dashboard", {
      app: {
        name: "msedge",
        arguments: ["--profile-directory=Profile 2"],
      },
    });
    expect(result).toEqual({
      opened: true,
      browser: "Edge",
      profile: "Profile 2",
      fallbackUsed: false,
    });
  });
});

describe("POST /api/provider-link/open-dashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateProviderConnection.mockResolvedValue({});
    mocks.openInTargetBrowser.mockResolvedValue({
      opened: true,
      browser: "Edge",
      profile: "Default",
      fallbackUsed: false,
    });
  });

  it("uses recorded sourceBrowser and sourceProfile without re-scanning browser stores", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "u1-edge",
      provider: "u1s1-cn",
      providerSpecificData: {
        accessToken: "edge-jwt",
        sourceBrowser: "Edge",
        sourceProfile: "Profile 1",
      },
    });

    const { POST } = await import("@/server/routes/api/provider-link/open-dashboard/route");
    const response = await POST(makeRequest({ connectionId: "u1-edge" }));

    expect(response.status).toBe(200);
    expect(mocks.findBrowserSessions).not.toHaveBeenCalled();
    expect(mocks.openInTargetBrowser).toHaveBeenCalledWith({
      url: "https://u1s1app.com/dashboard",
      browser: "Edge",
      profile: "Profile 1",
    });
  });

  it("infers and backfills missing sourceBrowser on legacy u1s1 connections before opening", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "u1-legacy",
      provider: "u1s1",
      providerSpecificData: {
        accessToken: "chrome-jwt",
        u1s1UserId: "535",
      },
    });
    mocks.findBrowserSessions.mockReturnValue({
      scannedStores: 2,
      tokens: [
        {
          token: "edge-jwt",
          expiry: 1_900_000_000,
          mtimeMs: 2000,
          isAuthKey: true,
          browser: "Edge",
          profile: "Default",
          claims: { userId: "999" },
        },
        {
          token: "chrome-jwt",
          expiry: 1_900_000_000,
          mtimeMs: 1000,
          isAuthKey: true,
          browser: "Chrome",
          profile: "Profile 2",
          claims: { userId: "535" },
        },
      ],
    });
    mocks.openInTargetBrowser.mockResolvedValue({
      opened: true,
      browser: "Chrome",
      profile: "Profile 2",
      fallbackUsed: false,
    });

    const { POST } = await import("@/server/routes/api/provider-link/open-dashboard/route");
    const response = await POST(makeRequest({ connectionId: "u1-legacy" }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.findBrowserSessions).toHaveBeenCalledWith("u1s1");
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("u1-legacy", {
      providerSpecificData: {
        accessToken: "chrome-jwt",
        u1s1UserId: "535",
        sourceBrowser: "Chrome",
        sourceProfile: "Profile 2",
      },
    });
    expect(mocks.openInTargetBrowser).toHaveBeenCalledWith({
      url: "https://u1s1.dev/dashboard",
      browser: "Chrome",
      profile: "Profile 2",
    });
    expect(data).toEqual({
      ok: true,
      url: "https://u1s1.dev/dashboard",
      browser: "Chrome",
      profile: "Profile 2",
      fallbackUsed: false,
    });
  });

  it("rejects providers without external dashboard check-in", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "xc-1",
      provider: "xingchiapi",
      providerSpecificData: {},
    });

    const { POST } = await import("@/server/routes/api/provider-link/open-dashboard/route");
    const response = await POST(makeRequest({ connectionId: "xc-1" }));
    expect(response.status).toBe(400);
    expect(mocks.openInTargetBrowser).not.toHaveBeenCalled();
  });
});
