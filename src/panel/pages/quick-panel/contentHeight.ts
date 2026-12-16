// Content-driven native window height: the page measures its natural layout
// height and reports logical pixels to the shell, which clamps the window to
// the work area and to the 680 logical pixel cap.

/** Largest height the page ever reports, in logical pixels. */
export const MAX_REPORTED_HEIGHT = 4096;

/**
 * Round a measured height up to whole logical pixels and clamp bad values.
 *
 * @param height Measured panel height in CSS pixels
 * @return Positive whole logical pixels, or 0 when the measurement is unusable
 */
export function normalizeReportedHeight(height: number): number {
  if (!Number.isFinite(height) || height <= 0) return 0;
  return Math.min(MAX_REPORTED_HEIGHT, Math.ceil(height));
}

/**
 * Decide whether a new measurement should be sent to the shell.
 *
 * @param previous Last height sent to the shell, or null before the first report
 * @param next Newly normalized logical height
 * @return True for the first valid height or a change of at least one pixel
 */
export function shouldReportHeight(previous: number | null, next: number): boolean {
  if (!Number.isFinite(next) || next <= 0) return false;
  if (previous === null) return true;
  return Math.abs(next - previous) >= 1;
}

/**
 * Measure the natural height of the panel by letting the root grid size to its
 * content for the current synchronous layout pass, then restoring the fill
 * layout before the browser paints.
 *
 * @param panel Root quick panel element
 * @return Normalized natural height in logical pixels
 */
export function measurePanelHeight(panel: HTMLElement): number {
  panel.classList.add("qp-measuring");
  const height = panel.getBoundingClientRect().height;
  panel.classList.remove("qp-measuring");
  return normalizeReportedHeight(height);
}
