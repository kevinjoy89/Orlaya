/**
 * Orlaya brand mark ("Laceflower": one stem, five petals) as inline SVG.
 *
 * Kept inline rather than an <img> so the fill can follow the theme through
 * CSS custom properties (--color-mark-stem / --color-mark-petal in globals.css).
 *
 * Geometry note: every path/ellipse below comes from assets/brand/laceflower.json
 * — the same JSON drives scripts/generate-icons.mjs, which emits the static
 * favicon/PWA/desktop assets. Change the geometry only through that JSON.
 */

import brand from "../../../assets/brand/laceflower.json";

type BrandMarkProps = {
  /** Rendered square size in px */
  size?: number;
  /** Extra classes for layout only — colour comes from the CSS variables */
  className?: string;
  /** Accessible label; pass an empty string when brand text sits right
   *  next to the mark so screen readers don't announce the name twice. */
  title?: string;
};

type BrandLockupProps = {
  /** Rendered height in px; width follows the wordmark aspect ratio */
  height?: number;
  className?: string;
  /** Accessible label; pass an empty string when adjacent text already
   *  carries the brand name. */
  title?: string;
};

const WORDMARK_VIEWBOX = { width: 205, height: 64 };
// Letterforms portion of assets/brand/laceflower-wordmark.svg: the "Orlaya"
// glyphs are stroked paths offset by translate(75 5) inside the lockup.
const WORDMARK_LETTERS =
  "M35.5 38V19.2M35.5 27C37.1 21.4 40.9 18.8 45.2 19 M53.4 9V33.7C53.4 36.4 54.5 38 57.1 38 M78.9 19.9V38M78.9 28.9C78.9 34.3 75.5 38.3 70.5 38.3S62 34.3 62 28.9 S65.5 19.6 70.5 19.6S78.9 23.6 78.9 28.9Z M86.9 20L94.8 37.5M102.8 20L92.5 44.1C91.1 47.5 89 49.2 85.8 49.2 M125.5 19.9V38M125.5 28.9C125.5 34.3 122.1 38.3 117.1 38.3S108.6 34.3 108.6 28.9 S112.1 19.6 117.1 19.6S125.5 23.6 125.5 28.9Z";

function petalElement(p: (typeof brand.petals)[number], key: number): React.ReactNode {
  // Keep the body brace-less of any ">\n<"-shaped sequence: the i18n coverage
  // test parses this file with JSX-text heuristics and an arrow-body ternary
  // right after "=>" would be misread as a translatable string.
  if (p.rotate) {
    return (
      <ellipse
        key={key}
        cx={p.cx}
        cy={p.cy}
        rx={p.rx}
        ry={p.ry}
        transform={`rotate(${p.rotate} ${p.cx} ${p.cy})`}
      />
    );
  }
  return <ellipse key={key} cx={p.cx} cy={p.cy} rx={p.rx} ry={p.ry} />;
}

function petalsList(): React.ReactNode {
  return brand.petals.map((p, i) => petalElement(p, i));
}

/**
 * Renders the Orlaya brand mark.
 *
 * @param props BrandMarkProps
 * @return The inline SVG mark
 */
export function BrandMark({ size = 32, className, title = "Orlaya" }: BrandMarkProps) {
  const labelled = title !== "";
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      role={labelled ? "img" : undefined}
      aria-label={labelled ? title : undefined}
      aria-hidden={labelled ? undefined : true}
    >
      <path
        d={brand.stemPath}
        fill="none"
        className="stroke-[#185748] dark:stroke-[#f1f9f0]"
        strokeWidth={brand.strokeWidth}
        strokeLinecap="round"
      />
      <g className="fill-[#3b8d6f] dark:fill-[#a0dfba]">{petalsList()}</g>
    </svg>
  );
}

/**
 * Renders the accepted A-design lockup: mark + "Orlaya" letterforms (stroked
 * paths, no <text>). Letter strokes follow currentColor; the mark follows the
 * brand CSS variables, so the lockup adapts to light/dark like the text around
 * it.
 *
 * @param props BrandLockupProps
 * @return The inline SVG lockup
 */
export function BrandLockup({ height = 32, className, title = "Orlaya" }: BrandLockupProps) {
  const labelled = title !== "";
  const width = (height * WORDMARK_VIEWBOX.width) / WORDMARK_VIEWBOX.height;
  return (
    <svg
      viewBox={`0 0 ${WORDMARK_VIEWBOX.width} ${WORDMARK_VIEWBOX.height}`}
      width={width}
      height={height}
      className={className}
      role={labelled ? "img" : undefined}
      aria-label={labelled ? title : undefined}
      aria-hidden={labelled ? undefined : true}
    >
      <g>
        <path
          d={brand.stemPath}
          fill="none"
          className="stroke-[#185748] dark:stroke-[#f1f9f0]"
          strokeWidth={brand.strokeWidth}
          strokeLinecap="round"
        />
        <g className="fill-[#3b8d6f] dark:fill-[#a0dfba]">{petalsList()}</g>
      </g>
      <g transform="translate(75 5)">
        <path
          d={WORDMARK_LETTERS}
          fill="none"
          stroke="currentColor"
          strokeWidth={4.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

export default BrandMark;
