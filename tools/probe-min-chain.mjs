#!/usr/bin/env node
/**
 * Minimal transport probe for the runtime migration (plan phase 1, item 3).
 *
 * Boots the assembled payload under Node.js and verifies the transport
 * chain end to end with a local stub upstream:
 *   T1  desktop-UA HTML request passes the panel guard (200)
 *   T2  browser-UA HTML request is cut at the connection level (no response)
 *   T3  GET /v1/models returns JSON
 *   T4  POST /v1/chat/completions streams SSE from the local upstream
 *   T5  client disconnect cancels the upstream stream (stub sees the socket
 *       close before the stream finished)
 *   T6  h2c upgrade replay answers with HTTP/1.1
 *   T7  SIGTERM drains the gateway and exits with code 0
 *
 * Usage:
 *   node tools/probe-min-chain.mjs [--runtime <path>] [--standalone <dir>] [--port <p>]
 *
 * Isolation: temporary DATA_DIR + HOME + port; nothing outside is touched.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import net from "node:net";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
function argOf(name, fallback) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
}
const RUNTIME = argOf("--runtime", process.execPath);
const RUNTIME_BIN = isAbsolute(RUNTIME) || RUNTIME.includes("/") || RUNTIME.includes("\\")
  ? resolve(RUNTIME)
  : RUNTIME;
const STANDALONE = resolve(argOf("--standalone", join(REPO_ROOT, "build", "gateway", "server")));
const PORT = Number(argOf("--port", "31910"));
const BASE = `http://127.0.0.1:${PORT}`;
const GUARD_TOKEN = "min-chain-guard-token";
const PANEL_HEADERS = { "x-orlaya-client": "orlaya-app" };

const results = [];
function record(id, title, ok, evidence = "") {
  results.push({ id, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${id} ${title}${evidence ? `\n      ${evidence}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- stub upstream

const stub = http.createServer((req, res) => {
  const url = new URL(req.url, "http://stub");
  // The gateway requests `${baseUrl}/models` and `${baseUrl}/chat/completions`
  // (no /v1 prefix); accept both shapes.
  const path = url.pathname.replace(/^\/v1/, "");
  if (req.method === "GET" && path === "/models") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "probe-model", object: "model" }] }));
    return;
  }
  if (req.method === "POST" && path === "/chat/completions") {
    // Stream five SSE events slowly; watch for the gateway-side disconnect.
    stub.state.chatRequests += 1;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    let finished = false;
    let closed = false;
    res.on("close", () => {
      closed = true;
      if (!finished) stub.state.upstreamCancellations += 1;
    });
    let i = 0;
    const timer = setInterval(() => {
      if (closed || finished) {
        clearInterval(timer);
        return;
      }
      i += 1;
      if (i > 5) {
        finished = true;
        clearInterval(timer);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ id: "stub", choices: [{ delta: { content: `t${i}` } }] })}\n\n`);
    }, 250);
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
stub.state = { chatRequests: 0, upstreamCancellations: 0 };
await new Promise((r) => stub.listen(0, "127.0.0.1", r));
const STUB_BASE = `http://127.0.0.1:${stub.address().port}`;
console.log(`[probe] stub upstream ${STUB_BASE}`);
console.log(`[probe] runtime ${RUNTIME} (${RUNTIME_BIN}) ｜ payload ${STANDALONE} ｜ port ${PORT}`);

// ---------------------------------------------------------------- gateway boot

const root = mkdtempSync(join(tmpdir(), "orlaya-min-chain-"));
const dataDir = join(root, "data");
const homeDir = join(root, "home");
mkdirSync(dataDir, { recursive: true });
mkdirSync(homeDir, { recursive: true });

const logs = [];
const child = spawn(RUNTIME_BIN, [join(STANDALONE, "custom-server.js"), "--port", String(PORT)], {
  cwd: STANDALONE,
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    HOME: homeDir,
    PORT: String(PORT),
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
    ORLAYA_PANEL_GUARD: "1",
    ORLAYA_PANEL_GUARD_TOKEN: GUARD_TOKEN,
    JWT_SECRET: "min-chain-jwt",
    INITIAL_PASSWORD: "min-chain-password",
    API_KEY_SECRET: "min-chain-api-key",
    MACHINE_ID_SALT: "min-chain-salt",
    HTTP_PROXY: "",
    HTTPS_PROXY: "",
    ALL_PROXY: "",
    NO_PROXY: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (d) => logs.push(String(d)));
child.stderr.on("data", (d) => logs.push(String(d)));
let exited = null;
child.on("exit", (code, signal) => { exited = { code, signal }; });

let cookie = "";
async function req(path, { method = "GET", headers = {}, body, timeoutMs = 15000, capture = false } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...PANEL_HEADERS, ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
      redirect: "manual",
    });
    if (capture) {
      const pairs = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).filter(Boolean);
      if (pairs.length) cookie = pairs.join("; ");
    }
    return { status: res.status, headers: res.headers, text: await res.text() };
  } catch (e) {
    return { status: 0, headers: new Headers(), text: "", error: String(e?.message || e) };
  } finally { clearTimeout(t); }
}

let ready = false;
const t0 = Date.now();
while (Date.now() - t0 < 60000 && !exited) {
  if ((await req("/login", { timeoutMs: 4000 })).status === 200) { ready = true; break; }
  await sleep(1200);
}
if (!ready) {
  console.error("[probe] gateway not ready. log tail:\n" + logs.join("").split("\n").slice(-25).join("\n"));
  child.kill("SIGKILL"); stub.close(); rmSync(root, { recursive: true, force: true });
  process.exit(1);
}
console.log(`[probe] ready in ${Date.now() - t0} ms\n`);

// ---------------------------------------------------------------- assertions

// T1 desktop UA passes the guard
{
  let ok = false; let detail = "";
  await new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: PORT }, () => {
      socket.write(`GET /login HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUser-Agent: Orlaya/0.1.0 OrlayaGuard/${GUARD_TOKEN}\r\nAccept: text/html\r\nConnection: close\r\n\r\n`);
    });
    const chunks = [];
    socket.on("data", (c) => chunks.push(c));
    socket.on("close", () => { detail = Buffer.concat(chunks).toString("utf8").slice(0, 40); ok = /^HTTP\/1\.[01] 200/.test(detail); resolve(undefined); });
    socket.on("error", (e) => { detail = String(e); resolve(undefined); });
    setTimeout(() => { socket.destroy(); resolve(undefined); }, 5000);
  });
  record("T1", "desktop-UA HTML request passes the guard (200)", ok, `first bytes: ${detail}`);
}

// T2 browser UA is cut
{
  let cut = false;
  await new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: PORT }, () => {
      socket.write(`GET /login HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUser-Agent: Mozilla/5.0 (probe)\r\nAccept: text/html\r\nConnection: close\r\n\r\n`);
    });
    const chunks = [];
    socket.on("data", (c) => chunks.push(c));
    socket.on("close", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      // Cut = either no HTTP response at all or the guard's junk status line.
      cut = chunks.length === 0 || text.startsWith("IRTR/1.1");
      resolve(undefined);
    });
    socket.on("error", () => { cut = true; resolve(undefined); });
    setTimeout(() => { socket.destroy(); resolve(undefined); }, 5000);
  });
  record("T2", "browser-UA HTML request is cut at connection level", cut);
}

// T3 models JSON
{
  await req("/api/auth/login", { method: "POST", body: { password: "min-chain-password" }, capture: true });
  // The gateway requires its own API key for chat when requireLogin is on.
  const keyRes = await req("/api/keys", { method: "POST", body: { name: "probe-key" } });
  let apiKey = "";
  try { apiKey = JSON.parse(keyRes.text)?.key?.key || JSON.parse(keyRes.text)?.key || ""; } catch { /* below */ }
  globalThis.__probeApiKey = apiKey;
  // Custom OpenAI-compatible node + apikey connection pointing at the stub.
  const nodeRes = await req("/api/provider-nodes", {
    method: "POST",
    body: { name: "probe-node", prefix: "probe", apiType: "chat", baseUrl: STUB_BASE, type: "openai-compatible" },
  });
  let node = null;
  try { node = JSON.parse(nodeRes.text)?.node; } catch { /* handled below */ }
  if (!node?.id) {
    record("T3", "GET /v1/models returns JSON", false, `node create failed: ${nodeRes.status} ${nodeRes.text.slice(0, 120)}`);
  } else {
    const connRes = await req("/api/providers", {
      method: "POST",
      body: { provider: node.id, apiKey: "probe-key", name: "probe-conn", allowOverwrite: true },
    });
    const apiKey = globalThis.__probeApiKey || "";
    const models = await req("/v1/models", apiKey ? { headers: { authorization: `Bearer ${apiKey}` } } : {});
    let parsed = null;
    try { parsed = JSON.parse(models.text); } catch { /* below */ }
    const listed = parsed?.data?.length ?? 0;
    // The node's upstream models surface under `${prefix}/${upstreamId}`; use
    // the convention directly instead of relying on model discovery.
    const probeModel = (parsed?.data ?? []).find((m) => String(m.id).includes("probe-model"))?.id
      ?? "probe/probe-model";
    const chatBody = JSON.stringify({ model: probeModel, messages: [{ role: "user", content: "hi" }], stream: true });
    record("T3", "GET /v1/models returns JSON", models.status === 200 && listed > 0,
      `status=${models.status} models=${listed} conn=${connRes.status} (uses stub upstream)`);
    globalThis.__probeChatBody = chatBody;
  }
}

// T4 + T5 SSE streaming and upstream cancellation
{
  const ctrl = new AbortController();
  let sawEvent = false;
  let status = 0;
  const apiKey = globalThis.__probeApiKey || "";
  const fetchPromise = fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      ...PANEL_HEADERS,
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: globalThis.__probeChatBody,
    signal: ctrl.signal,
  }).then(async (res) => {
    status = res.status;
    if (status !== 200) {
      console.log(`      [T4 diag] status=${status} body=${(await res.text()).slice(0, 200)}`);
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (dec.decode(value).includes("data:")) { sawEvent = true; break; }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }).catch(() => {});
  // Give the stream a moment to produce an event, then cut the client.
  await sleep(1400);
  ctrl.abort();
  await fetchPromise;
  await sleep(700);
  const cancelled = stub.state.upstreamCancellations > 0;
  record("T4", "POST /v1/chat/completions streams SSE from the local upstream", status === 200 && sawEvent,
    `status=${status} sawEvent=${sawEvent} stubChatRequests=${stub.state.chatRequests}`);
  record("T5", "client disconnect cancels the upstream stream", cancelled,
    `upstream saw ${stub.state.upstreamCancellations} early close(s)`);
}

// T6 h2c upgrade replay must return an HTTP/1.1 response under Node.js.
{
  let ok = false;
  let sawData = false;
  await new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: PORT }, () => {
      socket.write([
        "GET /api/health HTTP/1.1",
        `Host: 127.0.0.1:${PORT}`,
        "Connection: Upgrade, HTTP2-Settings",
        "Upgrade: h2c",
        "HTTP2-Settings: AAEAAEAAAAIAAAAAAAMAAAAAAAQBAAAAAAUAAEAAAAYABgAA",
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n"));
    });
    const chunks = [];
    socket.on("data", (c) => chunks.push(c));
    socket.on("close", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      sawData = chunks.length > 0;
      ok = /^HTTP\/1\.1 200/.test(text) && text.includes("\"ok\":true");
      resolve(undefined);
    });
    socket.on("error", () => resolve(undefined));
    setTimeout(() => { socket.destroy(); resolve(undefined); }, 5000);
  });
  record("T6", "h2c upgrade replay answers with HTTP/1.1", ok, `receivedData=${sawData}`);
}

// ---------------------------------------------------------------- cleanup

let shutdownExit = exited;
if (!shutdownExit) {
  shutdownExit = await new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ code: null, signal: "SIGKILL" });
    }, 10000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
    child.kill("SIGTERM");
  });
}
const exitedCleanly = shutdownExit?.code === 0;
record("T7", "gateway exits cleanly after SIGTERM", exitedCleanly, JSON.stringify(shutdownExit));
await sleep(200);
stub.close();
rmSync(root, { recursive: true, force: true });

const passed = results.filter((r) => r.ok).length;
console.log(`\n================ min-chain probe (Node ${RUNTIME_BIN}) ================`);
console.log(`${passed}/${results.length} passed — ${results.every((r) => r.ok) ? "PASS ✅" : "FAIL ❌"}`);
if (!results.every((r) => r.ok)) {
  console.log("\ngateway log tail:");
  console.log(logs.join("").split("\n").slice(-20).join("\n"));
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
