# Brand assets — Orlaya Laceflower

Accepted design: **A · Laceflower**. Everything downstream (favicon, PWA icons,
desktop/ICNS/ICO icons, tray glyphs, inline web mark, wordmark) is derived from
the sources in this directory. Builds must only depend on in-repo assets.

## Files

| File | Purpose |
| --- | --- |
| `laceflower-mark.svg` | The mark itself: one stem, five petals. Accepted A-design vector, byte-identical copy. |
| `laceflower-wordmark.svg` | Mark + "Orlaya" letterforms drawn as paths (no `<text>`), byte-identical copy. |
| `laceflower.json` | Machine-readable geometry (stem path, petals, palette, app-icon transform). Consumed by `scripts/generate-icons.mjs` and `src/shared/components/BrandMark.tsx`. |

## Accepted source hashes

- `laceflower-mark.svg` → `fb83839b3025e880b5e38764ab0b6d0245265613e398159104cac1376e67dde9`
- `laceflower-wordmark.svg` → `6d583244b7ed969387e7edcba41b95c005383cabcb6708f5b7e40ddc9c128f1f`

Verify after any touch: `shasum -a 256 assets/brand/*.svg`.

## Derivation rules

- Keep the five petal endpoints and the single stem outline. Do not redraw.
- Foreground (light surfaces): stem `#185748`, petals `#3B8D6F`.
- Inverted (dark surfaces / app icon base): stem `#F1F9F0`, petals `#A0DFBA` on
  base `#155243`.
- App icon: base rounded rect (`rx = 15` on the 64 grid) with the mark at
  `translate(9 9) scale(0.71875)` — the maskable safe zone layout. Maskable
  variants drop the corner radius (full-bleed), everything else stays.
- macOS tray template expresses shape through alpha only; Windows/Linux use the
  solid brand colour.
