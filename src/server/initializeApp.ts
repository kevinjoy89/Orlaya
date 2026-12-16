import { cleanupProviderConnections, getSettings } from "@/lib/localDb";
import { killAllBridges } from "@/lib/mcp/stdioSseBridge";

process.setMaxListeners(20);

// Defer heavy startup work so the first HTTP request (login -> dashboard) isn't
// starved by DB cleanup and OAuth pings.
const STARTUP_DEFER_MS = 3000;

// Keep service state shared across duplicate module imports.
const g = global.__appSingleton ??= {
  exitCleanupRegistered: false,
  cleanupCompleted: false,
  shuttingDown: false,
};

export function cleanupAppServices() {
  if (g.cleanupCompleted) return;
  g.cleanupCompleted = true;
  g.shuttingDown = true;
  try { killAllBridges(); } catch { /* best effort */ }
}

export async function initializeApp() {
  try {
    // Keep a synchronous fallback for ordinary process exits. Signal handling
    // belongs to the gateway so HTTP exchanges can drain before cleanup.
    if (!g.exitCleanupRegistered) {
      process.once("exit", cleanupAppServices);
      g.exitCleanupRegistered = true;
    }

    // Defer the heavy work - nothing here blocks incoming requests
    setTimeout(() => {
      if (g.shuttingDown) return;
      runHeavyStartup().catch((e) => console.error("[InitApp] deferred startup failed:", e.message));
    }, STARTUP_DEFER_MS);
  } catch (error) {
    console.error("[InitApp] Error:", error);
  }
}

async function runHeavyStartup() {
  await cleanupProviderConnections();
  const settings = await getSettings();

  // The trusted reverse proxy switch changes what counts as a local client, so
  // it has to be known before the first request is served.
  try {
    const { applyTrustedProxySetting } = await import("@/lib/auth/localTrust");
    applyTrustedProxySetting(settings);
  } catch (e) {
    console.log("[InitApp] trusted proxy setting failed:", (e as any)?.message || e);
  }

  // Load the operator's capability overrides into the routing engine so the
  // runtime enforces the same limits the model listings advertise.
  try {
    const { syncModelCapsOverrides } = await import("@/lib/localDb");
    await syncModelCapsOverrides();
  } catch (e) {
    console.log("[InitApp] capability override sync failed:", (e as any)?.message || e);
  }

  if (hasQuotaAutoPingEnabled(settings)) {
    import("./quota/quotaAutoPing.js")
      .then(({ startQuotaAutoPing }: any) => startQuotaAutoPing())
      .catch((e) => console.log("[AutoPing] scheduler start failed:", e.message));
  }

  // Daily check-in for gateways that grant credit per day (e.g. 星驰API). The
  // scheduler is a no-op until a connection carries a dashboard token, so it is
  // always started rather than gated on a setting.
  import("./quota/providerCheckin.js")
    .then(({ startProviderCheckin }: any) => startProviderCheckin())
    .catch((e) => console.log("[Checkin] scheduler start failed:", e.message));

  // Proactive OAuth token refresh (e.g. grok-cli ~6h TTL). The module is idempotent
  // and starts during gateway initialization.
  import("@/server/inference/services/backgroundTokenRefresh.js")
    .then(({ startBackgroundTokenRefresh }: any) => startBackgroundTokenRefresh())
    .catch((e) => console.log("[BackgroundTokenRefresh] scheduler start failed:", e.message));
}

// Cheap local check: keeps the scheduler module (and its provider graph) unloaded
// when nothing opted in. An enabled schedule counts on its own.
function hasQuotaAutoPingEnabled(settings) {
  return [settings?.claudeAutoPing, settings?.codexAutoPing].some((config) => (
    Object.values(config?.connections || {}).some(Boolean)
    || Object.values(config?.schedules || {}).some((schedule) => (schedule as any)?.enabled === true)
  ));
}

export default initializeApp;
