// Shim → re-export from new SQLite-based DB layer (src/lib/db/)
export {
  statsEmitter, trackPendingRequest, getActiveRequests,
  saveRequestUsage, getUsageHistory, getUsageStats, getTraySummary, getChartData,
  appendRequestLog, getRecentLogs,
  saveRequestDetail, getRequestDetails, getRequestDetailById,
  ingestAgentUsageEvents, getAgentUsageSummary, getAgentTraySummary, getAgentUsageEvents,
  countAgentUsageEvents, pruneAgentUsageEvents, RETENTION_DAYS,
} from "@/lib/db/index.js";
