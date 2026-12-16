import type { UsageCostGroup } from "@/shared/utils/usageMoney";
import { getUsageCostSummary } from "@/lib/db/repos/usageCostsRepo.js";
import { resolveWindowFromParams, USAGE_PERIODS, type UsagePeriod } from "@/lib/usagePeriod";
import { getProviderNameMap } from "@/lib/usageProviders";
import { jsonResponse } from "@/server/response";

export async function GET(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const source = searchParams.get("source") ?? "gateway";
  const period = searchParams.get("period") ?? "day";
  if ((source !== "gateway" && source !== "local") || !USAGE_PERIODS.includes(period as UsagePeriod)) {
    return jsonResponse({ error: "Invalid usage source or period" }, { status: 400 });
  }
  try {
    const window = await resolveWindowFromParams(new URLSearchParams({ period }));
    const [summary, providerNames] = await Promise.all([
      getUsageCostSummary(source, { ...window, bucketKind: period === "day" ? "hour" : "day" }),
      getProviderNameMap(),
    ]);
    const providerLabel = <T extends { key: string; label: string }>(row: T) => ({
      ...row, label: Object.hasOwn(providerNames, row.key) ? providerNames[row.key] : row.label,
    });
    const withDetails = (rows: UsageCostGroup[]) => rows.map((row) => ({
      ...row, providers: row.providers?.map(providerLabel),
      items: row.items?.map((item) => ({ ...item,
        providerLabel: item.provider && Object.hasOwn(providerNames, item.provider) ? providerNames[item.provider] : item.provider,
      })),
    }));
    return jsonResponse({
      ...summary, byModel: withDetails(summary.byModel), byProvider: summary.byProvider.map(providerLabel),
      byAccount: withDetails(summary.byAccount), byApiKey: withDetails(summary.byApiKey), byEndpoint: withDetails(summary.byEndpoint),
    });
  } catch (error) {
    console.error("[API] Failed to load usage costs:", error);
    return jsonResponse({ error: "Failed to load usage costs" }, { status: 500 });
  }
}
