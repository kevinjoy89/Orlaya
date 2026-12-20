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
  const saving = useRef(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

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

  const handleValidate = async () => {
    setValidating(true);
    try {
      const res = await fetch("/api/provider-nodes/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: formData.baseUrl.trim(),
          apiKey: apiKey.trim(),
          apiType: formData.apiType,
          type: config.type,
          modelId: defaultModel.trim() || undefined,
        }),
      });
      const data = await res.json();
      setValidationResult(data);
    } catch {
      setValidationResult({ valid: false, error: "Network error" });
    } finally {
      setValidating(false);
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
              onChange={(e) => setFormData({ ...formData, apiType: e.target.value })}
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
            onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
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
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={translate("Optional")}
            />
            <button
              type="button"
              className="pa-inside-btn"
              onClick={handleValidate}
              disabled={!apiKey.trim() || validating || !formData.baseUrl.trim()}
            >
              {validating ? translate("Checking...") : translate("Check")}
            </button>
          </div>
          <span className="pa-hint">{translate("Saved when you create the provider")}</span>
          {validationResult && (
            <span className={`pa-test-status ${validationResult.valid ? "is-ok" : "is-error"}`}>
              <span className="material-symbols-outlined">
                {validationResult.valid ? "check_circle" : "error"}
              </span>
              {validationResult.valid
                ? translate("Endpoint verified")
                : validationResult.error || translate("Endpoint rejected the request")}
            </span>
          )}
        </div>

        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Default model (optional)")}</span>
          <input
            aria-label={translate("Default model (optional)")}
            value={defaultModel}
            onChange={(e) => setDefaultModel(e.target.value)}
            placeholder={config.modelIdPlaceholder}
          />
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
