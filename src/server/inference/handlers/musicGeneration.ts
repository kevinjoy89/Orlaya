// Music generation entry — POST /v1/audio/music.
//
// Mirrors the video handler's shape (API-key gate → resolve provider/model →
// key-access check → pick a connection), but the upstream is a two-step async
// task; musicCore owns create + polling and returns the finished result.
import { getSettings } from "@/lib/localDb";
import { getProviderCredentials, extractApiKey, isValidApiKey } from "../services/auth.js";
import { getModelInfo } from "../services/model.js";
import { getKeyAccessContext, enforceKeyAccessResolved } from "../services/keyAccess.js";
import { generateMusic, getMusicConfig } from "engine/handlers/musicCore";
import type { MusicBody } from "engine/handlers/musicCore";
import { errorResponse } from "engine/utils/error.js";
import { HTTP_STATUS } from "engine/config/runtimeConfig.js";

type JsonBodyResult =
  | { ok: true; parsed: Record<string, unknown> }
  | { ok: false; error: Response };

/**
 * 校验入站 API key（与视频端点同一套开关）
 * @param request 入站请求
 * @returns 校验失败时的响应，通过时为 null
 */
async function requireValidApiKey(request: Request): Promise<Response | null> {
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }
  return null;
}

/**
 * 读取并解析 JSON 请求体
 * @param request 入站请求
 * @returns 解析结果或错误响应
 */
async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return { ok: false, error: errorResponse(HTTP_STATUS.BAD_REQUEST, "Music generation requires an application/json body") };
  }
  const raw = await request.text();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    return { ok: true, parsed };
  } catch {
    return { ok: false, error: errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body") };
  }
}

/**
 * 处理音乐生成请求
 * @param request 入站请求
 * @returns JSON 响应（成功时为上游 SUCCESS 快照）
 */
export async function handleMusicGenerate(request: Request): Promise<Response> {
  const authError = await requireValidApiKey(request);
  if (authError) return authError;

  const bodyInfo = await readJsonBody(request);
  if (bodyInfo.ok === false) return bodyInfo.error;
  const parsed = bodyInfo.parsed;

  const modelStr = String(parsed.model || "");
  if (!modelStr) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: model");

  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Combos are not supported for music generation");
  }
  if (!getMusicConfig(modelInfo.provider)) {
    return errorResponse(
      HTTP_STATUS.BAD_REQUEST,
      `Provider '${modelInfo.provider}' does not support music generation`,
    );
  }

  // 按 key 的访问白名单校验（与视频/图片端点一致）
  const keyAccessDenied = await enforceKeyAccessResolved(
    await getKeyAccessContext(request),
    modelStr,
    modelInfo.provider,
    modelInfo.model,
  );
  if (keyAccessDenied) return keyAccessDenied;

  const preferredConnectionId = request.headers.get("x-connection-id") || null;
  const credentials = await getProviderCredentials(modelInfo.provider, new Set(), modelInfo.model, {
    preferredConnectionId,
  });
  if (!credentials || credentials.allRateLimited) {
    const message = credentials?.lastError
      ? credentials.lastError
      : `No active credentials for provider: ${modelInfo.provider}`;
    return errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, `[${modelInfo.provider}/${modelInfo.model}] ${message}`);
  }

  try {
    const result = await generateMusic({
      provider: modelInfo.provider,
      model: modelInfo.model,
      body: parsed as MusicBody,
      credentials,
    });
    const connectionHeaders: Record<string, string> = {};
    if (credentials.connectionId) {
      connectionHeaders["x-connection-id"] = String(credentials.connectionId);
      connectionHeaders["x-orlaya-connection-id"] = String(credentials.connectionId);
    }
    // Binary audio upstreams: stream the bytes through with their own content type
    if ("audio" in result) {
      const headers = new Headers(result.audio.headers);
      for (const [name, value] of Object.entries(connectionHeaders)) headers.set(name, value);
      return new Response(result.audio.body, { status: 200, headers });
    }
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { "Content-Type": "application/json", ...connectionHeaders },
    });
  } catch (error) {
    const status = (error as { status?: number }).status || HTTP_STATUS.BAD_GATEWAY;
    const message = (error as Error)?.message || "Music generation failed";
    return errorResponse(status, `[${modelInfo.provider}/${modelInfo.model}] ${message}`);
  }
}
