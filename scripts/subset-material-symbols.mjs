#!/usr/bin/env node
/**
 * Subset Material Symbols Outlined variable font to only the icon ligatures
 * referenced in src/ while keeping all variable axes intact
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = join(REPO_ROOT, "src");
const FONT_SRC = join(REPO_ROOT, "node_modules", "material-symbols", "material-symbols-outlined.woff2");
const FONT_OUT = join(REPO_ROOT, "public", "fonts", "material-symbols-outlined.woff2");

const SCAN_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".html", ".css"]);

/** Collect all lowercase identifier tokens under src/ */
function collectSourceTokens(dir) {
  const tokens = new Set();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const t of collectSourceTokens(abs)) tokens.add(t);
    } else if (entry.isFile() && SCAN_EXTS.has(extname(entry.name).toLowerCase())) {
      const content = readFileSync(abs, "utf8");
      const matches = content.match(/[a-z][a-z0-9_]*/g);
      if (matches) {
        for (const m of matches) tokens.add(m);
      }
    }
  }
  return tokens;
}

const PYTHON_SUBSET = `
import json
import sys
from fontTools.ttLib import TTFont
from fontTools.subset import Subsetter, Options

font_src, font_out = sys.argv[1], sys.argv[2]
tokens = set(json.load(sys.stdin))

def extract_ligatures(font):
    cmap = font.getBestCmap() or {}
    rev_cmap = {gname: chr(cp) for cp, gname in cmap.items() if 0x20 <= cp < 0x7F}
    found = {}
    if "GSUB" not in font:
        return found, rev_cmap
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            real = getattr(sub, "ExtSubTable", sub)
            if not hasattr(real, "ligatures"):
                continue
            for first_glyph, lig_list in real.ligatures.items():
                first_ch = rev_cmap.get(first_glyph)
                if not first_ch:
                    continue
                for lig in lig_list:
                    comp_chars = [rev_cmap.get(c) for c in lig.Component]
                    if any(ch is None for ch in comp_chars):
                        continue
                    word = first_ch + "".join(comp_chars)
                    found[word] = lig.LigGlyph
    return found, rev_cmap

font = TTFont(font_src)
all_ligs, rev_cmap = extract_ligatures(font)
used_icons = sorted(tokens & set(all_ligs.keys()))
if not used_icons:
    raise SystemExit("no matching Material Symbols ligatures found in src/")

used_glyphs = {all_ligs[icon] for icon in used_icons}

# Prune GSUB ligatures before running Subsetter, otherwise ASCII layout closure
# pulls every single ligature in the font back in
used_icon_set = set(used_icons)
for lookup in font["GSUB"].table.LookupList.Lookup:
    for sub in lookup.SubTable:
        real = getattr(sub, "ExtSubTable", sub)
        if not hasattr(real, "ligatures"):
            continue
        pruned = {}
        for first_glyph, lig_list in real.ligatures.items():
            first_ch = rev_cmap.get(first_glyph)
            if not first_ch:
                continue
            kept = []
            for lig in lig_list:
                comp_chars = [rev_cmap.get(c) for c in lig.Component]
                if any(ch is None for ch in comp_chars):
                    continue
                word = first_ch + "".join(comp_chars)
                if word in used_icon_set:
                    kept.append(lig)
            if kept:
                pruned[first_glyph] = kept
        real.ligatures = pruned

options = Options()
options.flavor = "woff2"
options.layout_features = ["*"]
options.layout_closure = True
options.glyph_names = True
options.name_IDs = ["*"]

subsetter = Subsetter(options=options)
subsetter.populate(unicodes=list(range(0x20, 0x7F)), glyphs=list(used_glyphs))
subsetter.subset(font)
font.save(font_out)

# Round-trip verify that all used icons and variable axes remain intact
check_font = TTFont(font_out)
check_ligs, _ = extract_ligatures(check_font)
glyph_order = set(check_font.getGlyphOrder())
missing = [
    icon for icon in used_icons
    if icon not in check_ligs or check_ligs[icon] not in glyph_order
]
if missing:
    raise SystemExit(f"subset verification failed; missing icons: {missing}")

axes = [a.axisTag for a in check_font["fvar"].axes] if "fvar" in check_font else []
print(json.dumps({"iconCount": len(used_icons), "axes": axes}))
`;

function main() {
  if (!existsSync(FONT_SRC)) {
    console.error(`[subset-material-symbols] missing source font: ${FONT_SRC}`);
    process.exit(1);
  }
  mkdirSync(dirname(FONT_OUT), { recursive: true });
  const beforeBytes = existsSync(FONT_OUT) ? statSync(FONT_OUT).size : statSync(FONT_SRC).size;
  const tokens = Array.from(collectSourceTokens(SRC_DIR));

  // Try spawning python3 directly; some restricted sandboxes block child_process
  const pyBin = process.env.PYTHON || "python3";
  const out = execFileSync(pyBin, ["-c", PYTHON_SUBSET, FONT_SRC, FONT_OUT], {
    input: JSON.stringify(tokens),
    encoding: "utf8",
  }).trim();
  const info = JSON.parse(out);
  const afterBytes = statSync(FONT_OUT).size;
  console.log(
    `[subset-material-symbols] ${info.iconCount} icons, axes=[${info.axes.join(",")}], ` +
      `${(beforeBytes / 1024).toFixed(1)} KB -> ${(afterBytes / 1024).toFixed(1)} KB`,
  );
}

main();
