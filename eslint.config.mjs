import { defineConfig, globalIgnores } from "eslint/config";
import js from "@eslint/js";
import globals from "globals";

const eslintConfig = defineConfig([
  js.configs.recommended,
  globalIgnores([
    "build/**",
    // Desktop-shell build tree: generated Rust build output and staged binaries.
    "desktop-tauri/src-tauri/target/**",
    "desktop-tauri/src-tauri/binaries/**",
    "desktop-tauri/dist/**",
    "candidates/**",
    // BugX tool state (git-ignored): local audit runs leave generated
    // verification bundles here, and they are not project source.
    ".bugx/**",
  ]),
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    languageOptions: { globals: globals.node },
    rules: {
      // Surface unused names without making legacy maintenance scripts block routine lint.
      "no-unused-vars": "warn",
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    files: ["public/sw.js"],
    languageOptions: { globals: { ...globals.node, ...globals.serviceworker } },
  },
  {
    files: [
      "desktop-tauri/src-tauri/src/shell/shim.js",
      "desktop-tauri/src-tauri/src/shell/quick_panel_shim.js",
      "desktop-tauri/src-tauri/src/updater/shim.js",
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
]);

export default eslintConfig;
