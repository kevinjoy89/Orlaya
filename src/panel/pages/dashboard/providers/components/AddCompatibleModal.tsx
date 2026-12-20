import { v4 as uuidv4 } from "uuid";
import { useState, useRef } from "react";
import PropTypes from "prop-types";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";

const VARIANT_CONFIG = {
  openai: {
    title: "Add OpenAI Compatible",
    subtitle: "Route traffic to any OpenAI-compatible endpoint",
    icon: "hub",
    type: "openai-compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    namePlaceholder: "OpenAI Compatible (Prod)",
    prefixPlaceholder: "oc-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your OpenAI-compatible API.",
    modelIdPlaceholder: "e.g. gpt-4, claude-3-opus",
    hasApiType: true,
  },
  anthropic: {
    title: "Add Anthropic Compatible",
    subtitle: "Route traffic to any Anthropic-compatible endpoint",
    icon: "hub",
    type: "anthropic-compatible",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    namePlaceholder: "Anthropic Compatible (Prod)",
    prefixPlaceholder: "ac-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your Anthropic-compatible API. The system will append /messages.",
    modelIdPlaceholder: "e.g. claude-3-opus",
    hasApiType: false,
  },
};

const API_TYPE_OPTIONS = [
  { value: "chat", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
];

function AddCompatibleModal({ variant, isOpen, onClose, onCreated }: any) {
  return isOpen ? (
    <CompatibleForm key={variant} config={VARIANT_CONFIG[variant]} onClose={onClose} onCreated={onCreated} />
  ) : null;
}

/**
 * Keep draft credentials alive only for the current dialog session
 * @param props Protocol settings and completion callbacks
 * @return Active provider form
 */
function CompatibleForm({ config, onClose, onCreated }: any) {
  const initialFormData = () => ({
    name: "",
    prefix: "",
    ...(config.hasApiType ? { apiType: "chat" } : {}),
    baseUrl: config.defaultBaseUrl,
  });

  const [formData, setFormData] = useState(initialFormData);
  const [requestId] = useState(() => uuidv4());
  const saving = useRef(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [pending, setPending] = useState<"check" | "models" | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const matches = models.filter(id => id.toLowerCase().includes(search.trim().toLowerCase()));
  const [validationResult, setValidationResult] = useState<"valid" | "listed" | "empty" | "error" | "listingError" | null>(null);
  const verified = validationResult === "valid" || validationResult === "listed" || validationResult === "empty";

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    if (saving.current) return;
    saving.current = true;
    setSaveFailed(false);
    setSubmitting(true);
    try {
      const res = await fetch("/api/provider-nodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId,
          name: formData.name,
          prefix: formData.prefix,
          ...(config.hasApiType ? { apiType: formData.apiType } : {}),
          baseUrl: formData.baseUrl.trim(),
          type: config.type,
          apiKey: apiKey.trim() || undefined,
          defaultModel: apiKey.trim() ? defaultModel.trim() || undefined : undefined,
        }),
      });
      if (!res.ok) {
        setSaveFailed(true);
        return;
      }
      const { node } = await res.json();
      onCreated(node);
    } catch {
      setSaveFailed(true);
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  const revision = useRef(0);

  /**
   * Discard model-dependent checks while retaining discovery results
   * @param value Typed or selected model ID
   */
  const changeModel = (value: string) => {
    setDefaultModel(value);
    if (pending === "check") {
      revision.current++;
      setPending(null);
    }
    if (validationResult === "valid" || validationResult === "error") setValidationResult(null);
  };

  /** Invalidate in-flight probes even if the user returns to the original input */
  const invalidateEndpoint = () => {
    revision.current++;
    setPending(null);
    setValidationResult(null);
    setModels([]);
    setSearch("");
  };

  /**
   * Probe the current draft without saving credentials
   * @param includeModels Restrict the probe to model discovery
   * @return Completion of this probe
   */
  const handleValidate = async (includeModels = false) => {
    const request = ++revision.current;
    setPending(includeModels ? "models" : "check");
    setValidationResult(null);
    if (includeModels) {
      setModels([]);
      setSearch("");
    }
    try {
      const res = await fetch("/api/provider-nodes/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: formData.baseUrl.trim(),
          apiKey: apiKey.trim(),
          apiType: formData.apiType,
          type: config.type,
          includeModels,
          modelId: includeModels ? undefined : defaultModel.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (request !== revision.current) return;
      if (!res.ok || !data.valid || (includeModels && !Array.isArray(data.models))) {
        setValidationResult(includeModels ? "listingError" : "error");
        return;
      }
      if (includeModels) setModels(data.models);
      setValidationResult(includeModels ? (data.models.length ? "listed" : "empty") : "valid");
    } catch {
      if (request !== revision.current) return;
      setValidationResult(includeModels ? "listingError" : "error");
    } finally {
      if (request === revision.current) setPending(null);
    }
  };

  return (
    <Modal
      isOpen
      title={config.title}
      subtitle={config.subtitle}
      icon={config.icon}
      onClose={() => { if (!saving.current) onClose(); }}
      className="pa-modal"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Stored in the local database")}
          </span>
          <Button onClick={onClose} disabled={submitting} variant="ghost">
            {translate("Cancel")}
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={
              !formData.name.trim() ||
              !formData.prefix.trim() ||
              !formData.baseUrl.trim() ||
              submitting
            }
          >
            {submitting ? translate("Creating...") : translate("Create")}
          </Button>
        </>
      }
    >
      <fieldset disabled={submitting} className="pa-form-grid">
        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Name")}</span>
          <input
            aria-label={translate("Name")}
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder={config.namePlaceholder}
          />
          <span className="pa-hint">{translate("Required. A friendly label for this node")}</span>
        </div>

        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Prefix")}</span>
          <input
            aria-label={translate("Prefix")}
            value={formData.prefix}
            onChange={(e) => setFormData({ ...formData, prefix: e.target.value })}
            placeholder={config.prefixPlaceholder}
          />
          <span className="pa-hint">{translate("Used as the model ID prefix")}</span>
        </div>

        {config.hasApiType && (
          <div className="pa-half flex flex-col">
            <span className="pa-field-label">{translate("API Type")}</span>
            <select
              className="pa-select"
              value={formData.apiType}
              onChange={(e) => { invalidateEndpoint(); setFormData({ ...formData, apiType: e.target.value }); }}
            >
              {API_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <span className="pa-hint">{translate("Request shape for this endpoint")}</span>
          </div>
        )}

        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Base URL")}</span>
          <input
            aria-label={translate("Base URL")}
            value={formData.baseUrl}
            onChange={(e) => { invalidateEndpoint(); setFormData({ ...formData, baseUrl: e.target.value }); }}
            placeholder={config.defaultBaseUrl}
          />
          <span className="pa-hint">{translate(config.baseUrlHint)}</span>
        </div>

        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Provider API key (optional)")}</span>
          <div className="pa-input-wrap">
            <input
              type="password"
              aria-label={translate("Provider API key (optional)")}
              value={apiKey}
              onChange={(e) => { invalidateEndpoint(); setApiKey(e.target.value); }}
              placeholder={translate("Optional")}
            />
            <button
              type="button"
              className="pa-inside-btn"
              onClick={() => handleValidate()}
              disabled={!apiKey.trim() || !!pending || !formData.baseUrl.trim()}
            >
              {pending === "check" ? translate("Checking...") : translate("Verify")}
            </button>
          </div>
          <span className="pa-hint">{translate("Saved when you create the provider")}</span>
          {validationResult && (
            <span className={`pa-test-status ${verified ? "is-ok" : "is-error"}`}>
              <span className="material-symbols-outlined">
                {verified ? "check_circle" : "error"}
              </span>
              {verified
                ? translate("Endpoint verified")
                : validationResult === "listingError"
                  ? translate("Failed to fetch models")
                  : translate("Endpoint rejected the request")}
            </span>
          )}
        </div>

        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Default model (optional)")}</span>
          <div className="pa-input-wrap">
            <input
              aria-label={translate("Default model (optional)")}
              value={defaultModel}
              onChange={(e) => changeModel(e.target.value)}
              placeholder={config.modelIdPlaceholder}
            />
            <button
              type="button"
              className="pa-inside-btn"
              onClick={() => handleValidate(true)}
              disabled={!apiKey.trim() || !!pending || !formData.baseUrl.trim()}
            >
              {pending === "models" ? translate("Fetching...") : translate("Fetch models")}
            </button>
          </div>
          {validationResult === "empty" && <span className="pa-hint">{translate("No models returned")}</span>}
          {models.length > 0 && (
            <div className="mt-2 flex flex-col gap-1">
              <input
                type="search"
                aria-label={translate("Search models")}
                placeholder={translate("Search models")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="max-h-32 overflow-y-auto">
                {matches.map(id => (
                  <button
                    key={id}
                    type="button"
                    className="block w-full truncate rounded px-2 py-1 text-left hover:bg-black/10"
                    aria-pressed={defaultModel === id}
                    title={id}
                    onClick={() => changeModel(id)}
                  >
                    {id}
                  </button>
                ))}
                {!matches.length && <span className="pa-hint">{translate("No models found")}</span>}
              </div>
            </div>
          )}
          <span className="pa-hint">
            {translate("If model listing is unavailable, enter a model ID to send a test request.")}
          </span>
        </div>
        {saveFailed && (
          <span role="alert" className="pa-full pa-test-status is-error">
            {translate("Could not save the provider. Check the settings and try again.")}
          </span>
        )}
      </fieldset>
    </Modal>
  );
}

AddCompatibleModal.propTypes = {
  variant: PropTypes.oneOf(["openai", "anthropic"]).isRequired,
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onCreated: PropTypes.func.isRequired,
};

export default AddCompatibleModal;
