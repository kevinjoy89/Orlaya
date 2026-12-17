#!/usr/bin/env node
/**
 * Phase 4E 验收：**壳层链路自检**（真实二进制 + `ORLAYA_SHELL_SELFTEST` 接缝 + 信号回收）。
 *
 * 为什么需要它：壳层的大部分能力（托盘、菜单项、原生对话框）在自动化里**点不到**，而
 * task-7/task-8 两次验证证明了链路级测试的价值——最典型的是 updater 那条事件：
 * `emit_to(EventTarget::webview_window("main"))` 与 `AppHandle::listen` 目标类型不匹配 →
 * 事件**静默丢失**，只有"该出现的日志没出现"能发现它。此前那两条缝是临时加、跑完删，
 * 这里把 `ORLAYA_SHELL_SELFTEST`（`src/shell/selftest.rs`，**仅 debug 构建**）固化成可复跑门禁。
 *
 * Each scenario launches the real shell binary and sidecar
 *   A1 update-dialog          就绪后触发 request_update_check → 断言「监听已注册 + 收到结果」
 *   A2 open-settings:updates  就绪后触发 open_settings(Some("updates")) → 断言分段进入日志
 *   A3 quit                   就绪后走 window::quit（等价托盘「退出」）→ 断言回收
 *   A4 signal-only            不发接缝，直接 SIGTERM → 断言信号回收（接缝之外的基线）
 *   A5 tray-click             drives the tray click selftest → asserts observed visibility after single / double / rapid / menu rebuild
 *   A6 quick-panel           drives the restricted panel selftest → lifecycle, main hand-off, login expiry, offline, navigation and ACL checks
 *   A7 quick-panel-pin       drives placement, content height, pin, drag, redock and offscreen recovery checks
 *   A8 quick-panel-settings  drives the panel settings entry → unpinned collapse, pinned hold, hidden main window reopens, section=tray
 *   A9 tray-metric           drives the menu bar metric → icon clears, each metric keeps its own shape
 *   A10 quick-panel-shortcut drives the global shortcut → real registration, shared toggle path, rebind, unbind, conflict rollback
 *   A11 quick-panel-notify   drives the anomaly notifications → default off, denied permission, repeat suppression, escalation and recovery
 *
 * 每个场景收尾都断言四项：**壳退出 / orlaya-node 消失 / 端口释放 / `.gateway.pid` 已清**。
 *
 * 安全边界：临时 `DATA_DIR` + 临时 `HOME`（不碰真实 `~/.orlaya`，运行前后校验指纹），
 * 跑完清临时目录；残留进程会被检测并报红。
 *
 * 用法：
 *   node scripts/verify-shell.mjs [--bin <path>] [--scenario <id>] [--keep] [--timeout <秒>]
 *
 * 本机 crates.io 直连不可用时（首次需要编译），用镜像参数：
 *   ORLAYA_CARGO_ARGS='--config source.crates-io.replace-with="rsproxy" --config source.rsproxy.registry="sparse+https://rsproxy.cn/index/"' \
 *     node scripts/verify-shell.mjs
 *
 * Two constraints that cost a wasted round when missed:
 *   1. `--bin` must not point at a symlinked path such as `/tmp/...`, because on macOS
 *      `/tmp` is a link to `/private/tmp`. Tauri's `StartingBinary` rejects it with
 *      `current_exe() that contains a symlink`, which reads like a broken binary.
 *      Put the binary and the sidecar together in a non-symlinked directory such as
 *      `~/.cache/orlaya/<name>-verify/`.
 *   2. The sidecar is always read from `<SHELL_ROOT>/src-tauri/target/debug/orlaya-node`
 *      and ignores `--bin`. Swapping the `--bin` directory while copying only the shell
 *      makes the gateway fail to start.
 *
 * ⚠️ 会真的启动 GUI 窗口（需要可用的桌面会话），每个场景约 10–20 秒。
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i !== -1 && argv[i + 1] ? argv[i + 1] : d; };
const SHELL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(SHELL_ROOT, "..");
const BIN = argOf("--bin", join(SHELL_ROOT, "src-tauri", "target", "debug", "Orlaya"));
const SIDECAR = join(SHELL_ROOT, "src-tauri", "target", "debug", "orlaya-node");
const GATEWAY_DIR = join(REPO, "build", "gateway", "server");
const KEEP = argv.includes("--keep");
const ONLY = argOf("--scenario", null);
const TIMEOUT_MS = Number(argOf("--timeout", "90")) * 1000;

const results = [];
/** 本脚本亲自起的进程（壳 + 网关）。Z1 只断言**这些**都已退出：
 *  机器上可能合法地跑着另一个 Orlaya（例如 /Applications 里的安装版），
 *  用 `pgrep -f orlaya-node` 全局扫会把它误判成"残留"（2026-10-08 实测踩到）。 */
const ours = [];
const record = (id, title, ok, ev = "") => {
  results.push({ id, title, ok, ev });
  console.log(`  ${ok ? "✓" : "✗"} ${id} ${title}${ev ? `\n      ${ev}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fp = (p) => { try { const s = statSync(p, { throwIfNoEntry: false }); return s ? `${s.size}:${s.mtimeMs}` : "absent"; } catch { return "absent"; } };

/** 进程存活判定：**僵尸进程也算"已死"**——`kill(pid,0)` / `ps -p` 对僵尸都返回成功，
 *  这点 gateway.rs 的单测踩过一次（见 `gateway.rs` 的 `kills_grandchildren_not_just_the_direct_child`）。 */
function processAlive(pid) {
  try {
    const out = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
    if (!out) return false;
    return !out.startsWith("Z");
  } catch {
    return false;
  }
}

function portListening(port) {
  return new Promise((res) => {
    const s = net.connect({ host: "127.0.0.1", port });
    const done = (v) => { s.destroy(); res(v); };
    s.setTimeout(1500, () => done(false));
    s.on("error", () => done(false));
    s.on("connect", () => done(true));
  });
}


async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  console.error(`[shell] 等待超时：${label}`);
  return null;
}

// ---------------------------------------------------------------- 前置
// 单实例锁：先确认**没有别的 Orlaya 实例在跑**。
// 为什么必须查：`tauri-plugin-single-instance` 在 macOS 上用 `/tmp/<identifier>_si.sock`
// （`tauri-plugin-single-instance-2.5.2/src/platform_impl/macos.rs:66-72`，标识符里的 `.`/`-` 换成 `_`）；
// 若那个 socket 有人监听，被测进程会**静默 `exit(0)`**——四个场景全部零输出、超时，
// 看起来像"网关起不来"，实则是单实例把测试挡在门外（2026-10-08 实测踩到：/Applications 里装着一份在跑）。
// 直接连一下那个 socket 就能得到与插件一致的判断。
const SINGLETON_SOCKET = (() => {
  try {
    const conf = JSON.parse(readFileSync(join(SHELL_ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
    return `/tmp/${String(conf.identifier).replace(/[.-]/g, "_")}_si.sock`;
  } catch {
    return null;
  }
})();

function otherInstanceRunning() {
  if (!SINGLETON_SOCKET) return Promise.resolve(false);
  return new Promise((res) => {
    const s = net.connect(SINGLETON_SOCKET);
    const done = (v) => { s.destroy(); res(v); };
    s.setTimeout(500, () => done(false));
    s.on("error", () => done(false)); // NotFound / ConnectionRefused 都表示没有实例
    s.on("connect", () => done(true));
  });
}

if (SINGLETON_SOCKET && (await otherInstanceRunning())) {
  console.error(
    `[shell] 检测到另一个 Orlaya 实例正在运行（单实例 socket 有人监听：${SINGLETON_SOCKET}）。\n` +
    `[shell] 被测进程会静默 exit(0)，本脚本无法运行。请先退出那个实例（例如 /Applications/Orlaya.app）再跑。`
  );
  process.exit(2);
}

if (!statSync(BIN, { throwIfNoEntry: false })) {
  console.log(`[shell] 二进制不存在，先构建：${BIN}`);
  const extra = (process.env.ORLAYA_CARGO_ARGS || "").split(" ").filter(Boolean);
  try {
    execFileSync("cargo", ["build", "--bin", "orlaya", ...extra], { cwd: join(SHELL_ROOT, "src-tauri"), stdio: "inherit" });
  } catch {
    console.error("[shell] cargo build 失败（本机直连 crates.io 不可用时请设 ORLAYA_CARGO_ARGS，见文件头）");
    process.exit(2);
  }
}
if (!statSync(SIDECAR, { throwIfNoEntry: false })) {
  console.error(
    `[shell] 找不到 sidecar ${SIDECAR}\n` +
      "[shell] sidecar 路径固定为 <SHELL_ROOT>/src-tauri/target/debug/orlaya-node，与 --bin 无关；\n" +
      "[shell] 先跑 node scripts/stage-sidecar.mjs，或把 orlaya-node 拷到该路径。",
  );
  process.exit(2);
}
if (!existsSync(join(GATEWAY_DIR, "custom-server.js"))) {
  console.error(`[shell] 找不到网关负载 ${GATEWAY_DIR}，先跑：npm --prefix desktop-tauri run gateway:build`);
  process.exit(2);
}

// 真实数据目录指纹（每个场景前后都比一次）
const realDirs = [join(homedir(), ".orlaya")].map((p) => ({
  path: p,
  file: join(p, "db", "data.sqlite"),
  before: fp(join(p, "db", "data.sqlite")),
}));

// R1：debug 二进制里应当能找到接缝字符串（release 侧由 CI 对产物做同一断言，期望为 0）
try {
  const out = execFileSync("strings", [BIN], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  record("R1", "debug 二进制含自检接缝（release 产物应为 0 —— CI 侧同一断言，见 selftest.rs 头注）",
    out.includes("ORLAYA_SHELL_SELFTEST"), `strings ${BIN} 命中 ORLAYA_SHELL_SELFTEST`);
} catch (e) {
  record("R1", "debug 二进制含自检接缝", false, `strings 不可用或失败：${e.message}`);
}

// ---------------------------------------------------------------- 场景
const SCENARIOS = [
  {
    id: "A1", selftest: "update-dialog", sigterm: true,
    title: "update-dialog：监听注册 → updater → 结果 → 弹窗链",
    expect: [
      "[selftest] 网关就绪，触发场景",
      "已注册 shell:update-available 监听",
      "收到菜单触发的检查结果，弹出结果对话框",
    ],
  },
  {
    id: "A2", selftest: "open-settings:updates", sigterm: true,
    title: "open-settings:updates：设置模态 IPC 落到 updates 分段",
    expect: ['打开设置面板：section=Some("updates")'],
  },
  {
    id: "A3", selftest: "quit", sigterm: false,
    title: "quit：正常退出路径（等价托盘「退出」）",
    expect: ["[selftest] 网关就绪，触发场景", "退出应用（closeAction=quit"],
  },
  {
    id: "A4", selftest: null, sigterm: true,
    title: "signal-only：不发接缝，SIGTERM 回收（基线）",
    expect: [],
  },
  {
    id: "A5", selftest: "tray-click", sigterm: true,
    title: "tray-click：单击即时切换浮窗、双击打开主窗口、快速连击与菜单重建后的实际可见结果",
    expect: [
      "[selftest][tray] PASS single-click-shows-panel-fast",
      "[selftest][tray] PASS single-click-toggles-panel-closed",
      "[selftest][tray] PASS double-click-opens-main-without-panel",
      "[selftest][tray] PASS rapid-clicks-open-main-once",
      "[selftest][tray] PASS menu-rebuild-keeps-click",
      "[selftest][tray] DONE passed=5 failed=0",
    ],
  },
  {
    id: "A6", selftest: "quick-panel", sigterm: true,
    title: "quick-panel: restricted window lifecycle, main hand-off, login expiry, offline and navigation guards",
    expect: [
      "[selftest][quick-panel] PASS cold-window-created-on-demand",
      "[selftest][quick-panel] PASS hidden-window-is-reused",
      "[selftest][quick-panel] PASS focus-loss-collapses-panel",
      "[selftest][quick-panel] PASS main-hidden-panel-still-opens",
      "[selftest][quick-panel] PASS escape-collapses-panel",
      "[selftest][quick-panel] PASS signed-out-panel-reports-locked",
      "[selftest][quick-panel] PASS login-turns-panel-ready",
      "[selftest][quick-panel] PASS logout-turns-panel-locked",
      "[selftest][quick-panel] PASS main-entry-command-opens-main",
      "[selftest][quick-panel] PASS external-navigation-rejected",
      "[selftest][quick-panel] PASS minimal-acl-blocks-main-commands",
      "[selftest][quick-panel] PASS offline-panel-falls-back",
      "[selftest][quick-panel] DONE passed=12 failed=0",
    ],
  },
  {
    id: "A7", selftest: "quick-panel-pin", sigterm: true,
    title: "quick-panel-pin: work-area placement, content height, pin, drag, escape/tray collapse, redock and offscreen recovery",
    expect: [
      "[selftest][quick-panel-pin] PASS pin-control-renders-in-real-panel",
      "[selftest][quick-panel-pin] PASS geometry-matches-work-area",
      "[selftest][quick-panel-pin] PASS content-height-adapts-and-caps",
      "[selftest][quick-panel-pin] PASS pin-button-pins-panel-above-others",
      "[selftest][quick-panel-pin] PASS pinned-focus-loss-keeps-panel-visible",
      "[selftest][quick-panel-pin] PASS pinned-drag-position-survives-hide-show",
      "[selftest][quick-panel-pin] PASS escape-still-collapses-pinned",
      "[selftest][quick-panel-pin] PASS tray-toggle-still-collapses-pinned",
      "[selftest][quick-panel-pin] PASS unpin-redocks-and-drops-topmost",
      "[selftest][quick-panel-pin] PASS unpinned-focus-loss-hides-panel",
      "[selftest][quick-panel-pin] PASS offscreen-window-restored-to-a-work-area",
      "[selftest][quick-panel-pin] PASS real-monitor-work-area-placement-fits",
      "[selftest][quick-panel-pin] DONE passed=12 failed=0",
    ],
  },
  {
    id: "A8", selftest: "quick-panel-settings", sigterm: true,
    title: "quick-panel-settings: the panel settings entry collapses an unpinned panel, keeps a pinned one and lands the main window on section=tray",
    expect: [
      "[selftest][quick-panel-settings] PASS settings-entry-is-reachable",
      "[selftest][quick-panel-settings] PASS unpinned-settings-entry-collapses-panel",
      "[selftest][quick-panel-settings] PASS pinned-settings-entry-keeps-panel",
      "[selftest][quick-panel-settings] PASS hidden-main-window-lands-on-the-tray-section",
      "[selftest][quick-panel-settings] DONE passed=4 failed=0",
    ],
  },
  {
    id: "A9", selftest: "tray-metric", sigterm: true,
    title: "tray-metric: the macOS menu bar title follows the selected metric and clears instead of showing an unavailable zero",
    expect: [
      "[selftest][tray-metric] PASS icon-clears-the-title",
      "[selftest][tray-metric] PASS tokens-renders-its-own-shape",
      "[selftest][tray-metric] PASS cost-renders-its-own-shape",
      "[selftest][tray-metric] PASS requests-renders-its-own-shape",
      "[selftest][tray-metric] PASS lowestQuota-renders-its-own-shape",
      "[selftest][tray-metric] PASS restored-icon-only",
      "[selftest][tray-metric] DONE passed=6 failed=0",
    ],
  },
  {
    id: "A10", selftest: "quick-panel-shortcut", sigterm: true,
    title: "quick-panel-shortcut: the OS accepts the binding, the trigger runs the shared toggle, rebinding moves it, unbinding stops it and a refused rebinding rolls back",
    expect: [
      "[selftest][shortcut] PASS registration-reaches-the-os",
      "[selftest][shortcut] PASS trigger-toggles-the-panel",
      "[selftest][shortcut] PASS works-with-main-window-hidden",
      "[selftest][shortcut] PASS rebind-releases-the-old-combination",
      "[selftest][shortcut] PASS rebound-shortcut-still-toggles",
      "[selftest][shortcut] PASS unbind-releases-and-stops-triggering",
      "[selftest][shortcut] PASS conflict-keeps-the-old-binding",
      "[selftest][shortcut] PASS settings-save-registers-and-persists",
      "[selftest][shortcut] DONE passed=8 failed=0",
    ],
  },
  {
    id: "A11", selftest: "quick-panel-notify", sigterm: true,
    title: "quick-panel-notify: the notification switch defaults off, a denied permission is reported, a same-level repeat stays silent, a further rise notifies and a recovery re-arms the kind",
    expect: [
      "[selftest][notify] PASS notifications-default-off",
      "[selftest][notify] PASS disabled-preference-suppresses-delivery",
      "[selftest][notify] PASS denied-permission-is-reported",
      "[selftest][notify] PASS same-level-repeat-is-suppressed",
      "[selftest][notify] PASS routing-failure-escalates",
      "[selftest][notify] PASS quota-escalation-is-sanitized",
      "[selftest][notify] PASS recovery-rearms-without-notifying",
      "[selftest][notify] PASS copy-is-localized",
      "[selftest][notify] DONE passed=8 failed=0",
    ],
  },
];

async function runScenario(sc) {
  console.log(`\n[shell] ── ${sc.id} ${sc.title}`);
  const root = mkdtempSync(join(tmpdir(), `orlaya-shell-${sc.id.toLowerCase()}-`));
  const dataDir = join(root, "data");
  const homeDir = join(root, "home");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });

  const logs = [];
  const env = { ...process.env, DATA_DIR: dataDir, HOME: homeDir };
  if (sc.selftest) env.ORLAYA_SHELL_SELFTEST = sc.selftest; else delete env.ORLAYA_SHELL_SELFTEST;

  const child = spawn(BIN, [], { env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => logs.push(String(d)));
  child.stderr.on("data", (d) => logs.push(String(d)));
  let exited = null;
  child.on("exit", (c) => { exited = c; });
  // A target that passes the stat preflight can still fail to exec (EACCES,
  // wrong arch, corrupt binary); without an "error" handler that event becomes
  // an uncaught exception and bypasses the record/finally contract below
  child.on("error", (err) => {
    logs.push(`[shell] spawn 失败：${err && err.message ? err.message : err}\n`);
  });
  const shellPid = child.pid;
  if (shellPid) ours.push(shellPid);
  const text = () => logs.join("");

  const dumpTail = (n = 15) => text().split("\n").filter(Boolean).slice(-n).map((l) => `      ${l}`).join("\n");

  // 前置：网关被拉起（日志里有 pid/port）
  const started = await waitFor(() => text().match(/网关已拉起：pid=(\d+) port=(\d+)/), TIMEOUT_MS, `${sc.id} 网关拉起`);
  try {
    if (!started) {
      record(`${sc.id}.0`, "网关已拉起", false, `日志尾：\n${dumpTail()}`);
      return;
    }
    const gwPid = Number(started[1]);
    const port = Number(started[2]);
    ours.push(gwPid);
    record(`${sc.id}.0`, `网关已拉起（pid=${gwPid} port=${port}）`, true);

    // 场景断言：等每条期望日志出现
    for (let i = 0; i < sc.expect.length; i += 1) {
      const needle = sc.expect[i];
      const hit = await waitFor(() => text().includes(needle), TIMEOUT_MS, `${sc.id} 日志「${needle}」`);
      record(`${sc.id}.${i + 1}`, `日志出现「${needle}」`, Boolean(hit), hit ? "" : `未出现。日志尾：\n${dumpTail()}`);
    }

    // 收尾：要么自己退出（quit 场景），要么我们发 SIGTERM
    if (sc.sigterm && processAlive(shellPid)) {
      child.kill("SIGTERM");
      const acked = await waitFor(() => text().includes("收到 SIGTERM"), 5000, `${sc.id} SIGTERM 被处理`);
      record(`${sc.id}.t0`, "SIGTERM 被信号钩子接住（日志可见）", Boolean(acked), acked ? "" : `日志尾：\n${dumpTail()}`);
    } else if (sc.sigterm) {
      // 壳在收尾前就自己退出了：只可能是外部原因（跑测试时有人从 Dock / Cmd+Q 退出了它——
      // 那次退出本身也走回收路径）。**不判红，但必须留痕**，否则会被误读成"信号路径已验证"。
      console.log(`  ! ${sc.id}.t0 壳已自行退出，未发送 SIGTERM（外部交互？下面的回收断言仍然有效）`);
    }

    const shellGone = await waitFor(() => !processAlive(shellPid), 20000, `${sc.id} 壳退出`);
    record(`${sc.id}.t1`, "壳进程已退出", Boolean(shellGone), shellGone ? "" : `pid=${shellPid} 仍在`);

    const gwGone = await waitFor(() => !processAlive(gwPid), 10000, `${sc.id} 网关消失`);
    record(`${sc.id}.t2`, "orlaya-node 已消失（无孤儿）", Boolean(gwGone), gwGone ? `pid=${gwPid}` : `pid=${gwPid} 仍在`);

    const portFree = await waitFor(async () => !(await portListening(port)), 10000, `${sc.id} 端口释放`);
    record(`${sc.id}.t3`, `端口 ${port} 已释放`, Boolean(portFree), portFree ? "" : `仍在监听`);

    const pidFile = join(dataDir, ".gateway.pid");
    const pidGone = !existsSync(pidFile);
    record(`${sc.id}.t4`, ".gateway.pid 已清", pidGone, pidGone ? "" : `${pidFile} 仍在：${readFileSync(pidFile, "utf8").trim()}`);
  } finally {
    // **无论断言成败都要收干净**：早退（例如网关没起来）时若直接 return，被测进程会被留下，
    // 而它的单实例锁会让后续场景全部静默失败（2026-10-08 实测踩过这个连环坑）。
    if (processAlive(shellPid)) {
      child.kill("SIGTERM");
      await waitFor(() => !processAlive(shellPid), 5000, `${sc.id} 兜底 SIGTERM`);
    }
    if (processAlive(shellPid)) child.kill("SIGKILL");
  }

  if (!KEEP) rmSync(root, { recursive: true, force: true });
  else console.log(`[shell] 保留临时目录：${root}`);
}

const selected = ONLY ? SCENARIOS.filter((s) => s.id === ONLY) : SCENARIOS;
if (ONLY && selected.length === 0) {
  console.error(`[shell] 未知场景 ${ONLY}（可用：${SCENARIOS.map((s) => s.id).join(", ")}）`);
  process.exit(2);
}
for (const sc of selected) await runScenario(sc);

// ---------------------------------------------------------------- 全局收尾断言
console.log("\n[shell] 全局断言：");
for (const d of realDirs) record(`F:${d.path}`, "真实数据指纹未变", d.before === fp(d.file), `${d.before} → ${fp(d.file)}`);

const leftovers = ours.filter((pid) => processAlive(pid));
record("Z1", "本脚本起的壳/网关进程均已退出（不误判机器上其他 Orlaya 实例）",
  leftovers.length === 0, leftovers.length ? `仍在：${leftovers.join(", ")}` : `跟踪 ${ours.length} 个 pid`);

// ---------------------------------------------------------------- 汇总
const failed = results.filter((r) => !r.ok);
console.log(`\n================ 壳层链路验收 ================\n${results.length - failed.length}/${results.length} 通过`);
for (const r of results) console.log(`${r.ok ? "✓" : "✗"} ${r.id.padEnd(8)} ${r.title}`);
console.log(`\n总体：${failed.length === 0 ? "PASS ✅" : `FAIL ❌ —— ${failed.length} 项`}`);
if (failed.length) for (const f of failed) console.log(`  ${f.id} ${f.title}\n    ${f.ev}`);
process.exit(failed.length === 0 ? 0 : 1);
