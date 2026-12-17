#!/usr/bin/env node
/**
 * Fail when a change adds a comment in another language, or deletes a comment
 * while leaving the code around it untouched.
 *
 * Why this exists: AGENTS.md requires English for new and modified comments, but the
 * rule alone did not hold. A 16-ticket build added roughly a hundred Chinese comment
 * lines across fourteen files, and only a review pass caught them, which cost a rework
 * round. A rule that is stated but unchecked is a habit, not a standard.
 *
 * The same rule governs the opposite mistake: a visibility sweep deleted a comment
 * that still explained the code, and only a review pass noticed. A hunk that removes
 * comments and touches no code is the shape that mistake takes, so it is reported.
 * Rewriting a comment (remove one, add another) stays allowed.
 *
 * Scope is intentionally narrow. Only comments in the diff are inspected, so existing
 * non-English comments are left alone. Prose documents, translations and test fixtures
 * are skipped: they legitimately carry Chinese.
 *
 * Usage:
 *   node tools/check-new-comments.mjs                 # staged changes, for a pre-commit hook
 *   node tools/check-new-comments.mjs --range A..B    # explicit range, for CI
 *   node tools/check-new-comments.mjs --range A...B   # merge base comparison, for CI
 *
 * Pass --allow-comment-removal (or ALLOW_COMMENT_REMOVAL=1) when the code really did
 * change and the comment no longer applies.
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
    return execFileSync("git", ["diff", "--no-ext-diff", "--unified=0", "--no-color", ...args, "--"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    process.stderr.write("comment language: git diff failed, check the repository and revision history\n");
    process.exit(2);
  }
}

const argv = process.argv.slice(2);
const allowRemoval =
  argv.includes("--allow-comment-removal") || process.env.ALLOW_COMMENT_REMOVAL === "1";
const revisionArgs = argv.filter((arg) => arg !== "--allow-comment-removal");
let diff;
if (!revisionArgs.length) {
  diff = readDiff(["--cached"]);
} else {
  const [flag, range] = revisionArgs;
  const revisions = range?.split(/\.{2,3}/) ?? [];
  const valid = revisions.length === 2 && revisions.every(ref => /^[^-\s.][^\s]*$/.test(ref));
  if (revisionArgs.length !== 2 || flag !== "--range" || !valid) {
    process.stderr.write("usage: check-new-comments.mjs [--allow-comment-removal] [--range A..B|A...B]\n");
    process.exit(2);
  }
  diff = readDiff([range]);
}

/** @type {{ file: string, line: number, text: string }[]} */
const violations = [];
/** @type {{ file: string, line: number, text: string }[]} */
const removedComments = [];
let currentFile = "";
let addedLineNumber = 0;
let removedLineNumber = 0;
/** One diff hunk: removed comment lines plus whether any code or new comment moved with them */
let hunk = { file: "", removedComments: [], removedCode: false, addedCode: false, addedComments: 0 };

/**
 * Record a hunk whose only change is deleted comments.
 *
 * Deleting a comment together with the code it described is normal; deleting it
 * while every line around it stays put is the accident this check exists for.
 */
function flushHunk() {
  if (hunk.removedComments.length && !hunk.removedCode && !hunk.addedCode && !hunk.addedComments) {
    for (const entry of hunk.removedComments) removedComments.push(entry);
  }
}

for (const raw of diff.split("\n")) {
  if (raw.startsWith("+++ b/")) {
    flushHunk();
    currentFile = raw.slice(6);
    hunk = { file: currentFile, removedComments: [], removedCode: false, addedCode: false, addedComments: 0 };
    continue;
  }
  if (raw.startsWith("@@")) {
    flushHunk();
    hunk = { file: currentFile, removedComments: [], removedCode: false, addedCode: false, addedComments: 0 };
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    removedLineNumber = match ? Number(match[1]) : 0;
    addedLineNumber = match ? Number(match[2]) : 0;
    continue;
  }
  const ext = /\.[a-z0-9]+$/i.exec(currentFile)?.[0]?.toLowerCase() ?? "";
  const skip = SKIP_PATHS.some((pattern) => pattern.test(currentFile));
  if (raw.startsWith("-") && !raw.startsWith("---")) {
    const text = raw.slice(1);
    if (!skip && text.trim()) {
      const comment = commentPart(text.trimStart(), ext);
      if (comment) {
        hunk.removedComments.push({ file: currentFile, line: removedLineNumber, text: text.trim() });
      } else {
        hunk.removedCode = true;
      }
    }
    removedLineNumber += 1;
    continue;
  }
  if (raw.startsWith("+") && !raw.startsWith("+++")) {
    const text = raw.slice(1);
    if (!skip) {
      const comment = commentPart(text.trimStart(), ext);
      if (comment && CJK.test(comment)) {
        violations.push({ file: currentFile, line: addedLineNumber, text: text.trim() });
      }
      if (comment) hunk.addedComments += 1;
      if (!comment && text.trim()) hunk.addedCode = true;
    }
    addedLineNumber += 1;
  }
}
flushHunk();

const languageFailed = violations.length > 0;
const removalFailed = removedComments.length > 0 && !allowRemoval;

if (!languageFailed && !removalFailed) {
  process.stdout.write("comment language: ok (every added comment is English)\n");
  if (removedComments.length) {
    process.stdout.write(
      `comment removal: ${removedComments.length} comment line(s) deleted without touching code (allowed)\n`,
    );
  }
  process.exit(0);
}

if (languageFailed) {
  process.stderr.write(
    `comment language: ${violations.length} added comment line(s) are not English.\n` +
      "AGENTS.md requires English for new and modified comments. Translate them, or if the\n" +
      "line is a data literal rather than a comment, keep the Chinese inside the string.\n\n",
  );
  for (const violation of violations) {
    process.stderr.write(`  ${violation.file}:${violation.line}\n    ${violation.text}\n`);
  }
}

if (removalFailed) {
  process.stderr.write(
    `comment removal: ${removedComments.length} comment line(s) deleted while the surrounding code stayed put.\n` +
      "AGENTS.md says not to delete a comment unless the code or logic behind it changed. Restore it,\n" +
      "or re-run with --allow-comment-removal (ALLOW_COMMENT_REMOVAL=1 in a hook) when it truly no longer applies.\n\n",
  );
  for (const entry of removedComments) {
    process.stderr.write(`  ${entry.file}:${entry.line}\n    ${entry.text}\n`);
  }
}

process.exit(1);
