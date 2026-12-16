// SenseNova U1.5 (sensenova-u1.5-lite / -fast) text-to-image on the Token Plan
// gateway. The endpoint is OpenAI-shaped (/v1/images/generations) but the body is
// not DALL-E's: upstream fixes n at 1, defaults size to "auto" (2K/4K WIDTHxHEIGHT
// also accepted, 32-multiples between 512 and 4096), and adds watermark /
// prompt_extend / output_format. That is why this adapter exists instead of
// createOpenAIAdapter, whose body whitelist cannot carry those three fields.
import { PROVIDER_MEDIA } from "../../providers/index.js";

type ImageConfig = { baseUrl?: string; headers?: Record<string, string> };

type ImageRequest = {
  model: string;
  prompt: string;
  size: string;
  n: number;
  response_format: string;
  watermark: boolean;
  prompt_extend: boolean;
  output_format?: string;
};

type Credentials = { apiKey?: string; accessToken?: string };

// Inbound body is the OpenAI images shape plus the SenseNova extras
type InboundImageBody = {
  prompt: string;
  size?: string;
  response_format?: string;
  watermark?: boolean;
  prompt_extend?: boolean;
  output_format?: string;
};

type MediaEntry = { imageConfig?: ImageConfig };

const cfg = (): ImageConfig => (PROVIDER_MEDIA as Record<string, MediaEntry | undefined>).sensenova?.imageConfig || {};

export default {
  buildUrl: () => cfg().baseUrl || "https://token.sensenova.cn/v1/images/generations",

  buildHeaders: (creds: Credentials) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", ...(cfg().headers || {}) };
    const key = creds?.apiKey || creds?.accessToken;
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  },

  buildBody: (model: string, body: InboundImageBody): ImageRequest => {
    const req: ImageRequest = {
      model,
      prompt: body.prompt,
      // "auto" is the upstream default; passing 1024x1024 would downscale every
      // request to 1K while the model natively renders 2K/4K
      size: body.size || "auto",
      // Upstream accepts exactly 1
      n: 1,
      // b64_json keeps the bytes inline: url returns a 24h temp link that dies
      response_format: body.response_format || "b64_json",
      // Docs recommend sending this explicitly; false is free during the public
      // beta but may become a paid option later
      watermark: body.watermark === true,
      prompt_extend: body.prompt_extend !== false,
    };
    if (body.output_format) req.output_format = body.output_format;
    return req;
  },

  normalize: <T>(responseBody: T) => responseBody,
};
