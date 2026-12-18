// Overview top-three model ranking.
//
// The overview reuses the same sanitized aggregate as the usage page, so the
// three headline models always agree with the usage ranking under the same
// source and period.
import { formatCompactNumber } from "@/shared/utils/formatCompactNumber";
import type { QuickPanelLocale } from "../strings";
import type { UsageRankingRow } from "./usageModel";
import { usageText } from "./usageStrings";

export interface UsageTopModelsProps {
  locale: QuickPanelLocale;
  /** Model rows in server order; only the first three are rendered */
  rows: UsageRankingRow[];
  onOpenUsage?: () => void;
}

/**
 * Render at most three models by token usage for the overview.
 *
 * @param props Locale, model rows and the usage page handoff
 * @return The top-model list, or an empty string when there is no row
 */
export function UsageTopModels({ locale, rows, onOpenUsage }: UsageTopModelsProps) {
  const top = rows.slice(0, 3);
  if (top.length === 0) return null;
  const total = top.reduce((sum, row) => sum + row.tokens, 0);
  return (
    <section className="qp-top-models" data-testid="qp-overview-top-models">
      <div className="qp-top-models-head">
        <h3 className="qp-top-models-title">{usageText(locale, "topModelsTitle")}</h3>
        <button
          type="button"
          className="qp-link qp-top-models-all"
          data-testid="qp-overview-top-models-usage"
          onClick={() => onOpenUsage?.()}
        >
          {usageText(locale, "viewAll")} ›
        </button>
      </div>
      <div className="qp-ranks">
        {top.map((row, index) => (
          <div className="qp-rank" key={row.key} data-top-model={row.key}>
            <span className="qp-rank-name" title={row.label}>
              <i className="qp-rank-dot" data-rank={index} aria-hidden="true" />
              {row.label}
            </span>
            <span className="qp-rank-bar" aria-hidden="true">
              <i style={{ width: `${total > 0 ? Math.round((row.tokens / total) * 100) : 0}%` }} />
            </span>
            <b>{formatCompactNumber(row.tokens)}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

export default UsageTopModels;
