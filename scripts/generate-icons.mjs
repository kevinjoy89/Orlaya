#!/usr/bin/env node
/**
 * Regenerates every static brand asset from one geometry definition.
 *
 * The single source is assets/brand/laceflower.json (the accepted A-design
 * "Laceflower" mark: one stem, five petals). The inline React component in
 * src/shared/components/BrandMark.tsx imports the same JSON — change one,
 * change the other only through the JSON.
 *
 * Requirements: Google Chrome (to rasterise the 1024px source) and the tauri
 * CLI from desktop-tauri/node_modules. Both are dev-machine only; CI does not
 * run this, it ships the committed output.
 *
 * Usage: node scripts/generate-icons.mjs
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Single source of geometry (64-unit grid) — see assets/brand/README.md.
const BRAND = JSON.parse(readFileSync(join(ROOT, "assets/brand/laceflower.json"), "utf8"));
const { stemPath, petals, palette } = BRAND;
const BOUNDS = BRAND.bounds;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

/** Returns the first Chrome binary that exists, or throws with guidance. */
function findChrome() {
  const hit = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!hit) {
    throw new Error("Chrome not found. Set CHROME_PATH to a Chrome/Chromium binary.");
  }
  return hit;
}

/** The mark body (stem + five petals) in the given colours, on the 64 grid. */
function markBody(stem, petal) {
  return `    <path d="${stemPath}"
          fill="none" stroke="${stem}" stroke-width="${BRAND.strokeWidth}" stroke-linecap="round"/>
    <g fill="${petal}">
${petals
  .map((p) =>
    p.rotate
      ? `      <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}" transform="rotate(${p.rotate} ${p.cx} ${p.cy})"/>`
      : `      <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}"/>`
  )
  .join("\n")}
    </g>`;
}

/**
 * Renders the inverted-on-brand app icon used for desktop bundles and PWA.
 *
 * @param size Square edge length in px
 * @param rounded Desktop icons keep their own rounded corners; maskable PWA
 *   icons must be full-bleed and opaque, otherwise the platform paints the
 *   transparent corners black when it crops them. The mark transform is the
 *   accepted A-design app-icon layout (translate 9,9 · scale 0.71875), which
 *   already sits inside the maskable safe zone.
 * @return SVG source
 */
function appIconSvg(size, rounded = true) {
  const t = BRAND.appIcon.transform;
  const radius = rounded ? BRAND.appIcon.baseRadius : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}">
  <rect width="64" height="64" rx="${radius}" fill="${palette.appIconBase}"/>
  <g transform="translate(${t.translateX} ${t.translateY}) scale(${t.scale})">
${markBody(palette.invertedStem, palette.invertedPetal)}
  </g>
</svg>`;
}

/**
 * Browser tab icon. Transparent background so it sits on either tab colour,
 * with the two brand fills swapped through prefers-color-scheme.
 */
function faviconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <style>
    .stem { stroke: ${palette.foregroundStem}; }
    .petal { fill: ${palette.foregroundPetal}; }
    @media (prefers-color-scheme: dark) {
      .stem { stroke: ${palette.invertedStem}; }
      .petal { fill: ${palette.invertedPetal}; }
    }
  </style>
  <path d="${stemPath}" class="stem"
        fill="none" stroke-width="${BRAND.strokeWidth}" stroke-linecap="round"/>
  <g class="petal">
${petals
  .map((p) =>
    p.rotate
      ? `    <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}" transform="rotate(${p.rotate} ${p.cx} ${p.cy})"/>`
      : `    <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}"/>`
  )
  .join("\n")}
  </g>
</svg>`;
}

/**
 * Menu-bar / tray glyph. Same geometry as the mark (stem + five petals),
 * fitted onto the 44-unit grid with even padding; at 22pt the five petal
 * endpoints stay legible.
 *
 * @param fill Solid fill colour; macOS needs pure black as a template image
 * @return SVG source on a 44-unit grid
 */
function traySvg(fill) {
  // Fit the mark bounds into 40/44 of the canvas with even padding.
  const w = BOUNDS.x1 - BOUNDS.x0;
  const h = BOUNDS.y1 - BOUNDS.y0;
  const s = Math.min(40 / w, 40 / h);
  const tx = (44 - w * s) / 2 - BOUNDS.x0 * s;
  const ty = (44 - h * s) / 2 - BOUNDS.y0 * s;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44" width="44" height="44">
  <g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(3)})">
    <path d="${stemPath}" fill="none" stroke="${fill}" stroke-width="${BRAND.strokeWidth}" stroke-linecap="round"/>
    <g fill="${fill}">
${petals
  .map((p) =>
    p.rotate
      ? `      <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}" transform="rotate(${p.rotate} ${p.cx} ${p.cy})"/>`
      : `      <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}"/>`
  )
  .join("\n")}
    </g>
  </g>
</svg>`;
}

/**
 * Rasterises a 1024px PNG of the app icon.
 *
 * @param chrome Chrome binary path
 * @param workDir Scratch directory
 * @return Path to the generated PNG
 */
function rasterise(chrome, workDir) {
  const svgPath = join(workDir, "app-icon.svg");
  const htmlPath = join(workDir, "wrap.html");
  const pngPath = join(workDir, "app-icon-1024.png");
  // Full-bleed square source so macOS applies its native squircle mask without adding an outer white frame
  writeFileSync(svgPath, appIconSvg(1024, false));
  writeFileSync(
    htmlPath,
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}img{display:block;width:1024px;height:1024px}</style><img src="app-icon.svg">`
  );
  execFileSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      // Without this, --screenshot writes RGB and every transparent pixel comes
      // back as opaque white — which turns the rounded app icon into a white square
      "--default-background-color=00000000",
      "--force-device-scale-factor=1",
      "--window-size=1024,1024",
      "--virtual-time-budget=3000",
      `--screenshot=${pngPath}`,
      `file://${htmlPath}`,
    ],
    { stdio: "ignore" }
  );
  return pngPath;
}

/**
 * Renders the tray glyph and derives the three platform files from one alpha.
 *
 * The colour variant is not rendered separately: its alpha is copied from the
 * template so the Rust silhouette test cannot drift.
 *
 * @param chrome Chrome binary path
 * @param workDir Scratch directory
 */
function generateTray(chrome, workDir) {
  const svgPath = join(workDir, "tray.svg");
  const htmlPath = join(workDir, "tray.html");
  const pngPath = join(workDir, "tray44.png");
  writeFileSync(svgPath, traySvg("#000000"));
  writeFileSync(
    htmlPath,
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}img{display:block;width:44px;height:44px}</style><img src="tray.svg">`
  );
  execFileSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--default-background-color=00000000",
      "--force-device-scale-factor=1",
      "--window-size=44,44",
      "--virtual-time-budget=2000",
      `--screenshot=${pngPath}`,
      `file://${htmlPath}`,
    ],
    { stdio: "ignore" }
  );

  const assets = join(ROOT, "desktop-tauri/src-tauri/assets");
  const py = `
import sys
from PIL import Image
src, tpl_out, color_out, onex_out = sys.argv[1:5]
im = Image.open(src).convert("RGBA")
alpha = im.split()[3]

def solid(rgb):
    layer = Image.new("RGBA", im.size, rgb + (0,))
    layer.putalpha(alpha)
    return layer

tpl = solid((0, 0, 0))
tpl.save(tpl_out)
# Brand petal green: single colour (the Rust tray test enforces it) with
# >=3:1 contrast on light taskbar, Win11 dark taskbar and Xfce panel.
solid((0x3B, 0x8D, 0x6F)).save(color_out)

small = tpl.resize((22, 22), Image.LANCZOS)
_, _, _, small_alpha = small.split()
# LANCZOS leaves a 1-alpha halo that widens the bounding box; drop it so the
# 1x glyph has the same footprint as the 2x one
small_alpha = small_alpha.point(lambda v: 0 if v < 8 else v)
zero = Image.new("L", (22, 22), 0)
Image.merge("RGBA", (zero, zero, zero, small_alpha)).save(onex_out)
`;
  execFileSync("python3", [
    "-c",
    py,
    pngPath,
    join(assets, "tray-template.png"),
    join(assets, "tray-color.png"),
    join(assets, "tray-template@1x.png"),
  ]);
}

const workDir = mkdtempSync(join(tmpdir(), "orlaya-brand-"));
try {
  // 1. Vector assets that live in the repo
  writeFileSync(join(ROOT, "public/favicon.svg"), faviconSvg());
  mkdirSync(join(ROOT, "public/icons"), { recursive: true });
  writeFileSync(join(ROOT, "public/icons/icon-192.svg"), appIconSvg(192));
  writeFileSync(join(ROOT, "public/icons/icon-512.svg"), appIconSvg(512));
  // Dedicated maskable entry: full-bleed (no corner radius) so the platform
  // crop never paints transparent corners black; safe zone comes from the
  // accepted app-icon transform.
  writeFileSync(join(ROOT, "public/icons/icon-512-maskable.svg"), appIconSvg(512, false));

  // 2. Rasterise once, then let the tauri CLI fan it out to every desktop format
  const png = rasterise(findChrome(), workDir);
  generateTray(findChrome(), workDir);
  const iconsOut = join(ROOT, "desktop-tauri/src-tauri/icons");
  execFileSync(join(ROOT, "desktop-tauri/node_modules/.bin/tauri"), ["icon", png, "-o", iconsOut], {
    cwd: join(ROOT, "desktop-tauri"),
    stdio: "ignore",
  });

  // 3. The Windows icon tauri produced is also the browser fallback icon
  copyFileSync(join(iconsOut, "icon.ico"), join(ROOT, "public/favicon.ico"));

  // 4. Drop the carriers this product does not ship (mobile, Windows Store tiles)
  for (const dir of ["android", "ios"]) {
    rmSync(join(iconsOut, dir), { recursive: true, force: true });
  }
  for (const file of readdirSync(iconsOut)) {
    if (/^(Square\d+x\d+Logo|StoreLogo)\.png$/.test(file)) {
      rmSync(join(iconsOut, file), { force: true });
    }
  }

  console.log("brand assets regenerated");
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
