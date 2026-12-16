// 全量字典覆盖门禁：代码里每个 translate("...") 字面量都必须在两个语言字典中存在。
//
// 按模块写的测试只覆盖各自关心的一小块；新增文案时很容易漏进字典，
// 结果中文界面直接显示英文原文。这个文件用一次全仓扫描把漏网项全部暴露出来。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const dicts = Object.fromEntries(
  ["zh-CN", "zh-TW"].map((loc) => [
    loc,
    JSON.parse(readFileSync(join(REPO, "public/i18n/literals", `${loc}.json`), "utf8")),
  ]),
);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

// translate("literal") / translate('literal')，只取纯字面量（模板串与变量无法静态判定）
const TRANSLATE_LITERAL = /translate\(\s*(["'])((?:(?!\1).)+)\1\s*\)/g;

function collectKeys(): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  for (const file of walk(join(REPO, "src"))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(TRANSLATE_LITERAL)) {
      const key = match[2];
      const rel = file.slice(REPO.length + 1);
      if (!keys.has(key)) keys.set(key, []);
      keys.get(key)!.push(rel);
    }
  }
  return keys;
}

describe("i18n dictionary coverage", () => {
  it("has identical key sets in both locales", () => {
    expect(Object.keys(dicts["zh-TW"]).sort()).toEqual(Object.keys(dicts["zh-CN"]).sort());
  });

  it("translates every translate() literal used in src/", () => {
    const keys = collectKeys();
    expect(keys.size).toBeGreaterThan(100);

    const missing: string[] = [];
    for (const [key, files] of keys) {
      if (key in dicts["zh-CN"] && key in dicts["zh-TW"]) continue;
      missing.push(`${JSON.stringify(key)}  ← ${files[0]}`);
    }

    expect(missing, `dictionary misses ${missing.length} literal(s):\n${missing.join("\n")}`).toEqual([]);
  });
});
