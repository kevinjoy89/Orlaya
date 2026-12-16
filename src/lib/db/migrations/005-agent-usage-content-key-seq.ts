// 本机 Agent 用量事件的内容指纹 v2：把 dedupeKey 的序号段纳入指纹
//
// 背景：v1 指纹（migration 004）= 工具 + 时间 + 模型 + 项目 + 五个 token 列。
// 同一秒、同模型、同项目、token 数相同的两次**真实独立调用**因此会撞指纹，
// 第二次被唯一索引判成重放丢掉；部分源只提供秒级时间戳，撞上的概率不低。
//
// 做法：把 `sessionId#seq` 的 seq 段插进指纹。fork 重放会保留同一个 seq，所以
// 重放检测不受影响；同会话的不同调用 seq 不同，误杀随之消失。sessionId 本身
// 不能进指纹——重放恰恰会换会话 id。
//
// 顺序很关键：先 DROP 唯一索引，再重算（否则重算会撞唯一约束），然后清理重复，
// 最后重建索引。
export default {
  version: 5,
  name: "agent-usage-content-key-seq",
  up(db: { exec(sql: string): void; all(sql: string): Array<{ name?: string }> }) {
    const hasContentKey = db
      .all("PRAGMA table_info(agent_usage_events)")
      .some((column) => column.name === "contentKey");
    if (!hasContentKey) {
      // 理论上 004 已经建过；防御性地补齐，避免迁移顺序被人为跳过时崩掉
      db.exec("ALTER TABLE agent_usage_events ADD COLUMN contentKey TEXT;");
    }

    db.exec("DROP INDEX IF EXISTS idx_aue_content;");

    // 表达式必须与 agentUsageRepo.js 的 contentKeyOf()（含 contentSeq）逐段一致
    db.exec(`
      UPDATE agent_usage_events
      SET contentKey = tool || '|' || timestamp || '|' || COALESCE(model, '') || '|' ||
                       COALESCE(projectPath, '') || '|' ||
                       CASE WHEN instr(dedupeKey, '#') > 0
                            THEN substr(dedupeKey, instr(dedupeKey, '#') + 1)
                            ELSE '' END || '|' ||
                       COALESCE(inputTokens, 0) || '|' || COALESCE(outputTokens, 0) || '|' ||
                       COALESCE(cacheCreationTokens, 0) || '|' || COALESCE(cacheReadTokens, 0) || '|' ||
                       COALESCE(thinkingTokens, 0);
    `);

    // 新指纹更细：只有真正的重放才会在新指纹下相同
    db.exec(`
      DELETE FROM agent_usage_events
      WHERE id IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY contentKey ORDER BY id) AS rn
          FROM agent_usage_events
        )
        WHERE rn > 1
      );
    `);

    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_aue_content ON agent_usage_events(contentKey);
    `);
  },
};
