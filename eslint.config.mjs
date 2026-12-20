import { defineConfig, globalIgnores } from "eslint/config";
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

const eslintConfig = defineConfig([
  globalIgnores([
    "build/**",
    // Desktop-shell build tree: generated Rust build output and staged binaries.
    "desktop-tauri/src-tauri/target/**",
    "desktop-tauri/src-tauri/binaries/**",
    "desktop-tauri/dist/**",
    "candidates/**",
    ".agents/**",
    ".worktrees/**",
    ".cargo-target/**",
    // BugX tool state (git-ignored): local audit runs leave generated
    // verification bundles here, and they are not project source.
    ".bugx/**",
  ]),
  {
    linterOptions: {
      // Existing file-local disables are allowed to remain quiet when their
      // corresponding rule is not enabled in this flat configuration.
      reportUnusedDisableDirectives: "off",
    },
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [...tseslint.configs.recommended],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      // Existing provider payloads and compatibility boundaries intentionally
      // use dynamic values. Keep the recommended preset while handling those
      // legacy patterns separately from the rollout.
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    ...js.configs.recommended,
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
