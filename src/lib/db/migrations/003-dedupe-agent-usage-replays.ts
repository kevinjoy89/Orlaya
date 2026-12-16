// 本机 Agent 用量事件去重：DSH 的“分叉分支到新对话”会把父会话的完整事件
// 流重放到每个分支，旧采集器未识别没有 parentSession 的匿名 fork，同一笔
// 调用按不同的 sessionId#seq 重复入库。这里按事件内容保留最早的一行，删除
// 其余副本；仅影响 dsh，其他工具的同类事件不动。

/** 迁移所需的最小数据库能力，避免迁移层反向依赖具体 adapter 实现 */
interface MigrationDb {
  exec(sql: string): void;
}

export default {
  version: 3,
  name: "dedupe-agent-usage-replays",
  up(db: MigrationDb) {
    db.exec(`
      DELETE FROM agent_usage_events
      WHERE tool = 'dsh'
        AND id IN (
          SELECT id FROM (
            SELECT id,
                   ROW_NUMBER() OVER (
                     PARTITION BY tool, timestamp, model, projectPath,
                                  inputTokens, outputTokens, cacheCreationTokens,
                                  cacheReadTokens, thinkingTokens
                     ORDER BY id
                   ) AS rn
            FROM agent_usage_events
            WHERE tool = 'dsh'
          )
          WHERE rn > 1
        );
    `);
  },
};
