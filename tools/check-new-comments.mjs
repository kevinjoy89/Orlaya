#!/usr/bin/env node
/**
 * Fail when a change adds or edits a comment that is not written in English.
 *
 * Why this exists: AGENTS.md requires English for new and modified comments, but the
 * rule alone did not hold. A 16-ticket build added roughly a hundred Chinese comment
 * lines across fourteen files, and only a review pass caught them, which cost a rework
 * round. A rule that is stated but unchecked is a habit, not a standard.
 *
 * Scope is intentionally narrow. Only comments in the diff are inspected, so existing
 * non-English comments are left alone. Prose documents, translations and test fixtures
 * are skipped: they legitimately carry Chinese.
 *
 * Usage:
 *   node tools/check-new-comments.mjs                 # staged changes, for a pre-commit hook
 *   node tools/check-new-comments.mjs --range A..B    # explicit range, for CI
 *   node tools/check-new-comments.mjs --range A...B   # merge base comparison, for CI
 */

import { execFileSync } from "node:child_process";

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/** Extensions whose `#` starts a comment rather than part of the code */
const HASH_COMMENT_EXTENSIONS = new Set([".sh", ".bash", ".zsh", ".yml", ".yaml", ".py", ".toml", ".rb"]);
/** Extensions that mark comments with `<!-- -->` */
const MARKUP_EXTENSIONS = new Set([".html", ".htm", ".xml", ".svg", ".vue"]);
/** Paths that are prose, data or generated, so Chinese in them is expected */
const SKIP_PATHS = [/^docs\//, /^\.scratch\//, /^public\/i18n\//, /\.md$/, /\.json$/, /\.png$/, /\.jpg$/, /\.svg$/, /\.lock$/];

/**
 * Return the comment portion of one source line, or an empty string.
 *
 * The cut happens at the earliest comment marker the extension understands, so a
 * Chinese string literal in code is never mistaken for a Chinese comment.
 *
 * @param {string} text source line without its leading indentation
 * @param {string} ext lower-case file extension including the dot
 * @returns {string} comment text, empty when the line carries no comment
 */
function commentPart(text, ext) {
  const markers = [];
  const slash = text.indexOf("//");
  if (slash !== -1) markers.push(slash);
  const block = text.indexOf("/*");
  if (block !== -1) markers.push(block);
  if (text.startsWith("*")) markers.push(0);
  if (HASH_COMMENT_EXTENSIONS.has(ext)) {
    const hash = text.indexOf("#");
    if (hash !== -1) markers.push(hash);
  }
  if (MARKUP_EXTENSIONS.has(ext)) {
    const markup = text.indexOf("<!--");
    if (markup !== -1) markers.push(markup);
  }
  if (!markers.length) return "";
  return text.slice(Math.min(...markers));
}

/**
 * Read a diff with zero context so only genuinely added lines are inspected.
 *
 * @param {string[]} args arguments forwarded to `git diff`
 * @returns {string} unified diff text
 */
function readDiff(args) {
  try {
    return execFileSync("git", ["diff", "--unified=0", "--no-color", ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    // A missing base (shallow clone, first push, all-zero SHA) must not fail the build
    process.stdout.write(`comment language: skipped (${error.message.split("\n")[0]})\n`);
    process.exit(0);
  }
}

const argv = process.argv.slice(2);
const rangeIndex = argv.indexOf("--range");
const range = rangeIndex !== -1 ? argv[rangeIndex + 1] : null;

let diff;
if (range) {
  const [left, right] = range.split(/\.\.\.?/);
  const allZero = !left || /^0+$/.test(left);
  if (allZero || !right) {
    process.stdout.write("comment language: skipped (no usable base revision)\n");
    process.exit(0);
  }
  diff = readDiff([range.includes("...") ? `${left}...${right}` : `${left}..${right}`]);
} else {
  diff = readDiff(["--cached"]);
}

/** @type {{ file: string, line: number, text: string }[]} */
const violations = [];
let currentFile = "";
let addedLineNumber = 0;

for (const raw of diff.split("\n")) {
  if (raw.startsWith("+++ b/")) {
    currentFile = raw.slice(6);
    continue;
  }
  if (raw.startsWith("@@")) {
    const match = /\+(\d+)/.exec(raw);
    addedLineNumber = match ? Number(match[1]) : 0;
    continue;
  }
  if (raw.startsWith("+") && !raw.startsWith("+++")) {
    const text = raw.slice(1);
    const ext = /\.[a-z0-9]+$/i.exec(currentFile)?.[0]?.toLowerCase() ?? "";
    const skip = SKIP_PATHS.some((pattern) => pattern.test(currentFile));
    if (!skip) {
      const comment = commentPart(text.trimStart(), ext);
      if (comment && CJK.test(comment)) {
        violations.push({ file: currentFile, line: addedLineNumber, text: text.trim() });
      }
    }
    addedLineNumber += 1;
  }
}

if (!violations.length) {
  process.stdout.write("comment language: ok (every added comment is English)\n");
  process.exit(0);
}

process.stderr.write(
  `comment language: ${violations.length} added comment line(s) are not English.\n` +
    "AGENTS.md requires English for new and modified comments. Translate them, or if the\n" +
    "line is a data literal rather than a comment, keep the Chinese inside the string.\n\n",
);
for (const violation of violations) {
  process.stderr.write(`  ${violation.file}:${violation.line}\n    ${violation.text}\n`);
}
process.exit(1);
