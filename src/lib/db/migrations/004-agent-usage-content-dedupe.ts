// 本机 Agent 用量事件的内容指纹去重
//
// 背景：dedupeKey 由各适配器自行构造（多为 `sessionId#seq` 或 `sessionId#messageId`），
// 它只能拦住「同一会话内同一条记录」的重复上报，拦不住「同一条计费调用被复制到
// 另一个会话」的情况：
//   - dsh 的 `Session.fork` 会产生没有 parentSession 的匿名分支，分支流按字节重放
//     父会话的历史事件；旧逻辑为「宁可少计也不重复计」直接跳过继承段，改为照常
//     入库后需要内容指纹兜底
//   - pi 的 fork 文件放在父会话目录下的 forks/ 里，同样重放父历史，但里面还混着
//     分支自己新增的真实调用（实测 10~25 条/文件），所以不能整目录排除
//
// 做法：给每条事件算一个内容指纹（工具 + 时间 + 模型 + 项目 + 五个 token 列），
// 建唯一索引。同一笔调用无论被复制到几个会话，指纹都相同，第二次起被索引拒绝。
//
// 已知边界：父流被删除后，重放段是唯一存世的副本，内容指纹无法判断它是否曾经
// 在父流里计过费——此时会照常计费（宁可重复也不漏计，与旧取舍相反）。
export default {
  version: 4,
  name: "agent-usage-content-dedupe",
  up(db: { exec(sql: string): void; all(sql: string): Array<{ name?: string }> }) {
    // 重跑保护：若崩溃发生在「已建列」与「已盖版本号」之间，重启会从更旧的
    // 版本号重新执行本条迁移，直接 ADD COLUMN 会报 duplicate column name
    const hasContentKey = db
      .all("PRAGMA table_info(agent_usage_events)")
      .some((column) => column.name === "contentKey");
    if (!hasContentKey) {
      db.exec(`
        ALTER TABLE agent_usage_events ADD COLUMN contentKey TEXT;
      `);
    }

    // 回填：先给历史行算指纹，再按指纹保留最早的一行删除其余副本。
    // 用 SQL 表达式而不是 JS 逐行计算，避免十万级事件一次性读进内存。
    // 表达式必须与 agentUsageRepo.js 的 contentKeyOf() 逐段一致，否则历史行
    // 与新行算出的指纹不同，唯一索引拦不住跨批次的重复。
    db.exec(`
      UPDATE agent_usage_events
      SET contentKey = tool || '|' || timestamp || '|' || COALESCE(model, '') || '|' ||
                       COALESCE(projectPath, '') || '|' ||
                       COALESCE(inputTokens, 0) || '|' || COALESCE(outputTokens, 0) || '|' ||
                       COALESCE(cacheCreationTokens, 0) || '|' || COALESCE(cacheReadTokens, 0) || '|' ||
                       COALESCE(thinkingTokens, 0);
    `);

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

    // 唯一索引让 ingest 的 INSERT 天然幂等：同指纹的第二次写入被 SQLite 拒绝，
    // 由调用方计入 deduped。索引建在回填之后，避免回填期间唯一性冲突。
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_aue_content ON agent_usage_events(contentKey);
    `);
  },
};
