import { setImmediate } from "node:timers/promises";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { toPricingTokens } from "./agentUsageRepo.js";
import { makeUsageCostSnapshot, type UsageCostSnapshot } from "./usageCostSnapshot.js";
import type { UsagePricingSnapshot } from "engine/providers/pricing.js";

type PricingTokens = Parameters<typeof makeUsageCostSnapshot>[1]["tokens"];

type EventRow = {
  id: number;
  timestamp: string;
  model: string | null;
  costSnapshot: string | null;
};

type GatewayRow = EventRow & { provider: string | null; tokens: string | null; promptTokens: number; completionTokens: number };
type LocalRow = EventRow & {
  inputTokens: number; outputTokens: number; cacheCreationTokens: number; cacheReadTokens: number; thinkingTokens: number;
};

const BATCH_SIZE = 200;
const validCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function gatewayTokens(row: GatewayRow): PricingTokens | null {
  const saved: PricingTokens | null = parseJson(row.tokens);
  const prompt = saved?.prompt_tokens ?? saved?.input_tokens;
  const completion = saved?.completion_tokens ?? saved?.output_tokens;
  if (validCount(prompt) && validCount(completion)) return saved;
  if (!validCount(row.promptTokens) || !validCount(row.completionTokens) ||
    (row.promptTokens === 0 && row.completionTokens === 0)) return null;
  return { ...saved, prompt_tokens: row.promptTokens, completion_tokens: row.completionTokens };
}

function localTokens(row: LocalRow): PricingTokens | null {
  const counts = [row.inputTokens, row.outputTokens, row.cacheCreationTokens, row.cacheReadTokens, row.thinkingTokens];
  // Importers historically stored missing counts as zero, making all-zero rows inconclusive
  if (!counts.every(validCount) || !counts.some((count) => count > 0)) return null;
  return toPricingTokens(row);
}

const sources = {
  usageHistory: {
    columns: "provider, tokens, promptTokens, completionTokens",
    input: (row: GatewayRow) => ({ provider: row.provider, tokens: gatewayTokens(row) }),
  },
  agent_usage_events: {
    columns: "inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, thinkingTokens",
    input: (row: LocalRow) => ({ provider: null, tokens: localTokens(row) }),
  },
};

export async function backfillUsageReferenceCosts(snapshot: UsagePricingSnapshot): Promise<void> {
  const db = await getAdapter();
  const start = snapshot.date;
  const end = new Date(Date.parse(start) + 86_400_000).toISOString().slice(0, 10);
  const catalog = { latest: null, byDate: { [start]: snapshot } };
  for (const [table, source] of Object.entries(sources)) {
    let timestamp = start;
    let id = 0;
    while (true) {
      const rows = db.all(
        `SELECT id, timestamp, model, costSnapshot, ${source.columns}
         FROM ${table}
         WHERE timestamp >= ? AND timestamp < ? AND (timestamp, id) > (?, ?) AND model <> ''
           AND CASE WHEN json_valid(costSnapshot) THEN json_extract(costSnapshot, '$.reference') IS NULL
                    ELSE costSnapshot IS NULL END
         ORDER BY timestamp, id LIMIT ?`,
        [start, end, timestamp, id, BATCH_SIZE],
      ) as (GatewayRow & LocalRow)[];
      const updates: [string, number, string | null][] = [];
      for (const row of rows) {
        const saved: UsageCostSnapshot | null = parseJson(row.costSnapshot);
        if (row.costSnapshot !== null && (!saved || typeof saved !== "object" || Array.isArray(saved))) continue;
        const { provider, tokens } = source.input(row);
        if (!tokens || !row.model) continue;
        const { reference, day } = makeUsageCostSnapshot(catalog, {
          provider, model: row.model, timestamp: row.timestamp, allowChannel: false, tokens,
        });
        if (!reference) continue;
        const costSnapshot: UsageCostSnapshot = saved ? { day, ...saved, reference } : { day, reference, channel: null, legacy: true };
        updates.push([stringifyJson(costSnapshot), row.id, row.costSnapshot]);
      }
      if (updates.length) {
        db.transaction(() => {
          for (const update of updates) {
            db.run(`UPDATE ${table} SET costSnapshot = ? WHERE id = ? AND costSnapshot IS ?`, update);
          }
        });
      }
      if (rows.length < BATCH_SIZE) break;
      ({ timestamp, id } = rows[rows.length - 1]);
      await setImmediate();
    }
  }
}
