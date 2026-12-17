#!/usr/bin/env node
/**
 * Fail when a Rust test searches source text for a raw newline without
 * normalizing the line endings first.
 *
 * Why this exists: three assertions built on `include_str!` searched for
 * "\n}\n" and passed on a macOS checkout. Windows checks the same repository
 * out as CRLF, the pattern never matched, and the tests panicked before they
 * ran a single case. A test that only holds on one platform's line ending is a
 * habit, not a check.
 *
 * The rule is deliberately coarse, at the granularity of one file: a file that
 * calls `include_str!` and searches for a newline literal must also normalize
 * with `.replace("\r\n", "\n")`. It cannot prove every call site is covered,
 * but it catches the whole-file case that shipped the bug.
 *
 * Usage:
 *   node tools/check-source-assertions.mjs
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIR = join(ROOT, "desktop-tauri", "src-tauri", "src");

/** A search matching a newline escape inside a string literal */
const NEWLINE_SEARCH = /\b(?:find|split|starts_with|ends_with|contains|matches)\(\s*"[^"\n]*\\n/;
/** A standalone string literal carrying a newline, such as "\n}" */
const NEWLINE_LITERAL = /"\s*\\n[^"\n]*"/;
/** The accepted fix: normalize the text once before asserting */
const NORMALIZES = /\.replace\(\s*(?:"\\r\\n"|\/\\r\\n\/)/;

/**
 * Yield every Rust source file under a directory.
 * @param {string} dir absolute directory
 * @returns {Generator<string>} absolute file paths
 */
function* rustFiles(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* rustFiles(path);
    else if (entry.endsWith(".rs")) yield path;
  }
}

const violations = [];
for (const path of rustFiles(SOURCE_DIR)) {
  const text = readFileSync(path, "utf8");
  if (!text.includes("include_str!")) continue;
  if (!NEWLINE_SEARCH.test(text) && !NEWLINE_LITERAL.test(text)) continue;
  if (NORMALIZES.test(text)) continue;
  violations.push(relative(ROOT, path));
}

if (!violations.length) {
  process.stdout.write("source assertions: ok (newline searches normalize line endings)\n");
  process.exit(0);
}

process.stderr.write(
  `source assertions: ${violations.length} file(s) search source text for a newline without normalizing line endings.\n` +
    "A Windows checkout converts every text file to CRLF, so the pattern will not match there.\n" +
    'Normalize once with .replace("\\r\\n", "\\n") before asserting, or stop searching for raw newlines.\n\n',
);
for (const file of violations) process.stderr.write(`  ${file}\n`);
process.exit(1);
