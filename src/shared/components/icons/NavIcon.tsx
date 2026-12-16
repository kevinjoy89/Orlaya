import type { ReactNode } from "react";

// Hand-drawn 24x24 nav icons (design: docs/design/sidebar-icon-proposals.html,
// scheme B "Duotone"). One geometry source for the sidebar rail and the page
// header, replacing the Material Symbols font for navigation: identical glyph
// at both sizes, no more terminal collision between Agent Setup and Live Log.
//
// Duotone rules: strokes follow currentColor (rows read as muted text, active
// rows as primary); accent washes and solid dots use --color-primary so light
// and dark themes both adapt through the existing tokens.

export type NavIconName =
  | "api"
  | "providers"
  | "combos"
  | "speedtest"
  | "usage"
  | "quota"
  | "optimizer"
  | "agent"
  | "livelog"
  | "settings";

export function isNavIconName(value: unknown): value is NavIconName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(NAV_GLYPHS, value);
}

const ACCENT = "var(--color-primary)";

const NAV_GLYPHS: Record<NavIconName, ReactNode> = {
  // Plug · API access
  api: (
    <>
      <path d="M9.5 3v3.5M14.5 3v3.5" />
      <path d="M6.8 6.5h10.4v3.3a5.2 5.2 0 0 1-10.4 0V6.5z" fill={ACCENT} fillOpacity={0.2} />
      <path d="M12 15.1v5.3" />
    </>
  ),
  // Rack with two slots · upstream providers
  providers: (
    <>
      <rect x="4" y="3.6" width="16" height="6.9" rx="2" fill={ACCENT} fillOpacity={0.2} />
      <circle cx="7.3" cy="7.05" r="1.05" fill={ACCENT} stroke="none" />
      <path d="M11.6 7.05h4.9" />
      <rect x="4" y="13.5" width="16" height="6.9" rx="2" />
      <circle cx="7.3" cy="16.95" r="1.05" fill="currentColor" stroke="none" />
      <path d="M11.6 16.95h4.9" />
    </>
  ),
  // Three stacked layers · model combos
  combos: (
    <>
      <path d="M12 3 21.2 7.9 12 12.8 2.8 7.9 12 3z" fill={ACCENT} fillOpacity={0.2} />
      <path d="M2.8 12.2l9.2 4.9 9.2-4.9" />
      <path d="M2.8 16.5l9.2 4.9 9.2-4.9" />
    </>
  ),
  // Gauge dial · speedtest
  speedtest: (
    <>
      <path d="M4.3 17a8.2 8.2 0 1 1 15.4 0" />
      <path d="M12 5.98a8.2 8.2 0 0 1 5.27 1.92" stroke={ACCENT} strokeWidth={2.3} />
      <path d="M12 14.2l2.9-4.6" />
      <circle cx="12" cy="14.2" r="1.15" fill={ACCENT} stroke="none" />
    </>
  ),
  // Bar chart · usage analytics
  usage: (
    <>
      <path d="M3.6 20.2h16.8" />
      <rect x="5.5" y="14.6" width="3.6" height="5.6" rx="1.5" />
      <rect x="10.2" y="11.2" width="3.6" height="9" rx="1.5" fill={ACCENT} fillOpacity={0.25} />
      <rect x="14.9" y="8.2" width="3.6" height="12" rx="1.5" />
    </>
  ),
  // Progress ring · quota query
  quota: (
    <>
      <circle cx="12" cy="12" r="8.4" stroke={ACCENT} opacity={0.3} />
      <circle cx="12" cy="12" r="8.4" strokeDasharray="37.5 15.28" transform="rotate(-90 12 12)" />
    </>
  ),
  // Centripetal arrows · token compression
  optimizer: (
    <>
      <path d="M5.7 8.2 10 12l-4.3 3.8" />
      <path d="M18.3 8.2 14 12l4.3 3.8" />
      <rect x="10.5" y="9.5" width="3" height="5" rx="1.5" fill={ACCENT} fillOpacity={0.45} stroke="none" />
    </>
  ),
  // Robot · agent match (distinct from the terminal-window live log)
  agent: (
    <>
      <rect x="4.6" y="8" width="14.8" height="10.6" rx="3.2" fill={ACCENT} fillOpacity={0.2} />
      <circle cx="9.3" cy="13.1" r="1.15" fill={ACCENT} stroke="none" />
      <circle cx="14.7" cy="13.1" r="1.15" fill={ACCENT} stroke="none" />
      <path d="M10.6 16.4h2.8" />
      <path d="M12 8V5.5" />
      <circle cx="12" cy="4.2" r="1.15" fill={ACCENT} stroke="none" />
      <path d="M2.7 12.4v3M21.3 12.4v3" />
    </>
  ),
  // Terminal window with prompt · live log
  livelog: (
    <>
      <rect x="3.4" y="4.4" width="17.2" height="15.2" rx="2.6" />
      <path d="M7.2 9.6l3.4 2.5-3.4 2.5" stroke={ACCENT} strokeWidth={1.8} />
      <path d="M13.4 14.6h3.6" />
    </>
  ),
  // Sliders · settings
  settings: (
    <>
      <path d="M4 6.8h7.7M16.3 6.8H20M4 12h2.9M11.3 12H20M4 17.2h8.4M17.8 17.2H20" />
      <circle cx="14" cy="6.8" r="2.1" fill={ACCENT} stroke="none" />
      <circle cx="9.2" cy="12" r="2.1" fill={ACCENT} stroke="none" />
      <circle cx="15.3" cy="17.2" r="2.1" fill={ACCENT} stroke="none" />
    </>
  ),
};

export default function NavIcon({
  name,
  size = 18,
  className,
}: {
  name: NavIconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {NAV_GLYPHS[name]}
    </svg>
  );
}
