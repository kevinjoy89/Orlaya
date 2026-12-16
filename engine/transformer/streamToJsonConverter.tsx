/**
 * Stream-to-JSON Converter
 * Converts Responses API SSE stream to single JSON response
 * Used when client requests non-streaming but provider forces streaming (e.g., Codex)
 */

// SSE events are blank-line delimited; cap the partial-event buffer
const SSE_EVENT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Process a single SSE message and update state accordingly.
 */
function processSSEMessage(msg, state) {
  if (!msg.trim()) return;

  let explicitEvent = "";
  const dataLines = [];
  for (const rawLine of msg.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      explicitEvent = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return;

  const dataStr = dataLines.join("\n").trim();
  if (!dataStr || dataStr === "[DONE]") return;

  let parsed;
  try { parsed = JSON.parse(dataStr); }
  catch { return; }

  const eventType = explicitEvent || parsed?.type || parsed?.event || "";
  if (!eventType) return;

  if (eventType === "response.created" || eventType === "response.in_progress") {
    state.responseId = parsed.response?.id || state.responseId;
    state.created = parsed.response?.created_at || state.created;
    if (parsed.response?.model) state.model = parsed.response.model;
  } else if (eventType === "response.output_item.done" && parsed.item) {
    state.items.set(parsed.output_index ?? state.items.size, parsed.item);
  } else if (eventType === "response.output_text.delta" && typeof parsed.delta === "string") {
    const idx = parsed.output_index ?? 0;
    state.textDeltas.set(idx, (state.textDeltas.get(idx) || "") + parsed.delta);
  } else if (eventType === "response.output_text.done" && typeof parsed.text === "string" && parsed.text) {
    const idx = parsed.output_index ?? 0;
    if (!state.textDeltas.get(idx)) state.textDeltas.set(idx, parsed.text);
  } else if (eventType === "response.reasoning_summary_text.delta" && typeof parsed.delta === "string") {
    const idx = parsed.output_index ?? 0;
    state.reasoningDeltas.set(idx, (state.reasoningDeltas.get(idx) || "") + parsed.delta);
  } else if (eventType === "response.reasoning_summary_text.done" && typeof parsed.text === "string" && parsed.text) {
    const idx = parsed.output_index ?? 0;
    if (!state.reasoningDeltas.get(idx)) state.reasoningDeltas.set(idx, parsed.text);
  } else if (eventType === "response.completed" || eventType === "response.done") {
    const resp = parsed.response || parsed;
    state.responseId = resp?.id || state.responseId;
    if (resp?.created_at) state.created = resp.created_at;
    if (resp?.model) state.model = resp.model;
    state.status = resp?.status || "completed";
    if (Array.isArray(resp?.output) && resp.output.length > 0) {
      state.completedOutput = resp.output;
    }
    const usage = resp?.usage;
    if (usage && typeof usage === "object") {
      state.reportedUsage = usage;
      state.usage.input_tokens = usage.input_tokens || usage.prompt_tokens || 0;
      state.usage.output_tokens = usage.output_tokens || usage.completion_tokens || 0;
      state.usage.total_tokens = usage.total_tokens || (state.usage.input_tokens + state.usage.output_tokens);
      if (usage.input_tokens_details) state.usage.input_tokens_details = usage.input_tokens_details;
      if (usage.output_tokens_details) state.usage.output_tokens_details = usage.output_tokens_details;
    }
  } else if (eventType === "response.failed" || eventType === "error") {
    state.status = "failed";
    const err = parsed.error || parsed.response?.error;
    if (err) state.error = err;
  }
}

const EMPTY_RESPONSE = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

/**
 * Convert Responses API SSE stream to single JSON response
 * @param {ReadableStream} stream - SSE stream from provider
 * @returns {Promise<Object>} Final JSON response in Responses API format
 */
export async function convertResponsesStreamToJson(stream, onUsage?: (usage: Record<string, unknown>) => void) {
  if (!stream || typeof stream.getReader !== "function") {
    return { id: `resp_${Date.now()}`, object: "response", created_at: Math.floor(Date.now() / 1000), status: "failed", output: [], usage: { ...EMPTY_RESPONSE } };
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const state = {
    responseId: "",
    created: Math.floor(Date.now() / 1000),
    model: "",
    status: "in_progress",
    usage: { ...EMPTY_RESPONSE },
    reportedUsage: null as Record<string, unknown> | null,
    items: new Map(),
    textDeltas: new Map(),
    reasoningDeltas: new Map(),
    completedOutput: null,
    error: null,
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const normalized = buffer.replace(/\r\n/g, "\n");
      const messages = normalized.split("\n\n");
      buffer = messages.pop() || "";
      // Same bound as the other SSE readers: no separator must not mean no limit
      if (buffer.length > SSE_EVENT_MAX_BYTES) buffer = "";

      for (const msg of messages) {
        processSSEMessage(msg, state);
      }
    }

    // Flush remaining buffer (last event may not end with \n\n)
    const remaining = buffer.replace(/\r\n/g, "\n");
    if (remaining.trim()) {
      for (const msg of remaining.split("\n\n")) {
        processSSEMessage(msg, state);
      }
    }
  } finally {
    reader.releaseLock();
  }

  // Prefer explicit output_item.done items, then response.completed.output, then accumulated deltas
  let output = [];
  if (state.items.size > 0) {
    const maxIndex = Math.max(...state.items.keys());
    for (let i = 0; i <= maxIndex; i++) {
      output.push(state.items.get(i) || { type: "message", content: [], role: "assistant" });
    }
  } else if (Array.isArray(state.completedOutput) && state.completedOutput.length > 0) {
    output = state.completedOutput;
  } else {
    for (const [, reasoningText] of [...state.reasoningDeltas.entries()].sort((a, b) => a[0] - b[0])) {
      if (reasoningText) {
        output.push({ type: "reasoning", summary: [{ type: "summary_text", text: reasoningText }] });
      }
    }
    for (const [, text] of [...state.textDeltas.entries()].sort((a, b) => a[0] - b[0])) {
      if (text) {
        output.push({ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] });
      }
    }
  }

  if (state.reportedUsage) onUsage?.(state.reportedUsage);

  return {
    id: state.responseId || `resp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    object: "response",
    created_at: state.created,
    ...(state.model ? { model: state.model } : {}),
    status: state.status === "in_progress" && output.length > 0 ? "completed" : (state.status || "completed"),
    output,
    usage: state.usage,
    ...(state.error && output.length === 0 ? { error: state.error } : {}),
  };
}
