// SenseAudio text-to-image (SenseAudio Image 2.0 / Doubao Seedream 5.0 /
// SenseNova U1 Fast). The endpoint is not the OpenAI /v1/images shape: it is
// POST /v1/image/sync with { model, prompt, size, seed?, reference? } and the
// reply is a bare { url }, so the body and the response both need adapting.
// size is mandatory when no reference image is passed, and each model accepts
// its own size set, so each one gets a default from its documented list.
import { PROVIDER_MEDIA } from "../../providers/index.js";

type ImageConfig = { baseUrl?: string; headers?: Record<string, string> };
type MediaEntry = { imageConfig?: ImageConfig };

type ImageRequest = {
  model: string;
  prompt: string;
  size: string;
  seed?: number;
  reference?: string;
};

type Credentials = { apiKey?: string; accessToken?: string };

type InboundImageBody = {
  prompt: string;
  size?: string;
  seed?: number;
  reference?: string;
};

// Defaults picked from the per-model size lists in the docs
const DEFAULT_SIZE: Record<string, string> = {
  "senseaudio-image-2.0-260319": "1024x1024",
  "doubao-seedream-5-0-260128": "2048x2048",
  "sensenova-u1-fast": "2048x2048",
};

const cfg = (): ImageConfig => (PROVIDER_MEDIA as Record<string, MediaEntry | undefined>).senseaudio?.imageConfig || {};

export default {
  buildUrl: () => cfg().baseUrl || "https://api.senseaudio.cn/v1/image/sync",

  buildHeaders: (creds: Credentials) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", ...(cfg().headers || {}) };
    const key = creds?.apiKey || creds?.accessToken;
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  },

  buildBody: (model: string, body: InboundImageBody): ImageRequest => {
    // The provider page's example defaults size to "auto", which upstream rejects
    // (400 invalid size) — treat it as unspecified and use the model default
    const requested = body.size && body.size !== "auto" ? body.size : undefined;
    const req: ImageRequest = {
      model,
      prompt: body.prompt,
      // Without a reference image upstream requires size; the model default keeps
      // the call valid instead of failing on a missing field
      size: requested || DEFAULT_SIZE[model] || "1024x1024",
    };
    if (typeof body.seed === "number") req.seed = body.seed;
    if (body.reference) req.reference = body.reference;
    return req;
  },

  // Upstream returns { url }; wrap it into the OpenAI data[] shape the core reads
  normalize: (responseBody: unknown) => {
    const url = (responseBody as { url?: string } | null)?.url;
    if (!url) return responseBody;
    return { created: Math.floor(Date.now() / 1000), data: [{ url }] };
  },
};
