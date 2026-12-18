import { describe, it, expect } from "vitest";
import {
  normalizeReportedHeight,
  shouldReportHeight,
} from "@/panel/pages/quick-panel/contentHeight";

describe("content height reporting", () => {
  it("rounds positive logical heights and clamps unreasonable values", () => {
    expect(normalizeReportedHeight(320.1)).toBe(321);
    expect(normalizeReportedHeight(680)).toBe(680);
    expect(normalizeReportedHeight(99999)).toBe(4096);
    expect(normalizeReportedHeight(-5)).toBe(0);
    expect(normalizeReportedHeight(Number.NaN)).toBe(0);
    expect(normalizeReportedHeight(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("only reports when the first height arrives or it changes by a pixel", () => {
    expect(shouldReportHeight(null, 320)).toBe(true);
    expect(shouldReportHeight(320, 320)).toBe(false);
    expect(shouldReportHeight(320, 321)).toBe(true);
    expect(shouldReportHeight(320, 319)).toBe(true);
    expect(shouldReportHeight(320, 0)).toBe(false);
    expect(shouldReportHeight(null, 0)).toBe(false);
  });
});
