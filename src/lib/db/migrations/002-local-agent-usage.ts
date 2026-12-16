// 本机 Agent 用量事件表：壳侧采集器上报的原始事件，经转发对账标注 viaGateway。
// 全部聚合实时 GROUP BY（design D3），不做 rollup 预聚合表；保留期清理见 repo。
export default {
  version: 2,
  name: "local-agent-usage",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dedupeKey TEXT NOT NULL UNIQUE,
        tool TEXT NOT NULL,
        model TEXT,
        timestamp TEXT NOT NULL,
        dateKey TEXT NOT NULL,
        inputTokens INTEGER DEFAULT 0,
        outputTokens INTEGER DEFAULT 0,
        cacheCreationTokens INTEGER DEFAULT 0,
        cacheReadTokens INTEGER DEFAULT 0,
        thinkingTokens INTEGER DEFAULT 0,
        cost REAL DEFAULT 0,
        sessionId TEXT,
        projectPath TEXT,
        viaGateway INTEGER DEFAULT 0,
        matchedUhId INTEGER,
        createdAt TEXT NOT NULL
      );
    `);
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_aue_ts ON agent_usage_events(timestamp DESC)",
    );
    db.exec("CREATE INDEX IF NOT EXISTS idx_aue_tool ON agent_usage_events(tool)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_aue_model ON agent_usage_events(model)");
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_aue_via ON agent_usage_events(viaGateway)",
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_aue_session ON agent_usage_events(sessionId)",
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_aue_project ON agent_usage_events(projectPath)",
    );
    // 对账点查排除已消耗转发记录的子查询依赖
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_aue_matched ON agent_usage_events(matchedUhId)",
    );
  },
};
