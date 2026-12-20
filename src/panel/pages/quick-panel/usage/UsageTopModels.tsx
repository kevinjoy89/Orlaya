// Keep the server ordering and use every model in the share calculation
// so the overview matches the token ranking on the usage tab
import { formatCompactNumber } from "@/shared/utils/formatCompactNumber";
import type { QuickPanelLocale } from "../strings";
import type { UsageRankingRow } from "./usageModel";
import { rankingShare } from "./usageRanking";
import { usageText } from "./usageStrings";

export interface UsageTopModelsProps {
  locale: QuickPanelLocale;
  /** All model rows in descending token order */
  rows: UsageRankingRow[];
}

/**
 * Render the complete overview model ranking
 *
 * @param props Locale and model rows
 * @return The ranking or null when there are no models
 */
export function UsageTopModels({ locale, rows }: UsageTopModelsProps) {
  if (rows.length === 0) return null;
  const shares = rankingShare(rows, "tokens");
  return (
    <section className="qp-top-models" data-testid="qp-overview-top-models">
      <div className="qp-top-models-head">
        <h3 className="qp-top-models-title">{usageText(locale, "topModelsTitle")}</h3>
        <span className="qp-top-models-count">{rows.length}</span>
      </div>
      <div className="qp-ranks">
        {rows.map((row, index) => (
          <div className="qp-rank" key={row.key} data-top-model={row.key}>
            <span className="qp-rank-name" title={row.label}>
              <i className="qp-rank-dot" data-rank={index % 4} aria-hidden="true" />
              <span className="qp-model-label">{row.label}</span>
            </span>
            <span className="qp-rank-bar" aria-hidden="true">
              <i style={{ width: `${Math.round((shares[index] ?? 0) * 100)}%` }} />
            </span>
            <b>{formatCompactNumber(row.tokens)}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

export default UsageTopModels;
