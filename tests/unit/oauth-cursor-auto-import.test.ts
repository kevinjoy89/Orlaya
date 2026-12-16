import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fsPromises from "fs/promises";

// Mock os
vi.mock("os", () => ({
  default: { homedir: vi.fn(() => "/mock/home") },
  homedir: vi.fn(() => "/mock/home"),
}));

// Mock fs/promises
vi.mock("fs/promises", () => ({
  access: vi.fn(),
  constants: { R_OK: 4 },
}));

// execFile 是 callback 风格，route 用 promisify 包过：这里按命令名控制结果
const { execFileMock, execResults } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  execResults: new Map(),
}));

vi.mock("child_process", () => ({ execFile: execFileMock }));

// 共享 mock db 实例：实现走 prepare(...).get(key)
const mockDbInstance = {
  prepare: vi.fn(),
  close: vi.fn(),
  __throwOnConstruct: false,
};

// 实现走 CJS 的 require("better-sqlite3")，所以 mock 必须把构造函数本身当模块导出，
// 不能包一层 { default: ... } —— 否则 require 拿到的是命名空间对象，new 会失败
vi.mock("better-sqlite3", () => {
  const MockDatabase = class {
    constructor() {
      if (mockDbInstance.__throwOnConstruct) {
        throw new Error("SQLITE_CANTOPEN");
      }
      return mockDbInstance;
    }
  };
  MockDatabase.default = MockDatabase;
  return MockDatabase;
});

// We need to dynamically import after mocks are registered
let GET;

const DARWIN_MAIN =
  "/mock/home/Library/Application Support/Cursor/User/globalStorage/state.vscdb";
const DARWIN_INSIDERS =
  "/mock/home/Library/Application Support/Cursor - Insiders/User/globalStorage/state.vscdb";

/**
 * 让 sqlite3 CLI 按查询里的 key 返回预设值
 *
 * @param {Record<string, string>} rows key → value 映射
 */
function mockCliRows(rows) {
  execFileMock.mockImplementation((cmd, args, opts, cb) => {
    const done = typeof opts === "function" ? opts : cb;
    if (cmd !== "sqlite3") return done(new Error(`${cmd} not available`));
    const sql = String(args?.[1] ?? "");
    for (const [key, value] of Object.entries(rows)) {
      if (sql.includes(key)) return done(null, { stdout: `${value}\n` });
    }
    done(null, { stdout: "" });
  });
}

describe("GET /api/oauth/cursor/auto-import", () => {
  const originalPlatform = process.platform;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockDbInstance.__throwOnConstruct = false;
    execFileMock.mockReset();
    execResults.clear();
    // 默认：sqlite3 / which 都不可用，除非用例显式设置
    execFileMock.mockImplementation((cmd, _args, opts, cb) => {
      const done = typeof opts === "function" ? opts : cb;
      const result = execResults.get(cmd);
      if (!result || result.error) done(new Error(`${cmd} not available`));
      else done(null, { stdout: result.stdout ?? "" });
    });
    // Force darwin so macOS-specific logic is exercised
    Object.defineProperty(process, "platform", { value: "darwin", writable: true });
    // Re-import to pick up fresh mocks each run
    const mod = await import("../../src/server/routes/api/oauth/cursor/auto-import/route.js");
    GET = mod.GET;
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform, writable: true });
  });

  // ── 路径探测 ──────────────────────────────────────────────────────────

  it("reports every probed location when no cursor db is readable", async () => {
    vi.mocked(fsPromises.access).mockRejectedValue(new Error("ENOENT"));

    const body = await (await GET()).json();

    expect(body.found).toBe(false);
    expect(body.error).toContain("Cursor database not found. Checked locations:");
    // 稳定版与 Insiders 两个候选目录都要出现在提示里（方便用户自查）
    expect(body.error).toContain(DARWIN_MAIN);
    expect(body.error).toContain(DARWIN_INSIDERS);
  });

  it("probes the Windows AppData locations on win32", async () => {
    Object.defineProperty(process, "platform", { value: "win32", writable: true });
    vi.mocked(fsPromises.access).mockRejectedValue(new Error("ENOENT"));

    const body = await (await GET()).json();

    expect(body.found).toBe(false);
    expect(body.error).toContain("Roaming/Cursor/User/globalStorage/state.vscdb");
    expect(body.error).toContain("Local/Programs/Cursor/User/globalStorage/state.vscdb");
  });

  it("probes the .config locations on non-macOS platforms", async () => {
    Object.defineProperty(process, "platform", { value: "freebsd", writable: true });
    vi.mocked(fsPromises.access).mockRejectedValue(new Error("ENOENT"));

    const body = await (await GET()).json();

    expect(body.found).toBe(false);
    expect(body.error).toContain(".config/Cursor/User/globalStorage/state.vscdb");
    expect(body.error).toContain(".config/cursor/User/globalStorage/state.vscdb");
  });

  // ── 抽取（走 CLI 策略）─────────────────────────────────────────────────
  //
  // 内置 better-sqlite3 策略用的是 CJS 的 require()，在原生 ESM 的 vitest 环境里
  // 不存在该符号（route 内部 catch 后会退到 CLI），因此单测只能覆盖 CLI 策略。
  // 两条策略共用同一套取值/归一化语义（key 优先级 + JSON 字符串解包）。

  it("extracts tokens through the sqlite3 CLI", async () => {
    vi.mocked(fsPromises.access).mockResolvedValue();
    mockCliRows({
      "cursorAuth/accessToken": "test-token",
      "storage.serviceMachineId": "test-machine-id",
    });

    const body = await (await GET()).json();

    expect(body).toEqual({
      found: true,
      accessToken: "test-token",
      machineId: "test-machine-id",
    });
  });

  it("unwraps JSON-encoded string values", async () => {
    vi.mocked(fsPromises.access).mockResolvedValue();
    mockCliRows({
      "cursorAuth/accessToken": '"json-token"',
      "storage.serviceMachineId": '"json-machine-id"',
    });

    const body = await (await GET()).json();

    expect(body.accessToken).toBe("json-token");
    expect(body.machineId).toBe("json-machine-id");
  });

  // ── 回退链 ────────────────────────────────────────────────────────────

  it("falls back to the sqlite3 CLI when native bindings are unavailable", async () => {
    vi.mocked(fsPromises.access).mockResolvedValue();
    mockDbInstance.__throwOnConstruct = true;
    execResults.set("sqlite3", { stdout: "cli-token\n" });

    const body = await (await GET()).json();

    expect(body.found).toBe(true);
    expect(body.accessToken).toBe("cli-token");
  });

  it("asks for manual input when both extraction strategies fail", async () => {
    vi.mocked(fsPromises.access).mockResolvedValue();
    mockDbInstance.__throwOnConstruct = true;

    const body = await (await GET()).json();

    expect(body).toEqual({
      found: false,
      windowsManual: true,
      dbPath: DARWIN_MAIN,
    });
  });

  // ── Linux 前置校验 ────────────────────────────────────────────────────

  it("refuses to import on Linux when Cursor does not look installed", async () => {
    Object.defineProperty(process, "platform", { value: "linux", writable: true });
    vi.mocked(fsPromises.access).mockImplementation(async (target) => {
      // db 文件存在，但 .desktop 入口不存在
      if (String(target).endsWith(".desktop")) throw new Error("ENOENT");
      return undefined;
    });

    const body = await (await GET()).json();

    expect(body.found).toBe(false);
    expect(body.error).toContain("does not appear to be installed");
  });
});
