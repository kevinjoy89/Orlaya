// Process-entry bootstrap for the gateway runtime.
//
// Ports the server-side initialization that used to be spread across
// src/instrumentation.ts, an app initializer, and the root layout. The shell and the
// gateway must share auth material BEFORE the first request is accepted, so
// everything runs at process start here — no build-phase branches (the gateway
// never runs as a build step).
let started = false;

export async function bootstrapGatewayProcess(): Promise<void> {
  if (started) return;
  started = true;

  // src/instrumentation.ts nodejs branch, in the same order:
  const { initLiveLogCapture } = await import("@/lib/liveLogBuffer");
  initLiveLogCapture();

  // Server-only: lets capabilities.js read the synced catalog without pulling
  // node:fs into the dashboard's browser bundle.
  const { installCatalogSource } = await import("@/lib/modelCatalog/catalogOverride.js");
  await installCatalogSource();

  const { startModelCatalogSync } = await import("@/lib/modelCatalog/sync.js");
  startModelCatalogSync();

  // Request-detail retention: local DBs grew unbounded without it, so the
  // periodic pruner is armed before the listener opens.
  const { startRequestDetailsRetention } = await import("@/lib/db/repos/requestDetailsRepo.js");
  startRequestDetailsRetention();

  const { installThoughtSignatureStorage } = await import("./inference/services/thoughtSignaturePersistence.js");
  installThoughtSignatureStorage();

  // Provision machine-id + auth/cli-secret BEFORE the shell's first collector
  // cycle — otherwise a fresh data dir never bootstraps the shell<->gateway
  // CLI token (local-session ingest stays empty).
  const { ensureCliAuthMaterial } = await import("@/shared/utils/machineId");
  ensureCliAuthMaterial();

  // Keep app initialization scoped to one run per process
  const globalAny = globalThis;
  if (!globalAny.__appBootstrapped) {
    globalAny.__appBootstrapped = true;
    const { default: initializeApp } = await import("./initializeApp.js");
    await initializeApp().catch((e) => console.error("[Bootstrap] init failed:", e?.message || e));
  }
}
