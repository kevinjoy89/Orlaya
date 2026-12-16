// OpenAI-compatible embeddings adapter (most providers)
import { bearerAuth } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { applyClientIdentityHeaders } from "../../utils/clientIdentity.js";

// media-only providers without a registry file keep URL here; rest derive from registry media.embeddingConfig.baseUrl
const ENDPOINTS = {
  "jina-ai": "https://api.jina.ai/v1/embeddings",
};

const embedCfg = (id) => PROVIDER_MEDIA[id]?.embeddingConfig || {};
const embedUrl = (id) => embedCfg(id).baseUrl || ENDPOINTS[id];

export default function createOpenAIEmbeddingAdapter(providerId) {
  const cfg = embedCfg(providerId);
  return {
    buildUrl: () => embedUrl(providerId),
    buildHeaders: (creds) => {
      const headers = { "Content-Type": "application/json", ...bearerAuth(creds), ...(cfg.headers || {}) };
      applyClientIdentityHeaders(headers, providerId, creds);
      return headers;
    },
    buildBody: (model, { input, encoding_format, dimensions }: any) => {
      const body = { model, input };
      if (encoding_format) (body as any).encoding_format = encoding_format;
      if (dimensions != null && dimensions !== "") {
        const dim = Number(dimensions);
        if (Number.isFinite(dim) && dim > 0) (body as any).dimensions = dim;
      }
      return body;
    },
    normalize: (responseBody) => responseBody,
  };
}
