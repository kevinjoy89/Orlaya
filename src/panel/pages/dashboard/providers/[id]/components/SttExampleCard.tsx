import { useState, useEffect } from "react";
import { copyExampleCommand } from "@/shared/services/exampleCommand";
import { getProviderAlias } from "@/shared/constants/providers";
import { getModelKind } from "@/shared/constants/models";
import { getModelsByProviderId } from "@/shared/constants/models";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { Row } from "./exampleShared";
import { useExampleApiKey } from "@/shared/hooks/useExampleApiKey";
import { translate } from "@/i18n/runtime";

export function SttExampleCard({ providerId }: any) {
  const providerAlias = getProviderAlias(providerId);
  const builtinSttModels = getModelsByProviderId(providerId).filter((m) => getModelKind(m) === "stt");
  const [customSttModels, setCustomSttModels] = useState([]);
  const sttModels = [...builtinSttModels, ...customSttModels];

  const [selectedModel, setSelectedModel] = useState(builtinSttModels[0]?.id ?? "");
  const selectedModelObj = sttModels.find((m) => m.id === selectedModel);
  const allowedParams = Array.isArray(selectedModelObj?.params) ? selectedModelObj.params : [];

  const [audioFile, setAudioFile] = useState(null);
  const [language, setLanguage] = useState("");
  const [prompt, setPrompt] = useState("");
  const [responseFormat, setResponseFormat] = useState("json");
  const [temperature, setTemperature] = useState("");
  const [granularity, setGranularity] = useState("");
  const [tagAudioEvents, setTagAudioEvents] = useState(false);
  const [diarize, setDiarize] = useState(false);
  const [numSpeakers, setNumSpeakers] = useState("");
  const exampleKey = useExampleApiKey();
  const [localEndpoint, setLocalEndpoint] = useState("");
  const [result, setResult] = useState(null);
  const [latency, setLatency] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const { copied: copiedCurl, copy: copyCurl } = useCopyToClipboard();
  const { copied: copiedRes, copy: copyRes } = useCopyToClipboard();

  useEffect(() => {
    setLocalEndpoint(window.location.origin);
    const loadCustom = () => {
      fetch("/api/models/custom", { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => {
          const list = (d.models || []).filter((m) => getModelKind(m) === "stt" && m.providerAlias === providerAlias);
          setCustomSttModels(list);
        })
        .catch(() => {});
    };
    loadCustom();
    window.addEventListener("focus", loadCustom);
    window.addEventListener("customModelChanged", loadCustom);
    return () => {
      window.removeEventListener("focus", loadCustom);
      window.removeEventListener("customModelChanged", loadCustom);
    };
  }, [providerAlias]);

  const endpoint = localEndpoint;
  const modelFull = selectedModel ? `${providerAlias}/${selectedModel}` : "";

  // The preview shows the masked key until the secret is fetched. The copy
  // handler fetches it first, so the copied command is actually usable.
  const buildCurlSnippet = (key: string) => `curl -X POST ${endpoint}/v1/audio/transcriptions \\
  -H "Authorization: Bearer ${key}" \\
  -F "file=@${audioFile?.name || "audio.mp3"}" \\
  -F "model=${modelFull}"${allowedParams.includes("language") && language ? ` \\\n  -F "language=${language}"` : ""}${allowedParams.includes("response_format") ? ` \\\n  -F "response_format=${responseFormat}"` : ""}${allowedParams.includes("temperature") && temperature ? ` \\\n  -F "temperature=${temperature}"` : ""}${allowedParams.includes("prompt") && prompt ? ` \\\n  -F "prompt=${prompt}"` : ""}${allowedParams.includes("timestamps_granularity") && granularity ? ` \\\n  -F "timestamps_granularity=${granularity}"` : ""}${allowedParams.includes("tag_audio_events") && tagAudioEvents ? ` \\\n  -F "tag_audio_events=true"` : ""}${allowedParams.includes("diarize") && diarize ? ` \\\n  -F "diarize=true"` : ""}${allowedParams.includes("num_speakers") && !diarize && numSpeakers ? ` \\\n  -F "num_speakers=${numSpeakers}"` : ""}`;
  const curlSnippet = buildCurlSnippet(exampleKey.preview);

  const handleCopyCurl = async () => {
    await copyExampleCommand({
      build: buildCurlSnippet,
      ensure: exampleKey.ensure,
      copy: copyCurl,
      fallback: exampleKey.preview,
    });
  };

  const handleRun = async () => {
    if (!audioFile || !modelFull) return;
    setRunning(true);
    setError("");
    setResult(null);
    const start = Date.now();
    try {
      const fd = new FormData();
      fd.append("file", audioFile);
      fd.append("model", modelFull);
      if (allowedParams.includes("language") && language) fd.append("language", language);
      if (allowedParams.includes("response_format")) fd.append("response_format", responseFormat);
      if (allowedParams.includes("temperature") && temperature) fd.append("temperature", temperature);
      if (allowedParams.includes("prompt") && prompt) fd.append("prompt", prompt);
      if (allowedParams.includes("timestamps_granularity") && granularity) {
        fd.append("timestamps_granularity", granularity);
      }
      if (allowedParams.includes("tag_audio_events") && tagAudioEvents) {
        fd.append("tag_audio_events", "true");
      }
      // diarize and num_speakers are mutually exclusive upstream — only one goes out.
      if (allowedParams.includes("diarize") && diarize) {
        fd.append("diarize", "true");
      } else if (allowedParams.includes("num_speakers") && numSpeakers) {
        fd.append("num_speakers", numSpeakers);
      }

      const headers = {};
      // The secret is fetched only now, when the request is actually sent.
      const secret = await exampleKey.ensure();
      if (secret) headers["Authorization"] = `Bearer ${secret}`;
      const res = await fetch("/api/v1/audio/transcriptions", { method: "POST", headers, body: fd });
      setLatency(Date.now() - start);
      const ct = res.headers.get("content-type") || "";
      const data = ct.includes("application/json") ? await res.json() : await res.text();
      if (!res.ok) {
        setError(translate(data?.error?.message || data?.error || data || `HTTP ${res.status}`));
        return;
      }
      setResult(data);
    } catch (e) {
      setError(translate(e.message || "Network error"));
    } finally {
      setRunning(false);
    }
  };

  const resultStr = typeof result === "string" ? result : (result ? JSON.stringify(result, null, 2) : `{\n  "text": "Hello world..."\n}`);

  return (
    <section className="pa-card">
      <div className="pa-card-head">
        <div className="pa-card-heading">
          <h3 className="pa-card-title">{translate("Example")}</h3>
        </div>
      </div>
      <div className="pa-card-body">
      <div className="flex flex-col gap-2.5">
        {/* Model */}
        {sttModels.length > 0 ? (
          <Row label={translate("Model")}>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="w-full"
            >
              {sttModels.map((m) => (
                <option key={m.id} value={m.id}>{m.name || m.id}</option>
              ))}
            </select>
          </Row>
        ) : (
          <Row label={translate("Model")}>
            <input
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              placeholder={translate("Enter model id")}
              className="w-full font-mono"
            />
          </Row>
        )}

        {/* Endpoint */}
        <Row label={translate("Endpoint")}>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <span className="w-full min-w-0 flex-1 pa-mono-box truncate">
              {endpoint}/v1/audio/transcriptions
            </span>
          </div>
        </Row>

        {/* API Key */}
        <Row label={translate("API Key")}>
          <div className="flex w-full items-center gap-2">
            <span className="pa-mono-box truncate block flex-1">
              {exampleKey.display
                ? exampleKey.display
                : <span className="pa-example-muted">{translate("No key configured")}</span>}
            </span>
            {exampleKey.keyId && (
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

        {/* Audio file */}
        <Row label={translate("Audio File")}>
          <div className="flex flex-col gap-2">
            <input
              type="file"
              accept="audio/*,video/mp4,.m4a,.mp3,.wav,.ogg,.flac,.webm,.opus"
              onChange={(e) => setAudioFile(e.target.files?.[0] || null)}
              className="pa-file-input"
            />
            {audioFile && (
              <span className="pa-example-file-name">
                {audioFile.name} · {(audioFile.size / 1024).toFixed(1)} KB
              </span>
            )}
          </div>
        </Row>

        {/* Language (if model supports) */}
        {allowedParams.includes("language") && (
          <Row label={translate("Language")}>
            <input
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              placeholder={translate("e.g. en, vi, ja (auto-detect if empty)")}
              className="w-full font-mono"
            />
          </Row>
        )}

        {/* Prompt (if model supports) */}
        {allowedParams.includes("prompt") && (
          <Row label={translate("Prompt")}>
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={translate("optional context to improve accuracy")}
              className="w-full"
            />
          </Row>
        )}

        {/* Temperature (if model supports) */}
        {allowedParams.includes("temperature") && (
          <Row label={translate("Temperature")}>
            <input
              type="number"
              step="0.1"
              min="0"
              max="1"
              value={temperature}
              onChange={(e) => setTemperature(e.target.value)}
              placeholder={translate("0 - 1 (default 0)")}
              className="w-full"
            />
          </Row>
        )}

        {/* Response format (if model supports) */}
        {allowedParams.includes("response_format") && (
          <Row label={translate("Response Format")}>
            <select
              value={responseFormat}
              onChange={(e) => setResponseFormat(e.target.value)}
              className="w-full"
            >
              <option value="json">json</option>
              <option value="text">text</option>
              <option value="srt">srt</option>
              <option value="verbose_json">verbose_json</option>
              <option value="vtt">vtt</option>
            </select>
          </Row>
        )}

        {/* Scribe-style extras — shown only when the model declares the param */}
        {allowedParams.includes("timestamps_granularity") && (
          <Row label={translate("Timestamps")}>
            <select
              value={granularity}
              onChange={(e) => setGranularity(e.target.value)}
              className="w-full"
            >
              <option value="">{translate("provider default")}</option>
              <option value="word">{translate("word")}</option>
              <option value="character">{translate("character")}</option>
              <option value="none">{translate("none")}</option>
            </select>
          </Row>
        )}

        {allowedParams.includes("tag_audio_events") && (
          <Row label={translate("Tag audio events")}>
            <label className="pa-check-row">
              <input
                type="checkbox"
                checked={tagAudioEvents}
                onChange={(e) => setTagAudioEvents(e.target.checked)}
                className="accent-primary"
              />
              <span>{translate("Label non-speech sounds as [laughter], [applause], ...")}</span>
            </label>
          </Row>
        )}

        {allowedParams.includes("diarize") && (
          <Row label={translate("Speaker labels")}>
            <label className="pa-check-row">
              <input
                type="checkbox"
                checked={diarize}
                onChange={(e) => setDiarize(e.target.checked)}
                className="accent-primary"
              />
              <span>{translate("Detect speakers automatically (overrides speaker count)")}</span>
            </label>
          </Row>
        )}

        {allowedParams.includes("num_speakers") && (
          <Row label={translate("Speaker count")}>
            <input
              type="number"
              step="1"
              min="1"
              max="32"
              value={numSpeakers}
              onChange={(e) => setNumSpeakers(e.target.value)}
              disabled={diarize}
              placeholder={translate("auto-detect")}
              className="w-full"
            />
          </Row>
        )}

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
                disabled={running || !audioFile || !modelFull}
                className="pa-btn pa-btn-primary pa-example-run"
              >
                <span className="material-symbols-outlined text-[14px]" style={running ? { animation: "spin 1s linear infinite" } : undefined}>
                  play_arrow
                </span>
                {running ? translate("Transcribing...") : translate("Run")}
              </button>
            </div>
          </div>
          <pre className="pa-code">{curlSnippet}</pre>
        </div>

        {error && <p className="pa-example-error">{error}</p>}

        {/* Response */}
        <div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
            <span className="pa-example-label">
              {translate("Response")} {result && latency && <span className="font-normal normal-case">&#9889; {latency}ms</span>}
            </span>
            {result && (
              <button
                onClick={() => copyRes(resultStr)}
                className="pa-example-copy"
              >
                <span className="material-symbols-outlined text-[14px]">{copiedRes ? "check" : "content_copy"}</span>
                {copiedRes ? translate("Copied") : translate("Copy")}
              </button>
            )}
          </div>
          <pre className="pa-code opacity-70">
            {resultStr}
          </pre>
        </div>
      </div>
      </div>
    </section>
  );
}
