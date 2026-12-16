import { defineConfig } from "vitest/config";
import { existsSync } from "fs";
import { resolve } from "path";
import { fileURLToPath } from "url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

// cloud/ worker 目录不随本仓库发布；缺失时该目录下的用例无法加载（不是"坏掉"），
// 直接不收集，避免每个环境都报一条文件级失败
const hasCloudWorker = existsSync(resolve(__dirname, "../cloud/src/handlers/embeddings.js"));

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["**/*.test.ts", "**/*.test.tsx"],
    // Don't scan into git worktrees nested under .claude/ — they carry their
    // own copies of the test files but lack an installed node_modules (engine,
    // etc.), which makes provider imports fail during collection.
    exclude: [
      "**/node_modules/**",
      "**/.claude/**",
      "**/dist/**",
      ...(hasCloudWorker ? [] : ["**/embeddings.cloud.test.ts"]),
    ],
    // Allow many it.concurrent cases (real provider smoke runs ~50 providers in parallel)
    maxConcurrency: 60,
    // Suppress noisy console output from handlers under test
    silent: false,
  },
  resolve: {
    // Use array form so subpath aliases (e.g. "@/lib/db/index.js") resolve correctly.
    alias: [
      { find: /^engine\//, replacement: resolve(__dirname, "../engine") + "/" },
      { find: "engine", replacement: resolve(__dirname, "../engine") },
      { find: /^@\//, replacement: resolve(__dirname, "../src") + "/" },
    ],
  },
});
