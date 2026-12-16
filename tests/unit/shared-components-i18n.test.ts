// i18n coverage guard for shared components and the login page.
//
// The dashboard translates by exact-matching text nodes / title / placeholder /
// aria-label against the dictionaries (see src/i18n/runtime.tsx), so a missing
// entry silently renders English forever. The settings/ subtree has its own
// guard (shell-settings-i18n.test.ts); this file covers the shared components
// root directory (modals, ThemeToggle, CapacityBadges, UsageStats, Sidebar…)
// and the login page, which had no guard at all when audited.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHARED_DIR = "src/shared/components";
const FILES = [
  ...readdirSync(join(REPO, SHARED_DIR))
    .filter((f) => /\.tsx$/.test(f))
    .map((f) => `${SHARED_DIR}/${f}`),
  "src/panel/pages/login/page.tsx",
];

const LOCALES = ["zh-CN", "zh-TW"] as const;

const dictionaries = Object.fromEntries(
  LOCALES.map((loc) => [
    loc,
    JSON.parse(readFileSync(join(REPO, "public/i18n/literals", `${loc}.json`), "utf8")),
  ]),
);

// Strings that are intentionally left untranslated: brand names, technical
// identifiers, example placeholders, icon names, language self-names.
const INTENTIONAL = new Set([
  "Orlaya",
  "Orlaya",
  "English",
  "简体中文",
  "繁體中文",
  "Cloud-IDE-JWT",
  "Windsurf API key",
  "GitHub",
  "Google",
  "regex",
  "PUT",
  "Zed",
  "SAML SSO",
  "Trae",
  "Windsurf",
]);

function plausible(s: string): boolean {
  if (s.length < 2 || s.length > 300) return false;
  if (/[\n;{}=>]/.test(s)) return false;
  if (/\$\{/.test(s)) return false;
  if (/[&|]/.test(s)) return false; // captured JS expressions, never copy
  if (/^(text-|flex|grid|bg-|border-|px-|py-|p-|m[xtbrl]?-|w-|h-|gap-|space-|rounded|font-|hover:|focus:|dark:|animate-|transition|absolute|relative|z-|opacity-|shadow|truncate|hidden|inline|block|items-|justify-|overflow|max-w|min-w|whitespace|material-symbols|shrink-|group-hover:)/.test(s)) return false;
  if (/\b(?:text-|dark:|hover:)[\w-]+/.test(s) && /\s/.test(s)) return false; // multi-token tailwind class strings
  if (/^(https?:\/\/|\/|\{|\.\.\/|\.\/|#|data:)/.test(s)) return false;
  if (/^[a-z0-9/_.\-]+$/.test(s)) return false;
  if (/^[a-z][a-z0-9-]*:[a-z0-9-]+$/.test(s)) return false; // storage/event keys like "usage-stats:expanded"
  if (/^[A-Z0-9_]+$/.test(s)) return false;
  if (/^[A-Za-z0-9+/=_.\-]{4,}\.{3}$/.test(s)) return false; // example secrets like AKIA...
  if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+|\[\w+\])*$/.test(s) && !/\s/.test(s)) return false; // bare identifiers (rawModel, CAPACITY_META[k].label)
  if (/^var\(--|translate[XY]\(/.test(s)) return false;
  if (!/[A-Za-z]{2}/.test(s)) return false;
  return true;
}

function extractSourceStrings(src: string): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    // source escapes (\") and leading spaces must not break dict lookup
    const t = s.replace(/\\"/g, '"').trim();
    if (t) out.add(t);
  };

  // explicit translate() calls (string or template literal head)
  for (const m of src.matchAll(/\btranslate\(\s*`?([^`")]{2,300})/g)) {
    const s = m[1].split("${")[0].trim();
    if (s) out.add(s);
  }
  // attribute carriers (all sit in runtime's attributeFilter)
  for (const m of src.matchAll(/\b(?:label|hint|description|title|placeholder|tooltip|subtitle|caption|aria-label|error)="((?:[^"\\]|\\.)*)"/g))
    add(m[1]);
  // object-literal copy fields
  for (const m of src.matchAll(/\b(?:label|desc|description|title|subtitle|message|text|error|warning|info|content|detail|instructions|heading)\s*:\s*"((?:[^"\\]|\\.)*)"/g))
    add(m[1]);
  // ternary / fallback literals — accept lowercase starts too (audit found
  // "(default)" and "starting" slipping through uppercase-only captures)
  for (const m of src.matchAll(/(?:\?\?|\|\||[?:])\s*"((?:[^"\\]|\\.)*)"/g)) add(m[1]);
  // JSX expression string literals
  for (const m of src.matchAll(/\{\s*"((?:[^"\\]|\\.)*)"\s*\}/g)) add(m[1]);
  // JSX text nodes, wrapped lines
  for (const m of src.matchAll(/>\s*\n\s*([A-Za-z(][^<>{}\n]{1,200}?)\s*\n\s*</g)) {
    const t = m[1].replace(/\s+/g, " ").trim();
    if (!/[;{}=>]/.test(t)) out.add(t);
  }
  // JSX text nodes, same line
  for (const m of src.matchAll(/>([A-Za-z(][^<>{}"'`\n]{2,200}?)</g)) {
    const t = m[1].replace(/\s+/g, " ").trim();
    if (/[ .:]/.test(t) && !/[;{}=>]/.test(t)) out.add(t);
  }
  return [...out].filter(plausible);
}

describe("shared components + login page i18n dictionary coverage", () => {
  it.each(FILES)("every user-visible string has dictionary entries: %s", (rel) => {
    const src = readFileSync(join(REPO, rel), "utf8");
    const strings = extractSourceStrings(src).filter((s) => !INTENTIONAL.has(s));

    const missing = strings.filter(
      (s) => LOCALES.some((loc) => !(s in dictionaries[loc])),
    );
    expect(
      missing,
      `missing dictionary keys in ${rel} (en source text must be a zh-CN + zh-TW key)`,
    ).toEqual([]);
  });

  it("zh-CN and zh-TW dictionaries stay key-aligned", () => {
    expect(Object.keys(dictionaries["zh-CN"]).sort()).toEqual(
      Object.keys(dictionaries["zh-TW"]).sort(),
    );
  });
});
