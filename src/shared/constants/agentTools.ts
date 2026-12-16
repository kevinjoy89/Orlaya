// Display metadata for local Agent tools. Tool IDs are storage and ingestion keys.

/** 单个工具的展示元数据 */
export interface AgentToolMeta {
  /** 人类可读名称 */
  name: string;
  /** public/ 下的图标路径；null 表示无随包图标，由调用方回退 */
  icon: string | null;
}

/** 工具 id → 展示元数据 */
export const AGENT_TOOLS: Record<string, AgentToolMeta> = {
  agnes: { name: "AgnesCode", icon: "/tools/agnes.png" },
  antigravity: { name: "Antigravity", icon: "/tools/antigravity.png" },
  antigravity_ide: { name: "Antigravity IDE", icon: "/tools/antigravity_ide.png" },
  atomcode: { name: "AtomCode", icon: "/tools/atomcode.png" },
  catpaw: { name: "妙手", icon: "/tools/catpaw.png" },
  claude: { name: "Claude Code", icon: "/tools/claude.png" },
  cline: { name: "Cline", icon: "/tools/cline.png" },
  codebuddy: { name: "CodeBuddy", icon: "/tools/codebuddy.png" },
  codely: { name: "Codely", icon: "/tools/codely.png" },
  codex: { name: "Codex", icon: "/tools/codex.png" },
  cola: { name: "Cola", icon: "/tools/cola.png" },
  copilot: { name: "GitHub Copilot", icon: null },
  crow5: { name: "Crow5", icon: "/tools/crow5.png" },
  dsh: { name: "DeepSeek Harness", icon: "/tools/dsh.png" },
  funide: { name: "FunIDE", icon: "/tools/funide.png" },
  gemini: { name: "Gemini CLI", icon: null },
  hermes: { name: "Hermes", icon: "/tools/hermes.png" },
  joycode: { name: "JoyCode", icon: "/tools/joycode.png" },
  kimicode: { name: "Kimi Code", icon: "/tools/kimicode.png" },
  minimaxcode: { name: "MiniMax Code", icon: "/tools/minimaxcode.png" },
  // 无随包图标：仍给展示名，图标回退字母块
  mimocode: { name: "Mimocode", icon: null },
  omp: { name: "Oh My Pi", icon: "/tools/omp.png" },
  opencode: { name: "OpenCode", icon: "/tools/opencode.png" },
  opendesign: { name: "Open Design", icon: "/tools/opendesign.png" },
  pi: { name: "Pi", icon: "/tools/pi.png" },
  qoder: { name: "Qoder", icon: "/tools/qoder.png" },
  qoder_cn: { name: "Qoder CN", icon: "/tools/qoder.png" },
  trae: { name: "Trae", icon: "/tools/trae.png" },
  trae_cn: { name: "Trae CN", icon: "/tools/trae_cn.png" },
  workbuddy: { name: "WorkBuddy AI", icon: "/tools/workbuddy.png" },
  // 国际版与国内版同源不同 id，图标共用同一张
  workbuddy_cn: { name: "WorkBuddy", icon: "/tools/workbuddy.png" },
  zcode: { name: "ZCode", icon: "/tools/zcode.png" },
};

/**
 * 取工具的展示名
 * @param id 事件表里的 tool id
 * @returns 展示名；未收录时原样返回 id（空值返回破折号）
 */
export function agentToolName(id: string | null | undefined): string {
  if (!id) return "—";
  return AGENT_TOOLS[id]?.name || id;
}

/**
 * 取工具的图标路径
 * @param id 事件表里的 tool id
 * @returns public/ 下的图标路径；未收录或无图标时返回 null，由调用方回退
 */
export function agentToolIcon(id: string | null | undefined): string | null {
  if (!id) return null;
  return AGENT_TOOLS[id]?.icon || null;
}
