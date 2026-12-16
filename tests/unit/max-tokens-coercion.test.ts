import { describe, it, expect } from "vitest";
import { adjustMaxTokens } from "../../engine/translator/formats/maxTokens.js";
import { DEFAULT_MAX_TOKENS, DEFAULT_MIN_TOKENS } from "../../engine/config/runtimeConfig.js";

// max_tokens 可能以字符串到达（宽松客户端、JSON 经字符串字段往返）。
// 若不做数值化，后续比较全部退化为字符串比较：`"100" < 8000` 为真，
// 于是 100 token 的请求被静默抬到 8000；`"abc"` 则原样发给上游。

describe("adjustMaxTokens coerces max_tokens to a number", () => {
  it("keeps a plain numeric value", () => {
    expect(adjustMaxTokens({ max_tokens: 100 })).toBe(100);
  });

  it("treats a numeric string as the number it spells", () => {
    // 关键回归：字符串比较会让 "100" 小于 DEFAULT_MIN_TOKENS 而被抬升
    expect(adjustMaxTokens({ max_tokens: "100", tools: [{}] })).toBe(DEFAULT_MIN_TOKENS);
    expect(adjustMaxTokens({ max_tokens: "40000" })).toBe(40000);
  });

  it("does not mistake a large numeric string for a small one", () => {
    // "40000" > 64000 在字符串比较下为 true，会被误裁到 ceiling
    const ceiling = 200000;
    expect(adjustMaxTokens({ max_tokens: "40000" }, ceiling)).toBe(40000);
  });

  it("falls back to the default for a non-numeric string", () => {
    expect(adjustMaxTokens({ max_tokens: "abc" })).toBe(DEFAULT_MAX_TOKENS);
  });

  it("falls back to the default for null, undefined, zero and negatives", () => {
    expect(adjustMaxTokens({})).toBe(DEFAULT_MAX_TOKENS);
    expect(adjustMaxTokens({ max_tokens: null })).toBe(DEFAULT_MAX_TOKENS);
    expect(adjustMaxTokens({ max_tokens: 0 })).toBe(DEFAULT_MAX_TOKENS);
    expect(adjustMaxTokens({ max_tokens: -5 })).toBe(DEFAULT_MAX_TOKENS);
    expect(adjustMaxTokens({ max_tokens: NaN })).toBe(DEFAULT_MAX_TOKENS);
  });

  it("always returns a number", () => {
    for (const value of [100, "100", "abc", null, undefined, 0, -1, NaN, Infinity]) {
      expect(typeof adjustMaxTokens({ max_tokens: value })).toBe("number");
    }
  });

  it("still raises the floor for tool calls", () => {
    expect(adjustMaxTokens({ max_tokens: 10, tools: [{}] })).toBe(DEFAULT_MIN_TOKENS);
  });

  it("still honours the ceiling", () => {
    expect(adjustMaxTokens({ max_tokens: 999999 }, 32000)).toBe(32000);
  });

  it("still keeps max_tokens above the thinking budget", () => {
    const out = adjustMaxTokens({ max_tokens: 1000, thinking: { budget_tokens: 2000 } });
    expect(out).toBe(2000 + 1024);
  });
});

// prepareClaudeRequest 也会做预算协调：budget_tokens 为字符串时
// `budget_tokens + 1024` 会变成字符串拼接，把 max_tokens 顶到模型上限
describe("prepareClaudeRequest coerces budget_tokens", () => {
  it("does not concatenate a string budget into max_tokens", async () => {
    const { prepareClaudeRequest } = await import(
      "../../engine/translator/formats/claude.js"
    );
    const body: Record<string, any> = {
      model: "claude-sonnet-4-5",
      max_tokens: 1000,
      thinking: { type: "enabled", budget_tokens: "2000" },
      messages: [{ role: "user", content: "hi" }],
    };

    prepareClaudeRequest(body, "claude");

    expect(typeof body.thinking.budget_tokens).toBe("number");
    expect(body.thinking.budget_tokens).toBe(2000);
    // 2000 + 1024, not "20001024" clamped to the ceiling
    expect(body.max_tokens).toBe(3024);
  });

  it("drops a non-numeric budget instead of forwarding it", async () => {
    const { prepareClaudeRequest } = await import(
      "../../engine/translator/formats/claude.js"
    );
    const body: Record<string, any> = {
      model: "claude-sonnet-4-5",
      max_tokens: 1000,
      thinking: { type: "enabled", budget_tokens: "abc" },
      messages: [{ role: "user", content: "hi" }],
    };

    prepareClaudeRequest(body, "claude");

    expect(body.thinking.budget_tokens).toBeUndefined();
    expect(body.max_tokens).toBe(1000);
  });
});
