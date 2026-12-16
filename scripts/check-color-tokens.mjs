#!/usr/bin/env node
// 状态色语义 token 的守卫：确保状态语义不再回流成 Tailwind 具名色
// 用法：node scripts/check-color-tokens.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..", "src");

// 状态语义色：这些色相只允许以语义 token 出现
const STATUS = "red|rose|amber|yellow|orange|green|emerald|lime|blue|cyan|sky|indigo";
const PROPS = "text|bg|border|ring|fill|stroke|divide|outline|shadow|decoration|caret|accent";
const STATUS_RE = new RegExp(`\\b(${PROPS})-(?:${STATUS})-\\d{2,3}\\b`, "g");
// 旧状态色的十六进制值：JS 里只允许出现在豁免文件中（图表/终端/独立 HTML 拿不到 CSS 变量）
const STATUS_HEX = ["#22c55e", "#10b981", "#4ade80", "#16a34a", "#ef4444", "#f87171", "#dc2626", "#f59e0b", "#fbbf24", "#eab308", "#f97316", "#3b82f6", "#60a5fa", "#2563eb"];
// 豁免理由：终端日志/聊天页是独立视觉语境；图表需要真实色值算插值；CLI 品牌色不可换
const HEX_EXEMPT = [
  "app/(dashboard)/dashboard/console-log/ConsoleLogClient.js",
  "app/(dashboard)/dashboard/usage/components/",
  "app/(dashboard)/dashboard/pxpipe/PxpipeClient.js",
  "panel/pages/dashboard/speedtest/components/",
  "shared/constants/cliTools.js",
  "shared/components/Modal.js",
  "lib/oauth/utils/server.js",
];
// 装饰/数据系列：允许继续使用色板（暗色下不需要整体换值）
const DECOR = "purple|violet|fuchsia|pink|teal|slate|gray|zinc|neutral|stone";

const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".next") continue;
      walk(p, out);
    } else if (/\.(jsx?|tsx?)$/.test(e.name)) out.push(p);
  }
  return out;
};

const violations = [];
const decor = new Map();

for (const file of walk(ROOT)) {
  const src = fs.readFileSync(file, "utf8");
  const rel = path.relative(ROOT, file);
  for (const m of src.matchAll(STATUS_RE)) {
    const line = src.slice(0, m.index).split("\n").length;
    violations.push(`${rel}:${line}  ${m[0]}`);
  }
  if (!HEX_EXEMPT.some((p) => rel.startsWith(p))) {
    for (const hex of STATUS_HEX) {
      for (let at = src.indexOf(hex); at >= 0; at = src.indexOf(hex, at + hex.length)) {
        const line = src.slice(0, at).split("\n").length;
        violations.push(`${rel}:${line}  ${hex}（应改用 var(--color-*)）`);
      }
    }
  }
  for (const m of src.matchAll(new RegExp(`\\b(?:${PROPS})-(?:${DECOR})-\\d{2,3}\\b`, "g"))) {
    decor.set(m[0], (decor.get(m[0]) ?? 0) + 1);
  }
}

// token 层不得残留只服务单一配色模式的死变量
const css = fs.readFileSync(path.join(ROOT, "app", "globals.css"), "utf8");
const dead = [...css.matchAll(/--color-[a-z0-9-]+-(?:light|dark)\s*:/g)].map((m) => m[0]);

let failed = false;

if (violations.length) {
  failed = true;
  console.error(`✗ 状态语义色回流 ${violations.length} 处（应改为 danger/success/warning/info token）：`);
  for (const v of violations.slice(0, 20)) console.error(`  ${v}`);
  if (violations.length > 20) console.error(`  … 其余 ${violations.length - 20} 处`);
} else {
  console.log("✓ 状态语义色：0 处具名色回流");
}

if (dead.length) {
  failed = true;
  console.error(`✗ globals.css 残留死 token：${dead.join(", ")}`);
} else {
  console.log("✓ globals.css：无 -light/-dark 死 token");
}

const totalDecor = [...decor.values()].reduce((a, b) => a + b, 0);
console.log(`ℹ 装饰/数据系列色（豁免）：${totalDecor} 处`);
for (const [k, n] of [...decor].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
  console.log(`    ${String(n).padStart(3)} ${k}`);
}

process.exit(failed ? 1 : 0);
