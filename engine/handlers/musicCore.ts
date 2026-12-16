// Music generation core — create an async song task, then poll it to completion.
//
// SenseAudio Music 2.0 is asynchronous: POST /v2/music/song/create returns a
// task_id, and GET /v1/music/song/pending/{task_id} reports PENDING / SUCCESS /
// FAILED. The public endpoint here is synchronous (the caller gets the finished
// audio in one request), which is why this module owns the polling loop.
import { PROVIDER_MEDIA } from "../providers/index.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";

/** Poll interval and budget. Song generation usually lands in well under a minute. */
const POLL_INTERVAL_MS = 5000;
const POLL_BUDGET_MS = 180000;

/** Fields the SenseAudio create endpoint accepts; anything else is dropped. */
const CREATE_FIELDS = ["prompt", "mode", "style", "lyrics", "attachments", "prebuilt_lyrics"];

/** Fields MiniMax's synchronous /v1/music_generation accepts. */
const MINIMAX_FIELDS = [
  "prompt",
  "lyrics",
  "is_instrumental",
  "lyrics_optimizer",
  "audio_setting",
  "output_format",
  "audio_url",
  "audio_base64",
  "cover_feature_id",
];

export type MusicConfig = {
  baseUrl?: string;
  /** async: create a task then poll statusUrl; sync: one call returns the audio; queue: fal-style queue */
  mode?: "async" | "sync" | "queue";
  statusUrl?: string;
  headers?: Record<string, string>;
  /** Auth header for the key; defaults to Authorization: Bearer */
  auth?: { header?: string; scheme?: "bearer" | "key" | "raw" };
  /** Sync request encoding; defaults to JSON */
  bodyKind?: "json" | "multipart";
  /** Whitelisted upstream fields; defaults depend on bodyKind */
  fields?: string[];
  /** What a successful sync call returns; defaults to JSON */
  response?: "json" | "audio";
};

/** Successful result: either a JSON envelope or the upstream audio stream. */
export type MusicResult =
  | { status: number; body: Record<string, unknown> }
  | { status: number; audio: Response };

/** Fields Stability's multipart stable-audio-2 endpoint accepts. */
const STABILITY_FIELDS = ["prompt", "duration", "steps", "seed", "output_format", "model"];

/** Fields fal.ai music models accept (lyria2 / ace-step). */
const FAL_FIELDS = [
  "prompt",
  "negative_prompt",
  "seed",
  "enable_safety_checker",
  "duration",
  "instrumental",
  "number_of_steps",
];

export type MusicCredentials = { apiKey?: string; accessToken?: string };

export type MusicBody = {
  prompt?: string;
  mode?: string;
  style?: string;
  lyrics?: string;
  attachments?: unknown[];
  prebuilt_lyrics?: unknown;
  // MiniMax
  is_instrumental?: boolean;
  lyrics_optimizer?: boolean;
  audio_setting?: Record<string, unknown>;
  output_format?: string;
  audio_url?: string;
  audio_base64?: string;
  cover_feature_id?: string;
  // Stability
  duration?: number;
  steps?: number;
  seed?: number;
  // ElevenLabs
  music_length_ms?: number;
  composition_plan?: unknown;
};

type ProxyOptions = Parameters<typeof proxyAwareFetch>[2];

/** Error carrying the upstream HTTP status so the handler can pass it through. */
class MusicError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * 读取某供应商的音乐配置
 * @param provider 供应商 id
 * @returns musicConfig（含 baseUrl 与 statusUrl），未声明时为 null
 */
export function getMusicConfig(provider: string): MusicConfig | null {
  return (PROVIDER_MEDIA as Record<string, { musicConfig?: MusicConfig } | undefined>)[provider]?.musicConfig || null;
}

/**
 * 构造上游创建请求体：只保留已知字段并补上裸模型 id
 * @param body 客户端请求体
 * @param model 上游模型 id（已去 provider 前缀）
 * @returns 上游请求体
 */
function buildCreateBody(body: MusicBody, model: string, fields: string[] = CREATE_FIELDS): Record<string, unknown> {
  const out: Record<string, unknown> = { model };
  for (const field of fields) {
    const value = (body as Record<string, unknown>)[field];
    if (value !== undefined) out[field] = value;
  }
  return out;
}

/**
 * 从上游响应里取出可读的错误文本
 * @param res 上游响应
 * @returns 错误信息
 */
async function upstreamError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { message?: string; error?: { message?: string } };
    return parsed?.message || parsed?.error?.message || text || `Music API error (${res.status})`;
  } catch {
    return text || `Music API error (${res.status})`;
  }
}

/**
 * 提交音乐任务并轮询到完成
 *
 * @param options 调用参数
 * @returns 上游最终结果（status 恒为 200，body 为 SUCCESS 快照）
 * @throws {MusicError} 上游失败、无 task_id 或等待超时（504）
 */
export async function generateMusic(options: {
  provider: string;
  model: string;
  body: MusicBody;
  credentials: MusicCredentials | null | undefined;
  proxyOptions?: ProxyOptions;
  /** Poll cadence; overridable so tests do not wait for real seconds. */
  pollIntervalMs?: number;
  /** Total wait budget before answering 504. */
  pollBudgetMs?: number;
}): Promise<MusicResult> {
  const {
    provider,
    model,
    body,
    credentials,
    proxyOptions = null,
    pollIntervalMs = POLL_INTERVAL_MS,
    pollBudgetMs = POLL_BUDGET_MS,
  } = options;

  const cfg = getMusicConfig(provider);
  const isSync = cfg?.mode === "sync";
  const isQueue = cfg?.mode === "queue";
  // queue mode gets its status/response urls from the submit reply, so it needs no statusUrl
  if (!cfg?.baseUrl || (!isSync && !isQueue && !cfg?.statusUrl)) {
    throw new MusicError(`Provider '${provider}' does not support music generation`, 400);
  }
  const key = credentials?.apiKey || credentials?.accessToken;
  if (!key) {
    throw new MusicError(`No credentials for music provider: ${provider}`, 401);
  }
  const authHeader = cfg.auth?.header || "Authorization";
  const authScheme = cfg.auth?.scheme || "bearer";
  const authValue = authScheme === "bearer" ? `Bearer ${key}` : authScheme === "key" ? `Key ${key}` : key;
  const wantsAudio = (cfg.response || "json") === "audio";
  const isMultipart = (cfg.bodyKind || "json") === "multipart";
  const headers: Record<string, string> = {
    Accept: wantsAudio ? "audio/*" : "application/json",
    ...(cfg.headers || {}),
    [authHeader]: authValue,
  };
  // multipart must let fetch own the boundary; only JSON sets its content type here
  if (!isMultipart) headers["Content-Type"] = "application/json";

  if (cfg.mode === "queue") {
    return generateQueue({ cfg, model, body, headers, proxyOptions, pollIntervalMs, pollBudgetMs });
  }
  if (isSync) {
    return generateSync({ cfg, model, body, headers, proxyOptions });
  }

  const createRes = await proxyAwareFetch(
    cfg.baseUrl,
    { method: "POST", headers, body: JSON.stringify(buildCreateBody(body, model)) },
    proxyOptions,
  );
  if (!(createRes as any).ok) {
    throw new MusicError(await upstreamError(createRes), (createRes as any).status);
  }
  const created = (await (createRes as any).json().catch(() => null)) as
    | { task_id?: string; data?: { task_id?: string } }
    | null;
  const taskId = created?.task_id || created?.data?.task_id;
  if (!taskId) {
    throw new MusicError("Music API returned no task_id", 502);
  }

  const statusUrl = cfg.statusUrl.replace("{task_id}", encodeURIComponent(taskId));
  const deadline = Date.now() + pollBudgetMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const pollRes = await proxyAwareFetch(statusUrl, { method: "GET", headers }, proxyOptions);
    if (!(pollRes as any).ok) {
      throw new MusicError(await upstreamError(pollRes), (pollRes as any).status);
    }
    const snapshot = (await (pollRes as any).json().catch(() => null)) as
      | { status?: string; fail_reason?: string }
      | null;
    const status = String(snapshot?.status || "").toUpperCase();
    if (status === "SUCCESS") {
      return { status: 200, body: snapshot as Record<string, unknown> };
    }
    if (status === "FAILED") {
      throw new MusicError(snapshot?.fail_reason || "Music generation failed", 502);
    }
  }
  // 超时：把 task_id 交给调用方，便于自行轮询
  throw new MusicError(`Music generation timed out after ${pollBudgetMs / 1000}s (task_id: ${taskId})`, 504);
}

/**
 * 同步音乐生成（MiniMax /v1/music_generation）
 *
 * MiniMax 一次调用就返回成品，默认给 hex 编码的 `data.audio`；这里转成 base64 并打上
 * `audio_encoding` 标记，客户端不需要自己解 hex。上游用 `base_resp.status_code`
 * 表示业务失败（HTTP 仍是 200），必须单独判断。
 *
 * @param args 已解析的配置、模型、请求体与鉴权头
 * @returns 统一形状的响应（data.audio 已转 base64）
 * @throws {MusicError} HTTP 失败或 base_resp 非零
 */
async function generateSync(args: {
  cfg: MusicConfig;
  model: string;
  body: MusicBody;
  headers: Record<string, string>;
  proxyOptions: ProxyOptions;
}): Promise<MusicResult> {
  const { cfg, model, body, headers, proxyOptions } = args;
  const isMultipart = (cfg.bodyKind || "json") === "multipart";
  const fields = cfg.fields || (isMultipart ? STABILITY_FIELDS : MINIMAX_FIELDS);

  let init: Parameters<typeof proxyAwareFetch>[1];
  if (isMultipart) {
    // Stability expects multipart/form-data; fetch must own the boundary, so no
    // Content-Type header is set for this path
    const form = new FormData();
    for (const field of fields) {
      const value = (body as Record<string, unknown>)[field];
      if (value !== undefined && value !== null) form.append(field, String(value));
    }
    if (!form.has("model")) form.append("model", model);
    init = { method: "POST", headers, body: form };
  } else {
    init = { method: "POST", headers, body: JSON.stringify(buildCreateBody(body, model, fields)) };
  }

  const res = await proxyAwareFetch(cfg.baseUrl as string, init, proxyOptions);
  if (!(res as any).ok) {
    throw new MusicError(await upstreamError(res), (res as any).status);
  }

  // Binary audio upstreams (ElevenLabs, Stability): pass the stream through
  if ((cfg.response || "json") === "audio") {
    return { status: 200, audio: res };
  }

  const json = (await (res as any).json().catch(() => null)) as
    | {
        base_resp?: { status_code?: number; status_msg?: string };
        data?: Record<string, unknown> & { audio?: string };
      }
    | null;
  const code = json?.base_resp?.status_code;
  if (typeof code === "number" && code !== 0) {
    throw new MusicError(json?.base_resp?.status_msg || `Music API error (${code})`, 502);
  }

  const audio = json?.data?.audio;
  if (typeof audio === "string" && audio.length > 0 && !/^https?:\/\//i.test(audio)) {
    return {
      status: 200,
      body: {
        ...json,
        data: {
          ...(json?.data || {}),
          audio: Buffer.from(audio, "hex").toString("base64"),
          audio_encoding: "base64",
        },
      },
    };
  }
  return { status: 200, body: (json || {}) as Record<string, unknown> };
}

/**
 * fal 队列式音乐生成（lyria2 / ace-step）
 *
 * POST `{baseUrl}/{model}` 返回 `status_url` / `response_url`；轮询 status_url 直到
 * COMPLETED，再 GET response_url 取结果。鉴权用 `Authorization: Key <token>`。
 *
 * @param args 已解析的配置、模型、请求体、鉴权头与轮询参数
 * @returns 上游结果（形如 `{ audio: { url } }`）
 * @throws {MusicError} HTTP 失败、FAILED 状态或等待超时
 */
async function generateQueue(args: {
  cfg: MusicConfig;
  model: string;
  body: MusicBody;
  headers: Record<string, string>;
  proxyOptions: ProxyOptions;
  pollIntervalMs: number;
  pollBudgetMs: number;
}): Promise<MusicResult> {
  const { cfg, model, body, headers, proxyOptions, pollIntervalMs, pollBudgetMs } = args;

  const submit = await proxyAwareFetch(
    `${cfg.baseUrl}/${model}`,
    { method: "POST", headers, body: JSON.stringify(buildCreateBody(body, model, FAL_FIELDS)) },
    proxyOptions,
  );
  if (!(submit as any).ok) {
    throw new MusicError(await upstreamError(submit), (submit as any).status);
  }

  const ticket = (await (submit as any).json().catch(() => null)) as
    | { status_url?: string; response_url?: string }
    | null;
  const statusUrl = ticket?.status_url;
  const responseUrl = ticket?.response_url;
  if (!statusUrl || !responseUrl) {
    throw new MusicError("Music queue returned no status/response url", 502);
  }

  const deadline = Date.now() + pollBudgetMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const statusRes = await proxyAwareFetch(statusUrl, { method: "GET", headers }, proxyOptions);
    if (!(statusRes as any).ok) {
      throw new MusicError(await upstreamError(statusRes), (statusRes as any).status);
    }
    const snapshot = (await (statusRes as any).json().catch(() => null)) as
      | { status?: string; error?: string }
      | null;
    const status = String(snapshot?.status || "").toUpperCase();
    if (status === "COMPLETED") {
      const finalRes = await proxyAwareFetch(responseUrl, { method: "GET", headers }, proxyOptions);
      if (!(finalRes as any).ok) {
        throw new MusicError(await upstreamError(finalRes), (finalRes as any).status);
      }
      const finalBody = (await (finalRes as any).json().catch(() => null)) as Record<string, unknown> | null;
      return { status: 200, body: finalBody || {} };
    }
    if (status === "FAILED") {
      throw new MusicError(snapshot?.error || "Music generation failed", 502);
    }
  }
  throw new MusicError(`Music queue timed out after ${pollBudgetMs / 1000}s`, 504);
}
