// Window frame contract: the native window is a transparent frame around the
// 420x680 card, and the page paints the card shadow into the inset between the
// two. These assertions keep the stylesheet and the Rust geometry in step, so a
// change on one side cannot silently clip the shadow or shrink the card.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_REPORTED_HEIGHT,
  measurePanelHeight,
  normalizeReportedHeight,
  shouldReportHeight,
} from "@/panel/pages/quick-panel/contentHeight";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

const css = read("src/panel/pages/quick-panel/quick-panel.css");
const placement = read("desktop-tauri/src-tauri/src/shell/quick_panel_placement.rs");
const shell = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");

/** Body of the first rule declared for one selector. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[1];
}

/** Every declaration of one CSS property in the stylesheet. */
function declarations(property: string): string[] {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...css.matchAll(new RegExp(`${escaped}\\s*:\\s*([^;}]+)[;}]`, "g"))].map((m) =>
    m[1].trim(),
  );
}

/** Numeric constant of the Rust geometry module. */
function rustConstant(name: string, source = placement): number {
  const match = source.match(new RegExp(`${name}\\s*:\\s*f64\\s*=\\s*([0-9.]+)`));
  if (!match) throw new Error(`no Rust constant ${name}`);
  return Number(match[1]);
}

interface ShadowReach {
  top: number;
  bottom: number;
  side: number;
}

/**
 * How far a CSS box-shadow reaches past each edge of its box, in pixels
 *
 * A shadow layer is `offset-x offset-y blur [spread] color`. The spec blurs the
 * shadow with a Gaussian whose standard deviation is half the blur radius, so
 * the visible tail is about the blur radius itself; spread grows the shadow box
 * first, and a horizontal offset shifts the whole reach sideways.
 *
 * @param value Declared box-shadow value, possibly several comma separated layers
 * @return Largest reach past the top, bottom and side edges
 */
function shadowReach(value: string): ShadowReach {
  // A zero offset may be written without a unit, so only the later numbers
  // require `px`; that also keeps rgba(...) colour stops out of the match.
  const layer =
    /(-?\d+(?:\.\d+)?)(?:px)?\s+(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px(?:\s+(-?\d+(?:\.\d+)?)px)?/g;
  const reaches = [...value.matchAll(layer)].map((match) => {
    const offsetX = Number(match[1]);
    const offsetY = Number(match[2]);
    const blur = Number(match[3]);
    const spread = match[4] === undefined ? 0 : Number(match[4]);
    return {
      top: blur + spread - offsetY,
      bottom: blur + spread + offsetY,
      side: blur + spread + Math.abs(offsetX),
    };
  });
  if (reaches.length === 0) throw new Error(`no shadow layer in ${value}`);
  return {
    top: Math.max(...reaches.map((reach) => reach.top)),
    bottom: Math.max(...reaches.map((reach) => reach.bottom)),
    side: Math.max(...reaches.map((reach) => reach.side)),
  };
}

/** The inset the page leaves between the window edge and the card. */
function pageInset(): number {
  const match = css.match(/--qp-shadow-inset:\s*(\d+(?:\.\d+)?)px/);
  if (!match) throw new Error("the page declares no shadow inset");
  return Number(match[1]);
}

interface FakePanel {
  element: HTMLElement;
  classes: Set<string>;
}

/**
 * Minimal panel element for the measurement seam: classList plus a layout box
 *
 * @param height Border-box height the layout would report
 * @return Fake element and the class set it was probed with
 */
function fakePanel(height: number): FakePanel {
  const classes = new Set<string>();
  const element = {
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
    },
    getBoundingClientRect: () => ({ height }),
  };
  return { element: element as unknown as HTMLElement, classes };
}

describe("quick panel window frame", () => {
  it("leaves the window surface transparent instead of painting a white card background", () => {
    expect(rule("body.qp-body")).toMatch(/background:\s*transparent/);
    expect(rule("html.dark body.qp-body")).toMatch(/background:\s*transparent/);
    expect(declarations("background").some((value) => value === "#ffffff")).toBe(false);
    expect(declarations("background").some((value) => value === "#262626")).toBe(false);
  });

  it("keeps the card rounded, bordered and shadowed inside the transparent frame", () => {
    const card = rule(".quick-panel");
    expect(card).toMatch(/border:\s*1px solid var\(--qp-border\)/);
    expect(card).toMatch(/border-radius:\s*18px/);
    expect(card).toMatch(/box-shadow:/);
    expect(card).toMatch(/box-sizing:\s*border-box/);
    expect(rule("body.qp-body")).toMatch(/padding:\s*var\(--qp-shadow-inset\)/);
    expect(rule("body.qp-body")).toMatch(/box-sizing:\s*border-box/);
  });

  it("keeps every inner corner radius at its existing size", () => {
    expect(rule(".qp-status")).toMatch(/border-radius:\s*14px/);
    expect(rule(".qp-nav")).toMatch(/border-radius:\s*10px/);
    expect(rule(".qp-periods")).toMatch(/border-radius:\s*9px/);
    expect(rule(".qp-primary")).toMatch(/border-radius:\s*8px/);
    expect(rule(".qp-menu")).toMatch(/border-radius:\s*10px/);
    expect(declarations("border-radius").filter((value) => value === "18px")).toHaveLength(1);
  });

  it("reserves enough inset for every shadow layer to fade out", () => {
    const inset = pageInset();
    expect(inset).toBeGreaterThan(0);
    // Only the card shadow reaches the window edge; shadows of controls inside
    // the card are clipped by the card itself and do not need the inset.
    for (const selector of [".quick-panel", "html.dark .quick-panel"]) {
      const value = rule(selector).match(/box-shadow:\s*([^;]+);/);
      expect(value, `${selector} declares no card shadow`).not.toBeNull();
      const reach = shadowReach(value![1]);
      expect(reach.side).toBeLessThanOrEqual(inset);
      expect(reach.top).toBeLessThanOrEqual(inset);
      expect(reach.bottom).toBeLessThanOrEqual(inset);
    }
  });

  it("keeps the page inset equal to the native shadow margin", () => {
    expect(pageInset()).toBe(rustConstant("PANEL_SHADOW_MARGIN"));
    expect(rustConstant("PANEL_WIDTH")).toBe(420);
    expect(rustConstant("PANEL_MAX_HEIGHT")).toBe(680);
  });

  it("builds a transparent native window one inset larger than the card", () => {
    expect(shell).toMatch(/transparent:\s*true/);
    expect(shell).toContain(".transparent(spec.transparent)");
    expect(shell).toMatch(/content_width:\s*placement::PANEL_WIDTH/);
    expect(shell).toMatch(/shadow_margin:\s*placement::PANEL_SHADOW_MARGIN/);
    // The window size comes from the same helpers the placement uses, so the
    // builder and the runtime layout cannot disagree about the inset.
    expect(shell).toContain("width: placement::window_width()");
    expect(shell).toContain("max_height: placement::window_max_height()");
  });

  it("gates the Windows transparent-window flag and drops the native shadow", () => {
    // A transparent window on Windows keeps an opaque redirect surface until
    // the webview paints, which flashes white; the call is platform gated so
    // every other target keeps its normal surface.
    expect(shell).toMatch(
      /#\[cfg\(windows\)\]\s*\n\s*let builder = builder\.no_redirection_bitmap\(/,
    );
    // The page paints the card shadow inside the transparent inset, so a native
    // window shadow would draw a second one outside it.
    expect(shell).toContain(".shadow(flags.native_shadow)");
    expect(shell).toMatch(/native_shadow:\s*false/);
  });

  it("expresses the card-to-edge gap with the shadow margin only", () => {
    // Placement clamps the whole window into the work area, never the card, so
    // the card's minimum gap to a work-area edge is the shadow inset. A smaller
    // card-only margin would be dead: the clamp always adds the inset back.
    expect(placement).not.toMatch(/WORK_AREA_MARGIN/);
    expect(placement).toMatch(/pub const PANEL_SHADOW_MARGIN: f64 = 24\.0;/);
    // The shell selftest reads the shared card cap instead of restating it.
    expect(shell).toContain("placement::max_content_height(");
    expect(shell).toContain("placement::window_height_for_content(");
  });

  it("reports the card height, which the shell grows by the inset", () => {
    const panel = fakePanel(643.2);
    expect(measurePanelHeight(panel.element)).toBe(644);
    expect(panel.classes.has("qp-measuring")).toBe(false);

    const seen: string[] = [];
    const observing = {
      classList: {
        add: (name: string) => seen.push(`+${name}`),
        remove: (name: string) => seen.push(`-${name}`),
      },
      getBoundingClientRect: () => ({ height: 320 }),
    };
    expect(measurePanelHeight(observing as unknown as HTMLElement)).toBe(320);
    expect(seen).toEqual(["+qp-measuring", "-qp-measuring"]);
  });

  it("still normalizes and de-duplicates the reported content height", () => {
    expect(normalizeReportedHeight(0)).toBe(0);
    expect(normalizeReportedHeight(Number.NaN)).toBe(0);
    expect(normalizeReportedHeight(480.4)).toBe(481);
    expect(normalizeReportedHeight(MAX_REPORTED_HEIGHT * 2)).toBe(MAX_REPORTED_HEIGHT);
    expect(shouldReportHeight(null, 481)).toBe(true);
    expect(shouldReportHeight(481, 481)).toBe(false);
    expect(shouldReportHeight(481, 482)).toBe(true);
    expect(shouldReportHeight(481, 0)).toBe(false);
  });
});
