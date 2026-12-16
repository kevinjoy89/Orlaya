// SenseAudio video jobs — https://docs.senseaudio.cn/api-reference/endpoint/video
//
// Asynchronous like xAI, but neither path matches the default shape: creation
// POSTs to {base}/create and polling is GET {base}/status?id=<taskId> (the query
// key is `id`, not `task_id`). Response bodies pass through verbatim.
const SUPPORTED_ACTIONS = new Set(["generations"]);

type VideoConfig = { baseUrl: string; headers?: Record<string, string> };

type BuildArgs = {
  config: VideoConfig;
  action: string;
  requestId?: string;
  rawBody: string;
  contentType?: string;
  token?: string;
};

function headers(config: VideoConfig, token?: string): Record<string, string> {
  return {
    Accept: "application/json",
    ...(config.headers || {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

type UpstreamVideoBody = {
  content?: unknown;
  prompt?: string;
  duration?: number;
  resolution?: string;
  ratio?: string;
  [key: string]: unknown;
};

const DEFAULTS = { duration: 5, resolution: "720p", ratio: "16:9" };

// The gateway's video card sends the OpenAI-ish { model, prompt, duration, ... },
// but upstream requires content:[{type:"text",text}] plus a required ratio, so the
// body is translated here. An already-upstream-shaped body passes through.
function toUpstreamBody(rawBody: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(rawBody); } catch { return rawBody; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return rawBody;

  const body = parsed as UpstreamVideoBody;
  if (Array.isArray(body.content)) return rawBody;

  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  const duration = typeof body.duration === "number" ? body.duration : DEFAULTS.duration;
  const out: UpstreamVideoBody = {
    ...body,
    content: prompt ? [{ type: "text", text: prompt }] : body.content,
    // Upstream accepts 4-15 second integers only
    duration: Math.min(15, Math.max(4, Math.round(duration))),
    resolution: body.resolution || DEFAULTS.resolution,
    ratio: body.ratio || DEFAULTS.ratio,
  };
  delete out.prompt;
  return JSON.stringify(out);
}

export default {
  buildRequest({ config, action, requestId, rawBody, contentType, token }: BuildArgs) {
    const base = config.baseUrl.replace(/\/$/, "");

    if (requestId) {
      return {
        method: "GET",
        url: `${base}/status?id=${encodeURIComponent(requestId)}`,
        headers: headers(config, token),
      };
    }
    if (!SUPPORTED_ACTIONS.has(action)) {
      return { error: `SenseAudio video supports 'generations' only (got '${action}')` };
    }
    if (contentType && !contentType.includes("application/json")) {
      return { error: "SenseAudio video requires an application/json body" };
    }
    return {
      method: "POST",
      url: `${base}/create`,
      headers: { ...headers(config, token), "Content-Type": "application/json" },
      body: toUpstreamBody(rawBody),
    };
  },
};
