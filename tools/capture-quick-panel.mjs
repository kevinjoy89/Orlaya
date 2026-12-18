#!/usr/bin/env node
// Capture the quick panel acceptance screenshots at the real window geometry.
//
// The quick panel window is 468 logical pixels wide and its height follows the
// card content, capped at 728: a 420-wide card plus 24 pixels of transparent
// shadow room on every side. The screenshots use a 468-wide viewport with a
// device scale factor of 2, and each page gets a viewport height of
// min(728, measured card height + 48), so the card is exactly 420 wide and the
// image is 936 wide with a content-driven height.
//
// Prerequisites: a gateway payload running on the target port with a throwaway
// DATA_DIR (seeded usage data), and a Chromium DevTools Protocol endpoint. The
// gateway serves the panel, so this script only drives the page.
//
//   "$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell" \
//     --headless --no-sandbox --disable-gpu --remote-debugging-port=9229 \
//     --user-data-dir=/tmp/orlaya-capture-profile about:blank
//
//   ORLAYA_CAPTURE_PASSWORD=<gateway password> \
//     node tools/capture-quick-panel.mjs --base http://127.0.0.1:31889 \
//     --out docs/plans/quick-panel-acceptance
//
// The output files are:
//   panel-overview-{light,dark}.png  panel-usage-{light,dark}.png
//   panel-routing-{light,dark}.png   panel-quota-light.png
//
// The quota page has no provider or local-agent source in a browser-form
// library, so it is captured in its empty state only. Passing
// --quota-fixture <json> answers the quota endpoints with a synthetic fixture
// instead (connections plus per-connection quota rows), and opens the quota tab
// first so its watch snapshot feeds the overview reminder block. The fixture
// shape is { connections: [...], quotaData: { [id]: { quotas: [...], noteType,
// cachedAt, isCachedSnapshot } } }.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const BASE = option("base", "http://127.0.0.1:31889");
const CDP = option("cdp", "http://127.0.0.1:9229");
const OUT = option("out", "docs/plans/quick-panel-acceptance");
const PASSWORD = option("password", process.env.ORLAYA_CAPTURE_PASSWORD);
const LOCALE = option("locale", "zh-CN");
const QUOTA_FIXTURE = option("quota-fixture", "");
const WINDOW_WIDTH = 468;
// The shell sizes the native window from the page's own content measurement:
// window height = card content height + 2 * shadow inset, capped at 728.
const MAX_WINDOW_HEIGHT = 728;
const SHADOW_INSET = 24;
// Prototype desktop colours. The panel window is transparent, so the page must
// paint a background to show the card shadow the way the desktop would.
const BACKGROUNDS = {
  light: { r: 232, g: 241, b: 240, a: 1 },
  dark: { r: 16, g: 25, b: 24, a: 1 },
};
const TABS = ["overview", "usage", "routing", "quota"];
const quotaFixture = QUOTA_FIXTURE ? JSON.parse(await readFile(QUOTA_FIXTURE, "utf8")) : null;
const TAB_ORDER = quotaFixture
  ? ["quota", ...TABS.filter((tab) => tab !== "quota")]
  : TABS;

if (!PASSWORD) {
  console.error("Missing --password (or ORLAYA_CAPTURE_PASSWORD)");
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let eventHandler = null;

async function openTarget() {
  const targets = await (await fetch(`${CDP}/json/list`)).json();
  const page = targets.find((target) => target.type === "page");
  if (!page) throw new Error("No page target at the CDP endpoint");
  const socket = new globalThis.WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const waiting = message.id && pending.get(message.id);
    if (!waiting) {
      if (message.method && eventHandler) eventHandler(message);
      return;
    }
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(`${message.error.message} (${message.error.code})`));
    else waiting.resolve(message.result);
  });
  const send = (method, params = {}) => {
    const id = ++nextId;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  return { socket, send };
}

const { socket, send } = await openTarget();

async function evaluate(expression, awaitPromise = false) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "Evaluation failed");
  return result.result?.value;
}

async function waitFor(expression, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await evaluate(expression).catch(() => false);
    if (value) return true;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${expression}`);
}

async function navigate(url, waitMs) {
  await send("Page.navigate", { url });
  await sleep(waitMs);
}

// The device metrics override is the browser stand-in for the native window
// size, so the viewport height becomes the measured window height per page.
async function applyViewport(height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width: WINDOW_WIDTH,
    height,
    deviceScaleFactor: 2,
    mobile: false,
  });
}

async function shot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  await writeFile(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`wrote ${name}.png`);
}

async function fulfillJson(requestId, body) {
  await send("Fetch.fulfillRequest", {
    requestId,
    responseCode: 200,
    responseHeaders: [{ name: "Content-Type", value: "application/json; charset=utf-8" }],
    body: Buffer.from(JSON.stringify(body)).toString("base64"),
  });
}

async function handleQuotaRequest(requestId, request) {
  if (request.method !== "GET") {
    await send("Fetch.continueRequest", { requestId });
    return;
  }
  const url = new URL(request.url);
  if (url.searchParams.has("preferences")) {
    await send("Fetch.continueRequest", { requestId });
    return;
  }
  const connectionId = url.searchParams.get("connectionId");
  if (connectionId) {
    const data = quotaFixture.quotaData?.[connectionId];
    if (!data) {
      await send("Fetch.continueRequest", { requestId });
      return;
    }
    await fulfillJson(requestId, data);
    return;
  }
  await fulfillJson(requestId, { connections: quotaFixture.connections ?? [] });
}

if (quotaFixture) {
  await send("Fetch.enable", {
    patterns: [{ urlPattern: "*api/quick-panel/quota*", requestStage: "Request" }],
  });
  eventHandler = (message) => {
    if (message.method !== "Fetch.requestPaused") return;
    const { requestId, request } = message.params;
    handleQuotaRequest(requestId, request).catch((error) => {
      console.error("quota fixture intercept failed:", error);
      void send("Fetch.continueRequest", { requestId }).catch(() => {});
    });
  };
}

await send("Page.enable");
await send("Network.enable");
// The desktop shell stamps this header on its requests; the connection gate
// rejects plain browser page requests without it.
await send("Network.setExtraHTTPHeaders", { headers: { "x-orlaya-client": "orlaya-app" } });
await send("Network.setCookie", { name: "locale", value: LOCALE, domain: "127.0.0.1", path: "/" });
await applyViewport(MAX_WINDOW_HEIGHT);

await navigate(`${BASE}/login`, 1500);
const loginBody = JSON.stringify({ password: PASSWORD });
const loginStatus = await evaluate(
  `fetch('/api/auth/login', {method:'POST', headers:{'content-type':'application/json'}, body: ${JSON.stringify(loginBody)}}).then(r => r.status)`,
  true,
);
if (loginStatus !== 200) throw new Error(`Login failed with HTTP ${loginStatus}`);
console.log("logged in");

// The macOS WKWebView paints overlay scrollbars that stay hidden until the user
// scrolls. The headless shell draws a classic gutter and thumb instead, so hide
// the scrollbar to keep the card width and the dark theme faithful.
async function prepare(theme) {
  await send("Emulation.setDefaultBackgroundColorOverride", { color: BACKGROUNDS[theme] });
  await applyViewport(MAX_WINDOW_HEIGHT);
  await evaluate(
    `localStorage.setItem('theme', JSON.stringify({state:{theme:${JSON.stringify(theme)}},version:0})); true`,
  );
  await navigate(`${BASE}/quick-panel`, 2600);
  await waitFor(`!!document.querySelector('.quick-panel[data-status="ready"]')`);
  await evaluate(`(() => {
    const style = document.createElement('style');
    style.textContent = '.qp-main{scrollbar-width:none!important}';
    document.head.appendChild(style);
    return true;
  })()`);
  await sleep(400);
}

async function captureTheme(theme) {
  for (const tab of TAB_ORDER) {
    await applyViewport(MAX_WINDOW_HEIGHT);
    const clicked = await evaluate(
      `(() => { const el = document.querySelector('#qp-tab-${tab}'); if (!el) return false; el.click(); return true; })()`,
    );
    if (!clicked) throw new Error(`Missing tab #qp-tab-${tab}`);
    await sleep(1500);
    if (tab === "quota") {
      // Wait out the transient loading notice of the empty quota source
      await waitFor(`!document.querySelector('.qp-quota-loading')`, 10000).catch(() => {});
      await sleep(500);
      if (quotaFixture) {
        await waitFor(`!!document.querySelector('[data-testid="qp-quota-watchlist"]')`, 10000);
      }
    }
    const state = await evaluate(
      `(() => { const el = document.querySelector('.quick-panel'); return el ? el.getAttribute('data-active-tab') : ''; })()`,
    );
    if (state !== tab) throw new Error(`Tab ${tab} did not become active`);
    if (tab === "quota" && theme === "dark") continue;
    // The visible window fills the viewport, so let the root grid size to its
    // content for one synchronous layout pass, exactly like the page's own
    // measurePanelHeight helper, and use that natural card height here.
    const cardHeight = await evaluate(`(() => {
      const panel = document.querySelector('.quick-panel');
      if (!panel) return 0;
      panel.classList.add('qp-measuring');
      const height = panel.getBoundingClientRect().height;
      panel.classList.remove('qp-measuring');
      return Math.ceil(height);
    })()`);
    const windowHeight = Math.min(MAX_WINDOW_HEIGHT, cardHeight + SHADOW_INSET * 2);
    await applyViewport(windowHeight);
    await sleep(500);
    console.log(`${theme} ${tab} card=${cardHeight} window=${windowHeight}`);
    await shot(`panel-${tab}-${theme}`);
  }
}

await prepare("light");
await captureTheme("light");
await prepare("dark");
await captureTheme("dark");
socket.close();
