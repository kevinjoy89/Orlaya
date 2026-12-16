import { defineConfig, loadEnv } from "vite";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/postcss";

// Panel build for the gateway console. Dashboard components import React
// Router and plain DOM elements directly; resolve.alias only keeps the repo
// path aliases and the Node builtin used by shared engine modules.
const REPO_ROOT = dirname(fileURLToPath(import.meta.url));

function orlayaPanelAliases() {
  return [
    { find: /^@\/$/, replacement: resolve(REPO_ROOT, "src") + "/" },
    { find: /^@\//, replacement: resolve(REPO_ROOT, "src") + "/" },
    { find: /^engine\//, replacement: resolve(REPO_ROOT, "engine") + "/" },
    { find: "engine", replacement: resolve(REPO_ROOT, "engine") },
    // Node builtins that leak into the client graph through shared modules
    // (engine/providers/shared.ts header spoofing). The previous webpack
    // client build stubbed them the same way.
    { find: /^(node:)?os$/, replacement: resolve(REPO_ROOT, "src/panel/compat/nodeOs.ts") },
  ];
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, REPO_ROOT, "");
  const appVersion = process.env.ORLAYA_APP_VERSION || env.ORLAYA_APP_VERSION || "0.1.0";
  const cloudUrl = process.env.ORLAYA_PUBLIC_CLOUD_URL || env.ORLAYA_PUBLIC_CLOUD_URL || "";

  return {
    // Root is the panel dir so index.html emits at dist/index.html.
    root: resolve(REPO_ROOT, "src/panel"),
    plugins: [react()],
    // Inline only the product version and public cloud endpoint into browser code.
    define: {
      "process.env.ORLAYA_APP_VERSION": JSON.stringify(appVersion),
      "process.env.ORLAYA_PUBLIC_CLOUD_URL": JSON.stringify(cloudUrl),
    },
    resolve: {
      alias: orlayaPanelAliases(),
      // Historical .js specifiers resolve to TS sources, same as the legacy build.
      extensions: [".tsx", ".ts", ".jsx", ".js", ".json"],
    },
    css: {
      // Tailwind inline instead of a postcss.config file: this panel is the
      // only consumer, and the plugin needs the repo root as its base for
      // source scanning.
      postcss: {
        plugins: [tailwindcss({ base: REPO_ROOT })],
      },
    },
    build: {
      outDir: resolve(REPO_ROOT, "build/panel/dist"),
      emptyOutDir: true,
      // WebView baselines (WKWebView / WebView2 / WebKitGTK) are evergreen; the
      // previous build targeted a similar modern baseline.
      target: "es2020",
      sourcemap: false,
      rollupOptions: {
        // Two HTML entries: the dashboard shell and the small restricted quick
        // panel shell served at /quick-panel.
        input: {
          index: resolve(REPO_ROOT, "src/panel/index.html"),
          "quick-panel": resolve(REPO_ROOT, "src/panel/quick-panel.html"),
        },
      },
      // The gateway serves public/ itself; no vite public dir.
      publicDir: false,
    },
    server: {
      // Dev-time proxy keeps same-origin API semantics during panel development.
      proxy: {
        "/api": "http://127.0.0.1:20128",
        "/v1": "http://127.0.0.1:20128",
        "/callback": "http://127.0.0.1:20128",
      },
    },
  };
});
