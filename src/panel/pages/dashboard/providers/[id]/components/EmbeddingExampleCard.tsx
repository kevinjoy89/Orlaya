import { useState, useEffect } from "react";
import { copyExampleCommand } from "@/shared/services/exampleCommand";
import { getProviderAlias, isCustomEmbeddingProvider } from "@/shared/constants/providers";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { Row } from "./exampleShared";
import { useExampleApiKey } from "@/shared/hooks/useExampleApiKey";
import { translate } from '@/i18n/runtime';


const DEFAULT_RESPONSE_EXAMPLE = `{
  "object": "list",
  "data": [{
    "object": "embedding",
    "index": 0,
    "embedding": [0.002301, -0.019212, 0.004815, -0.031249, ...]
  }],
  "model": "...",
  "usage": { "prompt_tokens": 9, "total_tokens": 9 }
}`;

export function EmbeddingExampleCard({ providerId, customAlias }: any) {
  const isCustom = isCustomEmbeddingProvider(providerId);
  const providerAlias = isCustom ? (customAlias || providerId) : getProviderAlias(providerId);
  const embeddingModels = isCustom ? [] : getModelsByProviderId(providerId).filter((m) => getModelKind(m) === "embedding");

  const [selectedModel, setSelectedModel] = useState(embeddingModels[0]?.id ?? "");
  const [input, setInput] = useState("The quick brown fox jumps over the lazy dog");
  const [dimensions, setDimensions] = useState("");
  const exampleKey = useExampleApiKey();
  // A key the user typed by hand wins over the gateway key
  const [customKey, setCustomKey] = useState("");
  const [localEndpoint, setLocalEndpoint] = useState("");
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const { copied: copiedCurl, copy: copyCurl } = useCopyToClipboard();
  const { copied: copiedRes, copy: copyRes } = useCopyToClipboard();

  useEffect(() => {
    setLocalEndpoint(window.location.origin);
  }, []);

  const endpoint = localEndpoint;
  const modelFull = selectedModel ? `${providerAlias}/${selectedModel}` : "";

  // Build request body — include dimensions only if user provided a positive number
  const buildBody = () => {
    const body = { model: modelFull, input: input.trim() };
    const dim = Number(dimensions);
    if (dimensions && Number.isFinite(dim) && dim > 0) (body as any).dimensions = dim;
    return body;
  };

  // The preview shows the masked key until the secret is fetched. The copy
  // handler fetches it first, so the copied command is actually usable.
  const buildCurlSnippet = (key: string) => `curl -X POST ${endpoint}/v1/embeddings \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${key}" \\
  -d '${JSON.stringify(buildBody())}'`;
  const curlSnippet = buildCurlSnippet(customKey.trim() || exampleKey.preview);

  const handleCopyCurl = async () => {
    await copyExampleCommand({
      build: buildCurlSnippet,
      // A key the user typed wins over the gateway key.
      ensure: async () => customKey.trim() || (await exampleKey.ensure()),
      copy: copyCurl,
      fallback: customKey.trim() || exampleKey.preview,
    });
  };

  const handleRun = async () => {
    if (!input.trim() || !modelFull) return;
    setRunning(true);
    setError("");
    setResult(null);
    const start = Date.now();
    try {
      const headers = { "Content-Type": "application/json" };
      // The secret is fetched only now, when the request is actually sent.
      const secret = customKey.trim() || (await exampleKey.ensure());
      if (secret) headers["Authorization"] = `Bearer ${secret}`;
      const res = await fetch("/api/v1/embeddings", {
        method: "POST",
        headers,
        body: JSON.stringify(buildBody()),
      });
      const latencyMs = Date.now() - start;
      const data = await res.json();
      if (!res.ok) { setError(translate(data?.error?.message || data?.error || `HTTP ${res.status}`)); return; }
      setResult({ data, latencyMs });
    } catch (e) {
      setError(translate(e.message || "Network error"));
    } finally {
      setRunning(false);
    }
  };

  // Compact embedding array: first 4 values + count
  const formatResultJson = (data) => {
    if (!data) return DEFAULT_RESPONSE_EXAMPLE;
    // 数据来自接口响应：结构异常时退回示例，避免整页崩溃
    let clone;
    try {
      clone = JSON.parse(JSON.stringify(data));
    } catch {
      return DEFAULT_RESPONSE_EXAMPLE;
    }
    (clone.data || []).forEach((item) => {
      if (Array.isArray(item.embedding) && item.embedding.length > 4) {
        item.embedding = [...item.embedding.slice(0, 4).map((v) => parseFloat(v.toFixed(6))), `... (${item.embedding.length} dims)`];
      }
    });
    return JSON.stringify(clone, null, 2);
  };

  const resultJson = result ? JSON.stringify(result.data, null, 2) : "";

  return (
    <section className="pa-card">
      <div className="pa-card-head">
        <div className="pa-card-heading">
          <h3 className="pa-card-title">{translate("Example")}</h3>
        </div>
      </div>
      <div className="pa-card-body">

      <div className="flex flex-col gap-2.5">
        {/* Model — text input for custom node, dropdown otherwise */}
        <Row label={translate("Model")}>
          {isCustom ? (
            <input
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              placeholder={translate("e.g. voyage-3, embed-english-v3.0, text-embedding-3-small")}
              className="w-full font-mono"
            />
          ) : (
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="w-full"
            >
              {embeddingModels.map((m) => (
                <option key={m.id} value={m.id}>{m.name || m.id}</option>
              ))}
            </select>
          )}
        </Row>

        {/* Endpoint */}
        <Row label={translate("Endpoint")}>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <input
              value={endpoint}
              onChange={(e) => setLocalEndpoint(e.target.value)}
              className="w-full min-w-0 flex-1 font-mono"
              placeholder="http://localhost:3000"
            />
          </div>
        </Row>

        {/* API Key */}
        <Row label={translate("API Key")}>
          <div className="flex w-full items-center gap-2">
            <input
              type="password"
              value={customKey || exampleKey.secret}
              onChange={(e) => setCustomKey(e.target.value)}
              placeholder={exampleKey.masked || translate("sk-...")}
              className="w-full min-w-0 flex-1 font-mono"
            />
            {exampleKey.keyId && !customKey && (
              <button
                type="button"
                onClick={() => (exampleKey.secret ? exampleKey.hide() : exampleKey.reveal())}
                className="pa-example-clear"
                title={exampleKey.secret ? translate("Hide key") : translate("Show key")}
              >
                <span className="material-symbols-outlined text-[14px]">
                  {exampleKey.secret ? "visibility_off" : "visibility"}
                </span>
              </button>
            )}
          </div>
        </Row>

        {/* Input */}
        <Row label={translate("Input")}>
          <div className="relative">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              className="w-full pr-7"
            />
            {input && (
              <button
                type="button"
                onClick={() => setInput("")}
                className="pa-example-clear"
              >
                <span className="material-symbols-outlined text-[14px]">close</span>
              </button>
            )}
          </div>
        </Row>

        {/* Dimensions (optional) — truncate embedding vector length */}
        <Row label={translate("Dimensions")}>
          <input
            type="number"
            min="1"
            value={dimensions}
            onChange={(e) => setDimensions(e.target.value)}
            placeholder={translate("optional, e.g. 512, 1024 (leave empty for default)")}
            className="w-full"
          />
        </Row>

        {/* Curl + Run */}
        <div className="mt-1">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
            <span className="pa-example-label">{translate("Request")}</span>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
              <button
                onClick={handleCopyCurl}
                className="pa-example-copy"
              >
                <span className="material-symbols-outlined text-[14px]">{copiedCurl ? "check" : "content_copy"}</span>
                {copiedCurl ? translate("Copied") : translate("Copy")}
              </button>
              <button
                onClick={handleRun}
                disabled={running || !input.trim() || !modelFull}
                className="pa-btn pa-btn-primary pa-example-run"
              >
                <span className="material-symbols-outlined text-[14px]" style={running ? { animation: "spin 1s linear infinite" } : undefined}>
                  play_arrow
                </span>
                {running ? translate("Running...") : translate("Run")}
              </button>
            </div>
          </div>
          <pre className="pa-code">{curlSnippet}</pre>
        </div>

        {/* Error */}
        {error && <p className="pa-example-error">{error}</p>}

        {/* Response — default example or real result */}
        <div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
            <span className="pa-example-label">
              {translate("Response")} {result && <span className="font-normal normal-case">&#9889; {result.latencyMs}ms</span>}
            </span>
            {result && (
              <button
                onClick={() => copyRes(resultJson)}
                className="pa-example-copy"
              >
                <span className="material-symbols-outlined text-[14px]">{copiedRes ? "check" : "content_copy"}</span>
                {copiedRes ? translate("Copied") : translate("Copy")}
              </button>
            )}
          </div>
          <pre className="pa-code opacity-70">
            {formatResultJson(result?.data)}
          </pre>
        </div>
      </div>
      </div>
    </section>
  );
}
