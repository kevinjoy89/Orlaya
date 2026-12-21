// i18n coverage guard for the whole providers module (list page, detail page,
// new page, every modal and example card).
//
// The panel i18n works by exact-matching text nodes / title / placeholder /
// aria-label against the dictionaries (see src/i18n/runtime.tsx). A missing
// entry silently renders English forever and nothing fails — so coverage can
// only be ensured by diffing source strings against the dictionaries, the same
// approach as provider-detail-i18n.test.ts (which guards just two components;
// this file extends it to the entire module).
//
// Interpolated strings are translated by the regex templates in
// translateDynamicPatterns and cannot be pinned by exact keys; their
// renderings are pinned through the sample assertions at the bottom.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { translateDynamicPatterns } from "../../src/i18n/runtime.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MODULE_DIR = "src/panel/pages/dashboard/providers";
const LOCALES = ["zh-CN", "zh-TW"] as const;

const dictionaries = Object.fromEntries(
  LOCALES.map((loc) => [
    loc,
    JSON.parse(readFileSync(join(REPO, "public/i18n/literals", `${loc}.json`), "utf8")),
  ]),
);

function listModuleFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listModuleFiles(p));
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

// Drop code-ish strings the heuristics cannot avoid (class names, ids, URLs…).
function plausible(s: string): boolean {
  if (s.length < 2 || s.length > 300) return false;
  if (/[\n;{}=>]/.test(s)) return false; // multi-line captures are code, never copy
  if (/\$\{/.test(s)) return false; // templates are pinned via dynamic samples
  if (/^(text-|flex|grid|bg-|border-|px-|py-|p-|m[xtbrl]?-|w-|h-|gap-|space-|rounded|font-|hover:|focus:|dark:|animate-|transition|absolute|relative|z-|opacity-|shadow|truncate|hidden|inline|block|items-|justify-|overflow|max-w|min-w|whitespace|material-symbols)/.test(s)) return false;
  if (/^(https?:\/\/|\/|\{|\.\.\/|\.\/|#|data:)/.test(s)) return false;
  if (/^[a-z0-9/_.\-]+$/.test(s)) return false;
  if (/^[A-Z0-9_]+$/.test(s)) return false;
  if (!/[A-Za-z]{2}/.test(s)) return false;
  return true;
}

function extractSourceStrings(src: string): string[] {
  const out = new Set<string>();

  // explicit translate() calls
  for (const m of src.matchAll(/\btranslate\(\s*"([^"]{2,})"/g)) out.add(m[1]);
  // attribute carriers (all of them sit in runtime's attributeFilter)
  for (const m of src.matchAll(/\b(?:label|hint|description|title|placeholder|tooltip|subtitle|caption|aria-label|alt)="([^"]{2,})"/g))
    out.add(m[1]);
  // object-literal copy fields
  for (const m of src.matchAll(/\b(?:label|desc|description|title|subtitle|message|text|error|warning|info|content|detail)\s*:\s*"([^"]{2,})"/g))
    out.add(m[1]);
  // ternary / fallback literals
  for (const m of src.matchAll(/(?:\?\?|\|\||[?:])\s*"([A-Z][^"]{3,})"/g)) out.add(m[1]);
  // JSX expression string literals
  for (const m of src.matchAll(/\{\s*"([A-Z][^"]{3,})"\s*\}/g)) out.add(m[1]);
  // JSX text nodes, wrapped lines
  for (const m of src.matchAll(/>\s*\n\s*([A-Z][^<>{}\n]{1,200}?)\s*\n\s*</g)) {
    const t = m[1].replace(/\s+/g, " ").trim();
    if (!/[;{}=>]/.test(t)) out.add(t);
  }
  // JSX text nodes, same line (require space/period so component names don't match)
  for (const m of src.matchAll(/>([A-Z][^<>{}"'`\n]{2,200}?)</g)) {
    const t = m[1].replace(/\s+/g, " ").trim();
    if (/[ .]/.test(t) && !/[;{}=>]/.test(t)) out.add(t);
  }
  return [...out].filter(plausible);
}

// Brand names, credential-format examples and API payload defaults are
// deliberately not translated. The payload strings below are only ever sent
// upstream or rendered inside code blocks, which runtime i18n skips.
const NOT_TRANSLATABLE = new Set([
  "English", "简体中文", "繁體中文", "POST", "GET", "PUT", "DELETE", "PATCH",
  "Anthropic", "OpenAI", "Zed", "Ollama",
  "AiHub", "DeepSeek", "Gemini", "Ollama Cloud", "AntDigital", "StepFun",
  "GPT-5.6 Sol", "GPT-6 Astra",
  "Ollama Local", // deferred (brand + "Local"), tracked as a known low-priority gap
  "AKIA...", "FwoGZXIvYXdz...", "LZhriF9bf88pPykpXCuZ9...", // credential format examples
  "A cat sitting on a windowsill...", // STT/image sample response JSON, rendered in code blocks
  "Hello world...",
  "Does this request require urgent attention?", // System One payload instructions
  "My payments have failed for three days and I am losing sales. Please help now.",
  // Prefixes of JS string concatenations — the runtime only ever sees the full
  // composed string, which the dynamic rules below pin end-to-end.
  "Pool: ", "Legacy: ", "Passed through to ",
]);

const files = listModuleFiles(join(REPO, MODULE_DIR));

// CooldownTimer renders only compact numeric countdowns ("45s", "3m 20s"),
// which are locale-neutral by design — nothing extractable there.
const MIN_EXTRACTED: Record<string, number> = {
  "src/panel/pages/dashboard/providers/[id]/CooldownTimer.tsx": 0,
};

describe("供应商模块 i18n 覆盖", () => {
  it("扫到了模块文件（防止目录改动让本测试静默失效）", () => {
    expect(files.length).toBeGreaterThanOrEqual(20);
  });

  for (const file of files.sort()) {
    const rel = relative(REPO, file);
    const strings = extractSourceStrings(readFileSync(file, "utf8"));

    it(`${rel}：抽到了文案（防止抽取逻辑静默失效）`, () => {
      const min = MIN_EXTRACTED[rel] ?? 2;
      expect(strings.length, `${rel} 应抽到多条源串`).toBeGreaterThanOrEqual(min);
    });

    for (const loc of LOCALES) {
      it(`${rel}：${loc} 字典覆盖全部英文源串`, () => {
        const dict = dictionaries[loc];
        const missing = strings.filter((s) => !NOT_TRANSLATABLE.has(s) && !(s in dict));
        expect(
          missing,
          `未入典（缺了就静默显示英文）：${missing.map((s) => JSON.stringify(s)).join(", ")}`,
        ).toEqual([]);
      });
    }
  }

  it("全部语言：译文确实是中文（防占位式入典）", () => {
    for (const loc of LOCALES) {
      const dict = dictionaries[loc];
      // Only the entries this module relies on; the dictionaries also carry
      // intentionally untranslated technical keys elsewhere.
      for (const key of [
        "Test request failed", "Cookie Account", "queued", "testing", "success",
        "error", "unavailable", "Disable connection", "Enable connection",
        "Zed returned no live models.", "State",
        "What is the latest news about AI?", "A cute cat wearing a hat",
        "A serene lake at sunset", "A calm piano melody",
        "Situation, support ticket, or text to evaluate",
        "Configure automated quota pings — pick one mode.",
      ]) {
        expect(dict[key], `${loc} 缺 ${JSON.stringify(key)}`).toBeTruthy();
        expect(dict[key], `${loc} ${JSON.stringify(key)} 译文不含中文`).toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  // Interpolated strings: pin the template renderings end-to-end.
  const DYNAMIC_SAMPLES: Array<[string, string, string]> = [
    ["3 Error (429)", "3 个错误（429）", "3 個錯誤（429）"],
    ["Pool: MyPool", "代理池：MyPool", "代理池：MyPool"],
    ["Pool: p3 (inactive/missing)", "代理池：p3（未激活/缺失）", "代理池：p3（未啟用/缺失）"],
    ["Legacy: https://old.example.com", "旧版：https://old.example.com", "舊版：https://old.example.com"],
    ["failed: upstream timeout", "失败：upstream timeout", "失敗：upstream timeout"],
    ["Edit Anthropic Compatible", "编辑 Anthropic 兼容节点", "編輯 Anthropic 相容節點"],
    ["Use the base URL (ending in /v1) for your OpenAI-compatible API.", "为兼容 OpenAI 的 API 使用基础 URL（以 /v1 结尾）", "為相容 OpenAI 的 API 使用基礎 URL（以 /v1 結尾）"],
    ["Delete this OpenAI Compatible node?", "删除此 OpenAI 兼容节点？", "刪除此 OpenAI 相容節點？"],
    ["Disable all 12 model(s)?", "禁用全部 12 个模型？", "停用全部 12 個模型？"],
    ["claude-3 · 128k ctx", "claude-3 · 上下文 128k", "claude-3 · 上下文 128k"],
    ["Thinking: Budget", "思考：Budget", "思考：Budget"],
    ["Configure automated quota pings for conn-1 — pick one mode.", "为 conn-1 配置自动化配额探测任务 — 选择一种模式", "為 conn-1 設定自動化配額探測任務 — 選擇一種模式"],
    ["Request failed: 500", "请求失败：500", "請求失敗：500"],
    ["— EMBEDDING", " — 嵌入", " — 嵌入"],
    ["2 connections in error", "2 个连接异常", "2 個連線異常"],
    ["3 custom models", "3 个自定义模型", "3 個自訂模型"],
    ["2 models disabled", "2 个模型已停用", "2 個模型已停用"],
    ["Apply proxy to 2 connections", "为 2 个连接批量应用代理", "為 2 個連線批次套用代理"],
    ["Apply to 2 connections", "应用到 2 个连接", "套用到 2 個連線"],
    ["One-to-one rotate across 3 active pools", "在 3 个活跃代理池间轮换", "在 3 個活躍代理池間輪換"],
    ["Rotate across 3 active pools", "在 3 个活跃代理池间轮换", "在 3 個活躍代理池間輪換"],
    ["Max 12 per day", "每天最多 12 次", "每天最多 12 次"],
    ["Passed through to my-alias as-is", "原样透传给 my-alias", "原樣透傳給 my-alias"],
  ];
  for (const [en, cn, tw] of DYNAMIC_SAMPLES) {
    it(`动态模板：${JSON.stringify(en)}`, () => {
      expect(translateDynamicPatterns(en, "zh-CN")).toBe(cn);
      expect(translateDynamicPatterns(en, "zh-TW")).toBe(tw);
    });
  }

  // "On reset" inside the tooltip resolves through the dictionaries at runtime
  // (translationMap is empty in unit tests), so only the static frame is
  // asserted for the composite tooltip. The scheduled segment is fully
  // deterministic (numeric summary) and pinned exactly.
  it("动态模板：auto-ping 工具提示框架", () => {
    expect(translateDynamicPatterns("Auto-ping active: On reset + Scheduled (09:30). Click to configure.", "zh-CN"))
      .toMatch(/^自动探测已开启：.+。点击进行配置。$/);
    expect(translateDynamicPatterns("Scheduled (09:30)", "zh-CN")).toBe("按计划（09:30）");
    expect(translateDynamicPatterns("Scheduled (09:30)", "zh-TW")).toBe("按排程（09:30）");
  });
});
