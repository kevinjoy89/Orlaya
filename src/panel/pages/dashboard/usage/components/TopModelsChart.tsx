import { useState, useMemo } from "react";
import { translate } from "@/i18n/runtime";
import { formatCompactNumber } from "@/shared/utils";

// 与设计稿 proposal-a 一致的条形渐变色板
const COLORS = ["#0d9488", "#6366f1", "#14b8a6", "#f59e0b", "#8b5cf6", "#06b6d4"];

/** 模型排行数据条目 */
interface TopModelChartItem {
  fullName: string;
  name: string;
  tokens: number;
  requests: number;
}

/** Top Models 图表入参 */
interface TopModelsChartProps {
  /** 按模型聚合的用量数据 */
  byModel?: Record<string, any> | null;
}

export default function TopModelsChart({ byModel }: TopModelsChartProps) {
  const [viewMode, setViewMode] = useState<string>("tokens");

  const chartData = useMemo<TopModelChartItem[]>(() => {
    if (!byModel) return [];
    const models = new Map<string, TopModelChartItem>();
    Object.values(byModel).forEach((data: any) => {
      const raw = data.rawModel || "Unknown";
      const model = models.get(raw) ?? { fullName: raw, name: raw, tokens: 0, requests: 0 };
      model.tokens += (data.promptTokens || 0) + (data.completionTokens || 0);
      model.requests += data.requests || 0;
      models.set(raw, model);
    });
    return Array.from(models.values())
      .filter((d) => d[viewMode] > 0)
      .sort((a, b) => b[viewMode] - a[viewMode])
      .slice(0, 5);
  }, [byModel, viewMode]);

  const fmt: (value: any) => string = viewMode === "tokens" ? formatCompactNumber : String;
  const max = Math.max(...chartData.map((d) => d[viewMode]), 1);

  return (
    <div className="uc-card uc-chart-card">
      <div className="uc-chart-head">
        <span className="uc-sec-title" style={{ marginBottom: 0 }}>
          <span className="material-symbols-outlined">psychology</span>
          {translate("Top Models")}
        </span>
        <div className="uc-seg">
          <button
            onClick={() => setViewMode("tokens")}
            className={viewMode === "tokens" ? "is-active" : ""}
          >
            {translate("Tokens")}
          </button>
          <button
            onClick={() => setViewMode("requests")}
            className={viewMode === "requests" ? "is-active" : ""}
          >
            {translate("Requests")}
          </button>
        </div>
      </div>

      {!chartData.length ? (
        <div className="uc-empty" style={{ padding: "44px 0" }}>
          {translate("No model usage yet")}
        </div>
      ) : (
        <div className="flex flex-col pt-1">
          {chartData.map((d, i) => {
            const color = COLORS[i % COLORS.length];
            return (
              <div key={d.fullName} className="uc-hbar-row">
                <div className="uc-hbar-label" title={d.fullName}>
                  {d.name}
                </div>
                <div className="uc-hbar-track">
                  <div
                    className="uc-hbar-fill"
                    style={{
                      width: `${((d[viewMode] || 0) / max) * 100}%`,
                      background: `linear-gradient(90deg, ${color}cc, ${color})`,
                    }}
                  />
                </div>
                <div className="uc-hbar-val uc-num">
                  {fmt(d[viewMode])}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}