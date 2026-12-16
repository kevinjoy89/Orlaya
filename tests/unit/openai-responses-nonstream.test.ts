import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {})
}));

const { FORMATS } = await import("../../engine/translator/formats.js");
const { translateNonStreamingResponse } = await import("../../engine/handlers/chatCore/nonStreamingHandler.js");
const { handleForcedSSEToJson } = await import("../../engine/handlers/chatCore/sseToJsonHandler.js");
const { convertResponsesStreamToJson } = await import("../../engine/transformer/streamToJsonConverter.tsx");

// A chat.completion body as returned by a chat-native upstream (e.g. op-ericding)
const CHAT_TOOL_BODY = {
  id: "chatcmpl-abc123",
  object: "chat.completion",
  created: 1700000000,
  model: "cl/claude-haiku-4-5",
  choices: [{
    index: 0,
    message: {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "shell", arguments: "{\"cmd\":\"ls\"}" } }]
    },
    finish_reason: "tool_calls"
  }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
};

describe("non-stream Chat upstream for a Responses-API client (op-ericding bug)", () => {
  it("translates chat.completion tool_calls into Responses function_call output", () => {
    // translateNonStreamingResponse(body, targetFormat=PROVIDER format, sourceFormat=CLIENT format)
    const out = translateNonStreamingResponse(CHAT_TOOL_BODY, FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES);
    expect(out.object).toBe("response");
    expect(out).not.toHaveProperty("choices");
    const fc = (out.output || []).find((o) => o.type === "function_call");
    expect(fc).toBeTruthy();
    expect(fc.call_id).toBe("call_1");
    expect(fc.name).toBe("shell");
    expect(fc.arguments).toBe("{\"cmd\":\"ls\"}");
  });

  it("translates marked Chat tools into Responses custom_tool_call output", () => {
    const customBody = structuredClone(CHAT_TOOL_BODY);
    customBody.choices[0].message.tool_calls[0] = {
      id: "call_exec",
      type: "function",
      function: {
        name: "exec",
        arguments: "{\"input\":\"return await tools.shell({command: 'pwd'});\"}"
      }
    };
    const out = translateNonStreamingResponse(
      customBody,
      FORMATS.OPENAI,
      FORMATS.OPENAI_RESPONSES,
      new Set(["exec"])
    );
    const call = (out.output || []).find((item) => item.type === "custom_tool_call");
    expect(call).toMatchObject({
      call_id: "call_exec",
      name: "exec",
      input: "return await tools.shell({command: 'pwd'});"
    });
    expect(out.output.some((item) => item.type === "function_call")).toBe(false);
  });

  it("keeps chat.completion text content as a Responses message item", () => {
    const body = {
      ...CHAT_TOOL_BODY,
      choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }]
    };
    const out = translateNonStreamingResponse(body, FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES);
    const msg = (out.output || []).find((o) => o.type === "message");
    expect(msg).toBeTruthy();
    expect(msg.content[0].type).toBe("output_text");
    expect(msg.content[0].text).toBe("hello");
  });

  it("leaves chat->chat untouched", () => {
    const out = translateNonStreamingResponse(CHAT_TOOL_BODY, FORMATS.OPENAI, FORMATS.OPENAI);
    expect(out.object).toBe("chat.completion");
    expect(out.choices[0].message.tool_calls[0].function.name).toBe("shell");
  });
});

describe("forced-SSE JSON path for a Responses-API client behind a chat upstream", () => {
  const sseCtx = (sourceFormat, targetFormat) => {
    const encoder = new TextEncoder();
    const raw = [
      'data: {"id":"chatcmpl-sse","object":"chat.completion.chunk","created":1700000000,"model":"gpt-x","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","type":"function","function":{"name":"shell","arguments":""}}]},"finish_reason":null}]}',
      'data: {"id":"chatcmpl-sse","object":"chat.completion.chunk","created":1700000000,"model":"gpt-x","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"cmd\\":\\"pwd\\"}"}}]},"finish_reason":null}]}',
      'data: {"id":"chatcmpl-sse","object":"chat.completion.chunk","created":1700000000,"model":"gpt-x","choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
      "data: [DONE]",
      ""
    ].join("\n\n");
    return {
      providerResponse: new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode(raw)); controller.close(); }
      }), { headers: { "content-type": "text/event-stream" } }),
      sourceFormat,
      targetFormat,
      provider: "op-test-chat",
      model: "gpt-x",
      body: { model: "gpt-x", messages: [] },
      stream: false,
      requestStartTime: Date.now(),
      connectionId: "test-connection",
      clientRawRequest: { endpoint: "/v1/responses" },
      trackDone: vi.fn(),
      appendLog: vi.fn()
    };
  };

  it("parses chat SSE chunks and returns a Responses function_call body", async () => {
    const result = await handleForcedSSEToJson(sseCtx(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI));
    expect(result.success).toBe(true);
    const json = await result.response.json();
    expect(json.object).toBe("response");
    const fc = (json.output || []).find((o) => o.type === "function_call");
    expect(fc).toBeTruthy();
    expect(fc.name).toBe("shell");
    expect(fc.arguments).toBe("{\"cmd\":\"pwd\"}");
  });

  it("returns a custom_tool_call for a marked tool", async () => {
    const ctx = sseCtx(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI);
    ctx.customToolNames = new Set(["shell"]);
    const result = await handleForcedSSEToJson(ctx);
    expect(result.success).toBe(true);
    const json = await result.response.json();
    const call = (json.output || []).find((item) => item.type === "custom_tool_call");
    expect(call).toMatchObject({
      call_id: "call_9",
      name: "shell",
      input: "{\"cmd\":\"pwd\"}"
    });
  });

  it("still returns chat.completion for a plain chat client", async () => {
    const result = await handleForcedSSEToJson(sseCtx(FORMATS.OPENAI, FORMATS.OPENAI));
    expect(result.success).toBe(true);
    const json = await result.response.json();
    expect(json.object).toBe("chat.completion");
    expect(json.choices[0].message.tool_calls[0].function.name).toBe("shell");
  });
});

describe("Responses API non-streaming and SSE-to-JSON resiliency", () => {
  it("parses Responses SSE without event lines, with CRLF delimiters, and output in response.completed", async () => {
    const encoder = new TextEncoder();
    const raw = [
      'data: {"type":"response.created","response":{"id":"resp_xingchi_1","created_at":1700000001,"model":"gpt-6.1-sol","status":"in_progress","output":[]}}',
      'data: {"type":"response.completed","response":{"id":"resp_xingchi_1","created_at":1700000001,"model":"gpt-6.1-sol","status":"completed","output":[{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"output_text","text":"OK"}]}],"usage":{"input_tokens":12,"output_tokens":3,"total_tokens":15}}}',
      "data: [DONE]",
      "",
    ].join("\r\n\r\n");

    const parsed = await convertResponsesStreamToJson(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode(raw)); controller.close(); }
    }));

    expect(parsed.status).toBe("completed");
    expect(parsed.model).toBe("gpt-6.1-sol");
    expect(parsed.output).toHaveLength(1);
    expect(parsed.output[0].content[0].text).toBe("OK");
    expect(parsed.usage).toMatchObject({ input_tokens: 12, output_tokens: 3, total_tokens: 15 });
  });

  it("synthesizes Responses output from output_text deltas when output_item.done is absent", async () => {
    const encoder = new TextEncoder();
    const raw = [
      'data: {"type":"response.output_text.delta","output_index":0,"delta":"Hello"}',
      'data: {"type":"response.output_text.delta","output_index":0,"delta":" world"}',
      'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":5,"output_tokens":2}}}',
      "",
    ].join("\n\n");

    const result = await handleForcedSSEToJson({
      providerResponse: new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode(raw)); controller.close(); }
      }), { headers: { "content-type": "text/event-stream" } }),
      sourceFormat: FORMATS.OPENAI,
      targetFormat: FORMATS.OPENAI_RESPONSES,
      provider: "xingchiapi",
      model: "gpt-6.1-sol",
      body: { model: "gpt-6.1-sol", messages: [{ role: "user", content: "hi" }] },
      stream: false,
      requestStartTime: Date.now(),
      connectionId: "conn-1",
      clientRawRequest: { endpoint: "/v1/chat/completions" },
      trackDone: vi.fn(),
      appendLog: vi.fn(),
    });

    expect(result?.success).toBe(true);
    const json = await result.response.json();
    expect(json.object).toBe("chat.completion");
    expect(json.choices[0].message.content).toBe("Hello world");
    expect(json.usage.prompt_tokens).toBe(5);
    expect(json.usage.completion_tokens).toBe(2);
  });

  it("translates direct non-streaming Responses JSON to Chat Completions and Claude shapes", () => {
    const responsesBody = {
      id: "resp_json_1",
      object: "response",
      created_at: 1700000002,
      model: "gpt-6.1-sol",
      status: "completed",
      output: [
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "pong" }] },
      ],
      usage: { input_tokens: 7, output_tokens: 1, total_tokens: 8 },
    };

    const chatOut = translateNonStreamingResponse(responsesBody, FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI);
    expect(chatOut.object).toBe("chat.completion");
    expect(chatOut.choices[0].message.content).toBe("pong");
    expect(chatOut.usage).toMatchObject({ prompt_tokens: 7, completion_tokens: 1 });

    const claudeOut = translateNonStreamingResponse(responsesBody, FORMATS.OPENAI_RESPONSES, FORMATS.CLAUDE);
    expect(claudeOut.type).toBe("message");
    expect(claudeOut.content[0].text).toBe("pong");
  });
});
