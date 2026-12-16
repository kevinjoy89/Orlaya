// Pure formatting helpers for the expanded routing trace block.
import { formatCompactNumber } from "@/shared/utils/formatCompactNumber";

/**
 * Format the token count available from the final successful attempt.
 *
 * @param totalTokens Token total reported by the gateway
 * @return The compact token label with the Token unit
 */
export function formatTraceTokens(totalTokens: number): string {
  const safe = Number.isFinite(totalTokens) ? Math.max(0, Math.floor(totalTokens)) : 0;
  return `${formatCompactNumber(safe)} Token`;
}
