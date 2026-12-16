// Snapshot assertions for the dynamic translation rules added in the full
// i18n audit (translateDynamicPatterns rules 51+ and the extended 4.05/37).
// Dictionary exact-matches are guarded by the per-module tests; this file
// pins the rendered output of the regex templates so regressions fail loudly.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll } from "vitest";
import { translateDynamicPatterns, injectTranslationMapForTests } from "../../src/i18n/runtime.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const dicts = Object.fromEntries(
  ["zh-CN", "zh-TW"].map((loc) => [
    loc,
    JSON.parse(readFileSync(join(REPO, "public/i18n/literals", `${loc}.json`), "utf8")),
  ]),
);

beforeAll(() => {
  injectTranslationMapForTests(dicts["zh-CN"]);
});

// inject per-locale so rules resolving captures through translate() hit the
// same map the browser would have loaded
const t = (locale: string, input: string) => {
  injectTranslationMapForTests(dicts[locale]);
  return translateDynamicPatterns(input, locale);
};

const CASES_ZH_CN = [
  // 51. generic
  ["Error: AUTH", "错误：AUTH"],
  ["5m ago", "5 分钟前"],
  ["3h ago", "3 小时前"],
  ["2d ago", "2 天前"],
  ["Account 3fa2b1c4...", "账户 3fa2b1c4..."],
  ["1,000 / mo", "1,000 / 月"],
  // 52. quota reset-credit chain
  ["5 resets left", "剩 5 次重置"],
  ["1 reset left", "剩 1 次重置"],
  ["Weekly reset day: 11/16 14:30", "每周重置日：11/16 14:30"],
  [
    "Use your reset now (3 left, use by 11月15日 下午2:30) · refills session + weekly limits",
    "现在使用重置（剩 3 次，11月15日 下午2:30 前有效） · 重填 会话 + 每周 限额",
  ],
  ["Use one Codex reset credit. Available: 5", "使用 1 次 Codex 重置额度。可用：5"],
  ["No Codex reset credits available", "没有可用的 Codex 重置额度"],
  ["Use one Claude limit reset. 3 available.", "使用 1 次 Claude 限额重置。可用 3 次。"],
  ["session + weekly limits", "会话 + 每周 限额"],
  ["3d 5h", "3天 5小时"],
  ["5h", "5小时"],
  // 53. quota table
  ["1,234 used · Unlimited", "已用 1,234 · 不限量"],
  ["Balance: 95.50 USD", "余额：95.50 USD"],
  ["Balance: 95.50", "余额：95.50"],
  // 54. proxy pools
  ['Delete proxy pool "home"?', "删除代理池 “home”？"],
  ["Delete 3 proxy pool(s)?", "删除 3 个代理池？"],
  ["Activated 3", "已激活 3 个"],
  ["Deactivated 5, failed 1", "已停用 5 个，失败 1 个"],
  ["Deleted 3, 2 bound, 1 failed", "已删除 3 个，2 个仍绑定连接，1 个失败"],
  ["Deleted 3", "已删除 3 个"],
  ["Checking 3/10", "检查中 3/10"],
  // 55. agent usage
  ["Select model for claude-sonnet-4", "为 claude-sonnet-4 选择模型"],
  ["Restart Claude Desktop to apply changes", "重启 Claude Desktop 以应用更改"],
  ['Combo "mycombo" created and added.', "组合 “mycombo” 已创建并添加。"],
  ["Select Explore Model", "选择 Explore 模型"],
  ["Main Model (inherit)", "Main Model（继承主模型）"],
  ["default (provider/model-id)", "默认（provider/model-id）"],
  ["3 installed", "3 个已安装"],
  ["Settings applied to default profile!", "设置已应用到 默认配置！"],
  ['Settings reset for profile "work"!', "已重置 配置 “work” 的设置！"],
  ["Endpoint and API key applied to 3 profile(s).", "端点与 API 密钥已应用到 3 个配置。"],
  ["Select Model for Hermes Agent — Delegation", "为 Hermes Agent 选择模型 — Delegation"],
  ["200K ctx", "200K ctx"], // bare count with no separator stays as-is
  ["https://x · grok-4 · 200K ctx", "https://x · grok-4 · 上下文 200k"],
  ["· 200K ctx", "· 上下文 200K"],
  // 56. combos
  ["Generate Cursor Default", "生成 Cursor Default"],
  ["Delete 3 selected combos? This cannot be undone.", "删除 3 个选中的组合？此操作无法撤销。"],
  ["Delete 1 selected combo? This cannot be undone.", "删除 1 个选中的组合？此操作无法撤销。"],
  ['Delete combo "My Combo"?', '删除组合 "My Combo"？'],
  ["Deleted with 1 failure.", "删除完成，其中 1 个失败。"],
  ["Deleted with 2 failures.", "删除完成，其中 2 个失败。"],
  ["Enable Vision adapter", "启用 Vision 适配器"],
  ["Round-robin Audio adapter", "轮询 Audio 适配器"],
  ["Select my-combo", "选择 my-combo"],
  ["Select combo My Combo", "选择组合 My Combo"],
  // 57. OAuth modal
  ["Windsurf IDE not detected.", "未检测到 Windsurf IDE。"],
  [
    'Install Windsurf IDE to get the token, or use "Sign in with browser".',
    "安装 Windsurf IDE 以获取令牌，或使用“使用浏览器登录”。",
  ],
  ["Failed to start trae callback server", "启动 trae 回调服务失败"],
  // 58. auto-ping schedule
  ["Daily slots (Asia/Shanghai)", "每日时段（Asia/Shanghai）"],
  ["Covers 09:00 – 10:30, then pauses until 09:00 next day.", "覆盖 09:00 – 10:30，然后暂停到次日 09:00。"],
  // 59. usage refresh + counters
  ["Auto-refresh (15s)", "15 秒自动刷新"],
  ["12 tools · 45 models", "12 个工具 · 45 个模型"],
  ["1.2K models", "1.2K 个模型"],
  // 60. speedtest
  ["Speedtest request failed (401): boom", "测速请求失败 (401): boom"],
  ["3 protocols supported", "支持 3 种协议"],
  ["File saved to: ~/Downloads/x.jsonl", "文件已保存至：~/Downloads/x.jsonl"],
  ["Export failed: disk full", "导出失败：disk full"],
  ["Benchmark failed: grok-4", "评测失败：grok-4"],
  ["Setting up GitHub authentication", "正在设置 GitHub 认证"],
  // 61. providers
  ["Choose Grok OAuth or xAI API Key.", "选择 Grok OAuth 或 xAI API Key。"],
  [
    "Add Anthropic-compatible models manually or import them from the /models endpoint.",
    "手动添加 Anthropic 兼容模型，或从 /models 端点导入。",
  ],
  // 62. check-in & HTTP error patterns
  ["already checked in today", "今日已签到"],
  ["HTTP 409: already checked in today", "HTTP 409：今日已签到"],
  ["Check-in failed: network timeout", "签到失败：network timeout"],
  ["XingchiAPI check-in API error (500)", "XingchiAPI 签到 API 错误（500）。"],
  ["XingchiAPI check-in status API error (503)", "XingchiAPI 签到状态 API 错误（503）。"],
  // 63. model card badges & model test status errors
  ["128K out", "输出 128K"],
  ["128,000 max output tokens", "最大输出 128,000 tokens"],
  ["1,100,000 tokens context window", "上下文窗口 1,100,000 tokens"],
  ["Provider status 500: upstream overloaded", "供应商状态 500：upstream overloaded"],
  ["No active credentials for provider: xingchiapi", "该供应商没有可用凭据：xingchiapi"],
  ["HTTP 503: No active credentials for provider: xingchiapi", "HTTP 503：该供应商没有可用凭据：xingchiapi"],
  ["HTTP 200: Provider returned no response output for this model", "HTTP 200：供应商未返回该模型的响应输出"],
];

describe("i18n dynamic rule snapshots (zh-CN)", () => {
  it.each(CASES_ZH_CN)("%s", (input, expected) => {
    expect(t("zh-CN", input)).toBe(expected);
  });

  it("keeps en untouched", () => {
    expect(translateDynamicPatterns("5m ago", "en")).toBe("5m ago");
    expect(translateDynamicPatterns("Error: AUTH", "en")).toBe("Error: AUTH");
  });

  it("renders zh-TW with traditional characters", () => {
    expect(t("zh-TW", "5m ago")).toBe("5 分鐘前");
    expect(t("zh-TW", "Error: AUTH")).toBe("錯誤：AUTH");
    expect(t("zh-TW", "Delete 3 proxy pool(s)?")).toBe("刪除 3 個代理池？");
    expect(t("zh-TW", "128K out")).toBe("輸出 128K");
    expect(t("zh-TW", "HTTP 200: Provider returned no response output for this model")).toBe("HTTP 200：供應商未返回該模型的回應輸出");
  });
});

describe("Antigravity quota labels", () => {
  it("localizes quota windows while preserving the model group", () => {
    expect(t("zh-CN", "Gemini · Five Hour Limit Remaining")).toBe("Gemini · 5 小时剩余配额");
    expect(t("zh-TW", "Claude/GPT · Weekly Limit Remaining")).toBe("Claude/GPT · 每週剩餘配額");
    expect(translateDynamicPatterns("Gemini · Weekly Limit Remaining", "en")).toBe("Gemini · Weekly Limit Remaining");
  });
});
