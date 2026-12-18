#!/usr/bin/env node
/**
 * Verify that the quick panel acceptance screenshots match the window geometry.
 *
 * Why this exists: the first acceptance set was shot in a 920px browser window
 * while the real panel window is 468 logical pixels wide (the 420px card plus a
 * 24px shadow inset on both sides). Visual evidence that does not share the
 * window's geometry shows a different layout, so it cannot prove fidelity.
 *
 * The expected size is read from the Rust placement constants and the CSS
 * shadow inset rather than repeated here: move the window and this check names
 * the screenshots that need re-taking.
 *
 * Usage: node tools/check-quick-panel-acceptance.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = join(REPO, "docs/plans/quick-panel-acceptance");
const PLACEMENT = join(REPO, "desktop-tauri/src-tauri/src/shell/quick_panel_placement.rs");
const CSS = join(REPO, "src/panel/pages/quick-panel/quick-panel.css");

/** Screenshots of the panel at its current window geometry, taken at 2x */
const REQUIRED = [
  "panel-overview-light.png",
  "panel-overview-dark.png",
  "panel-usage-light.png",
  "panel-usage-dark.png",
  "panel-routing-light.png",
  "panel-routing-dark.png",
  "panel-quota-light.png",
];

/**
 * Images kept for provenance only: the pre-card routing list and trace detail
 * were shot at the old 920px geometry (the trace only lives in memory), and the
 * settings tray belongs to the main window rather than the panel window.
 */
const LEGACY = new Set([
  "panel-routing-list.png",
  "panel-routing-trace-light.png",
  "panel-routing-trace-dark.png",
  "settings-tray-light.png",
  "settings-tray-dark.png",
]);

function fail(message) {
  console.error(`quick-panel acceptance geometry: ${message}`);
  process.exit(1);
}

function rustNumber(source, name) {
  const match = source.match(new RegExp(`pub const ${name}: f64 = ([0-9.]+);`));
  if (!match) fail(`missing ${name} in ${PLACEMENT}`);
  return Number(match[1]);
}

function pngSize(path) {
  const bytes = readFileSync(path);
  // PNG signature + IHDR length/type + big-endian width and height
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    fail(`${path} is not a PNG`);
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const placement = readFileSync(PLACEMENT, "utf8");
const panWidth = rustNumber(placement, "PANEL_WIDTH");
const panMaxHeight = rustNumber(placement, "PANEL_MAX_HEIGHT");
const margin = rustNumber(placement, "PANEL_SHADOW_MARGIN");

const css = readFileSync(CSS, "utf8");
const insetMatch = css.match(/--qp-shadow-inset:\s*([0-9.]+)px/);
if (!insetMatch) fail("missing --qp-shadow-inset in the quick panel CSS");
if (Number(insetMatch[1]) !== margin) {
  fail(`CSS --qp-shadow-inset (${insetMatch[1]}px) != PANEL_SHADOW_MARGIN (${margin})`);
}

const expectedWidth = Math.round((panWidth + 2 * margin) * 2);
const expectedMaxHeight = Math.round((panMaxHeight + 2 * margin) * 2);

const names = readdirSync(SHOTS).filter((name) => name.endsWith(".png")).sort();
const unknown = names.filter((name) => !REQUIRED.includes(name) && !LEGACY.has(name));
if (unknown.length) fail(`unexpected screenshots: ${unknown.join(", ")}`);

const problems = [];
const measured = [];
for (const name of REQUIRED) {
  if (!names.includes(name)) {
    problems.push(`${name}: missing`);
    continue;
  }
  const { width, height } = pngSize(join(SHOTS, name));
  measured.push(`${name} ${width}x${height}`);
  if (width !== expectedWidth) {
    problems.push(`${name}: width ${width}, expected ${expectedWidth} (${panWidth} card + 2 x ${margin} inset at 2x)`);
  }
  if (height > expectedMaxHeight) {
    problems.push(`${name}: height ${height}, expected at most ${expectedMaxHeight}`);
  }
}

if (problems.length) {
  for (const line of problems) console.error(`  ${line}`);
  fail(`${problems.length} screenshot(s) out of geometry`);
}

const legacy = names.filter((name) => LEGACY.has(name));
console.log(`quick-panel acceptance geometry: ok (${panWidth} card + 2 x ${margin} inset = ${panWidth + 2 * margin} logical, ${expectedWidth}px at 2x)`);
for (const line of measured) console.log(`  ${line}`);
if (legacy.length) console.log(`  legacy, not checked: ${legacy.join(", ")}`);
