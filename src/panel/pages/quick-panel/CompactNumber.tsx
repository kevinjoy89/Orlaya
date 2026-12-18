import { formatCompactNumber, splitCompactNumber } from "@/shared/utils/formatCompactNumber";

export interface CompactNumberProps {
  value: number | string | null | undefined;
}

/**
 * Render a compact number with its K/M/B suffix as a separate element
 *
 * @param props Value to format for a headline figure
 * @return Digits followed by the suffix element when the value has a unit
 */
export function CompactNumber({ value }: CompactNumberProps) {
  const parts = splitCompactNumber(formatCompactNumber(value));
  return (
    <>
      {parts.value}
      {parts.suffix ? <span className="qp-hero-unit">{parts.suffix}</span> : null}
    </>
  );
}
