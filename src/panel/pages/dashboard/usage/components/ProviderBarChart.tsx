import { useState, useMemo } from "react";
import { getProviderDisplayName } from "@/shared/constants/providers";
import { translate } from "@/i18n/runtime";
import { formatCompactNumber } from "@/shared/utils";

// 与设计稿 proposal-a 一致的条形渐变色板
const COLORS = ["#0d9488", "#6366f1", "#14b8a6", "#f59e0b", "#8b5cf6", "#06b6d4"];

/** 图表数据条目 */
interface ProviderChartItem {
  id: string;
  rawName: any;
  fullName: any;
  displayName: any;
  tokens: number;
  requests: number;
}

/** 按提供商用量条形图入参 */
interface ProviderBarChartProps {
  /** 按提供商聚合的用量数据 */
  byProvider?: Record<string, any> | null;
  /** 自定义提供商节点列表 */
  providerNodes?: any[];
}

export default function ProviderBarChart({
  byProvider,
  providerNodes = [],
}: ProviderBarChartProps) {
  const [viewMode, setViewMode] = useState<string>("tokens");

  const chartData = useMemo<ProviderChartItem[]>(() => {
    if (!byProvider) return [];
    return Object.entries(byProvider)
      .map(([id, data]) => {
        // Connections carry account labels such as "Key 1", so the bar must resolve
        // the provider name from the registry or custom node instead of the connection
        const rawName = getProviderDisplayName(id, [], providerNodes);
        const displayName = translate(rawName);
        return {
          id,
          rawName,
          fullName: displayName,
          displayName,
          tokens: (data.promptTokens || 0) + (data.completionTokens || 0),
          requests: data.requests || 0,
        };
      })
      .filter((d) => d[viewMode] > 0)
      .sort((a, b) => b[viewMode] - a[viewMode])
      .slice(0, 8);
  }, [byProvider, providerNodes, viewMode]);

  const fmt: (value: any) => string = viewMode === "tokens" ? formatCompactNumber : String;
  const max = Math.max(...chartData.map((d) => d[viewMode]), 1);

  return (
    <div className="uc-card uc-chart-card">
      <div className="uc-chart-head">
        <span className="uc-sec-title" style={{ marginBottom: 0 }}>
          <span className="material-symbols-outlined">dns</span>
          {translate("By Provider")}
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
          {translate("No provider usage yet")}
        </div>
      ) : (
        <div className="flex flex-col pt-1">
          {chartData.map((d, i) => {
            const color = COLORS[i % COLORS.length];
            return (
              <div key={d.id} className="uc-hbar-row">
                <div className="uc-hbar-label" title={d.fullName}>
                  {d.displayName}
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