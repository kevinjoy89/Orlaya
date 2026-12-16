import { useState, useEffect } from "react";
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
    errorLabel: "OpenAI Compatible",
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
    errorLabel: "Anthropic Compatible",
    hasApiType: false,
  },
};

const API_TYPE_OPTIONS = [
  { value: "chat", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
];

function AddCompatibleModal({ variant, isOpen, onClose, onCreated }: any) {
  const config = VARIANT_CONFIG[variant];
  const initialFormData = () => ({
    name: "",
    prefix: "",
    ...(config.hasApiType ? { apiType: "chat" } : {}),
    baseUrl: config.defaultBaseUrl,
  });

  const [formData, setFormData] = useState(initialFormData);
  const [submitting, setSubmitting] = useState(false);
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

  // openai: reset baseUrl when apiType changes; anthropic: reset checks when opened
  useEffect(() => {
    if (config.hasApiType) {
      setFormData((prev) => ({ ...prev, baseUrl: config.defaultBaseUrl }));
    } else if (isOpen) {
      setValidationResult(null);
      setCheckKey("");
      setCheckModelId("");
    }
  }, [config.hasApiType ? formData.apiType : isOpen]);

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/provider-nodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.name,
          prefix: formData.prefix,
          ...(config.hasApiType ? { apiType: formData.apiType } : {}),
          baseUrl: formData.baseUrl,
          type: config.type,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        onCreated(data.node);
        setFormData(initialFormData());
        setCheckKey("");
        setValidationResult(null);
      }
    } catch (error) {
      console.log(`Error creating ${config.errorLabel} node:`, error);
    } finally {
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
          baseUrl: formData.baseUrl,
          apiKey: checkKey,
          type: config.type,
          modelId: checkModelId.trim() || undefined,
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
      isOpen={isOpen}
      title={config.title}
      subtitle={config.subtitle}
      icon={config.icon}
      onClose={onClose}
      className="pa-modal"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Stored in the local database")}
          </span>
          <Button onClick={onClose} variant="ghost">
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
      <div className="pa-form-grid">
        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Name")}</span>
          <input
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder={config.namePlaceholder}
          />
          <span className="pa-hint">{translate("Required. A friendly label for this node")}</span>
        </div>

        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Prefix")}</span>
          <input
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
            value={formData.baseUrl}
            onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
            placeholder={config.defaultBaseUrl}
          />
          <span className="pa-hint">{translate(config.baseUrlHint)}</span>
        </div>

        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("API Key (for Check)")}</span>
          <div className="pa-input-wrap">
            <input
              type="password"
              value={checkKey}
              onChange={(e) => setCheckKey(e.target.value)}
              placeholder={translate("Optional — only used to verify the endpoint")}
            />
            <button
              type="button"
              className="pa-inside-btn"
              onClick={handleValidate}
              disabled={!checkKey || validating || !formData.baseUrl.trim()}
            >
              {validating ? translate("Checking...") : translate("Check")}
            </button>
          </div>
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
          <span className="pa-field-label">{translate("Model ID (optional)")}</span>
          <input
            value={checkModelId}
            onChange={(e) => setCheckModelId(e.target.value)}
            placeholder={config.modelIdPlaceholder}
          />
          <span className="pa-hint">
            {translate("If the provider lacks a /models endpoint, enter a model ID to validate via chat/completions instead")}
          </span>
        </div>
      </div>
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
