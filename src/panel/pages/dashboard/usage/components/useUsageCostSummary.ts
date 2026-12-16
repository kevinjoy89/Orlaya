import { useEffect, useState } from "react";
import type { UsageCostSummary } from "@/shared/utils/usageMoney";

/**
 * Fetch usage cost summary for the active source and period without leaking stale scope data
 *
 * @param {"gateway" | "local"} source Data source identifier
 * @param {string} period Selected period key
 * @param {number} refreshKey External refresh counter
 * @returns {UsageCostSummary | null} Matching scoped summary or null while another scope loads
 */
export function useUsageCostSummary(source: "gateway" | "local", period: string, refreshKey: number) {
  const scope = `${source}:${period}`;
  const [state, setState] = useState<{ scope: string; data: UsageCostSummary | null }>({
    scope,
    data: null,
  });
  const [currencyRevision, setCurrencyRevision] = useState(0);

  useEffect(() => {
    const refreshCurrency = () => setCurrencyRevision((revision) => revision + 1);
    window.addEventListener("orlaya:usage-cost-currency-changed", refreshCurrency);
    return () => window.removeEventListener("orlaya:usage-cost-currency-changed", refreshCurrency);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/usage/costs?source=${source}&period=${encodeURIComponent(period)}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: UsageCostSummary | null) => {
        if (!controller.signal.aborted) setState({ scope, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ scope, data: null });
      });
    return () => controller.abort();
  }, [source, period, scope, refreshKey, currencyRevision]);

  return state.scope === scope ? state.data : null;
}
