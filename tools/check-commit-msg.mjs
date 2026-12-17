#!/usr/bin/env node
/**
 * Fail when a commit message does not follow the repository's commit rules.
 *
 * Why this exists: AGENTS.md spells the rules out in unusual detail, yet a 16-ticket
 * build still produced eighteen subjects whose last point lacked the closing semicolon,
 * sixteen bodies that wrapped a numbered point across lines, and six bare git merge
 * messages. Detail in a document does not survive a hundred commits; a check does.
 *
 * Usage:
 *   node tools/check-commit-msg.mjs .git/COMMIT_EDITMSG    # from a commit-msg hook
 *   node tools/check-commit-msg.mjs --message "feat: ..."  # ad hoc
 *
 * Rules enforced, all from AGENTS.md:
 *   1. subject is `type(scope): summary` with a known type and an English summary;
 *   2. the body is not empty and does not repeat the subject;
 *   3. the body uses `1.` `2.` ... points, one per line, never wrapped;
 *   4. every point ends with a Chinese semicolon.
 */

import { readFileSync } from "node:fs";

/** Conventional Commit types this repository uses */
const TYPES = new Set([
  "feat", "fix", "docs", "test", "chore", "refactor", "perf", "build", "ci", "style", "revert", "merge",
]);
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const SUBJECT_PATTERN = /^([a-z]+)(?:\(([a-z0-9-]+)\))?!?: (.+)$/;
const POINT_PATTERN = /^\d+\.\s+/;

/**
 * Read the message under check.
 *
 * @param {string[]} argv process arguments
 * @returns {string} raw commit message
 */
function readMessage(argv) {
  const flag = argv.indexOf("--message");
  if (flag !== -1) return argv[flag + 1] ?? "";
  const path = argv[0];
  if (!path) return "";
  return readFileSync(path, "utf8");
}

/**
 * Split a raw message into its subject and body lines.
 *
 * Comment lines (`#`) and trailing whitespace are dropped, because git leaves both in
 * COMMIT_EDITMSG.
 *
 * @param {string} raw commit message file content
 * @returns {{ subject: string, body: string[] }} subject and non-empty body lines
 */
function split(raw) {
  const lines = raw
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => !line.startsWith("#"));
  const start = lines.findIndex((line) => line.trim() !== "");
  if (start === -1) return { subject: "", body: [] };
  const subject = lines[start].trim();
  const body = lines.slice(start + 1).filter((line) => line.trim() !== "");
  return { subject, body };
}

const raw = readMessage(process.argv.slice(2));
const { subject, body } = split(raw);
const problems = [];

if (!subject) {
  problems.push("subject is empty");
} else if (/^(fixup|squash|amend)!/.test(subject)) {
  // Autosquash markers are consumed by the rebase that follows, so they carry no rules
  process.stdout.write("commit message: ok (autosquash marker)\n");
  process.exit(0);
} else {
  const match = SUBJECT_PATTERN.exec(subject);
  if (!match) {
    problems.push(`subject must read "type(scope): summary", got: ${subject}`);
  } else {
    const [, type, , summary] = match;
    if (!TYPES.has(type)) problems.push(`unknown type "${type}"; use one of ${[...TYPES].join(", ")}`);
    if (CJK.test(summary)) problems.push("subject summary must be English");
    if (summary.trim().length < 3) problems.push("subject summary is too short to describe the change");
  }
}

// A merge keeps the shape `merge: #12 summary`. The git default (`Merge branch ...`)
// carries no ticket and is one of the messages this check exists to stop
if (subject.startsWith("merge:")) {
  if (!/^merge: #\d+ \S/.test(subject)) {
    problems.push("merge subject must read `merge: #<ticket> <summary>`");
  }
} else if (subject && !subject.startsWith("Merge ")) {
  if (!body.length) {
    problems.push("body is empty; state the motivation, constraint or tradeoff the diff cannot show");
  } else {
    const repeated = body[0].trim() === subject || body.some((line) => line.trim() === subject);
    if (repeated) problems.push("body repeats the subject");
    const points = body.filter((line) => POINT_PATTERN.test(line.trim()));
    if (!points.length) {
      problems.push("body has no numbered points; use `1.` `2.` with one topic per line");
    }
    for (const line of body) {
      const text = line.trim();
      if (!POINT_PATTERN.test(text)) {
        // Section headings and separators are allowed between point groups
        if (/^(#{1,6}\s|---$|=+$)/.test(text)) continue;
        problems.push(`body line is not a numbered point (points never wrap): ${text.slice(0, 70)}`);
        continue;
      }
      if (!text.endsWith("；")) {
        problems.push(`point does not end with a Chinese semicolon: ${text.slice(0, 70)}`);
      }
    }
  }
}

if (!problems.length) {
  process.stdout.write("commit message: ok\n");
  process.exit(0);
}

process.stderr.write(`commit message: ${problems.length} problem(s) in\n\n${subject}\n\n`);
for (const problem of problems) process.stderr.write(`  - ${problem}\n`);
process.stderr.write("\nRules live in AGENTS.md under \"Commit messages\".\n");
process.exit(1);
