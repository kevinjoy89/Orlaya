// Shared number formatting for the quick panel.

/**
 * Format a number with en-US grouping.
 *
 * Titles and exact figures use this form while the visible headline stays
 * compact, so both representations always describe the same value.
 *
 * @param value Number to format
 * @return Grouped decimal string
 */
export function formatExact(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}
