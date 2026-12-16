import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";

export default function EditCompatibleNodeModal({ isOpen, node, onSave, onClose, isAnthropic }: any) {
  const [formData, setFormData] = useState({
    name: "",
    prefix: "",
    apiType: "chat",
    baseUrl: "https://api.openai.com/v1",
  });
  const [saving, setSaving] = useState(false);
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

  useEffect(() => {
    if (node) {
      setFormData({
        name: node.name || "",
        prefix: node.prefix || "",
        apiType: node.apiType || "chat",
        baseUrl: node.baseUrl || (isAnthropic ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"),
      });
    }
  }, [node, isAnthropic]);

  const apiTypeOptions = [
    { value: "chat", label: "Chat Completions" },
    { value: "responses", label: "Responses API" },
  ];

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    setSaving(true);
    try {
      const payload = {
        name: formData.name,
        prefix: formData.prefix,
        baseUrl: formData.baseUrl,
      };
      if (!isAnthropic) {
        (payload as any).apiType = formData.apiType;
      }
      await onSave(payload);
    } finally {
      setSaving(false);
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
          type: isAnthropic ? "anthropic-compatible" : "openai-compatible",
          modelId: checkModelId.trim() || undefined
        }),
      });
      const data = await res.json();
      setValidationResult(data.valid ? "success" : "failed");
    } catch {
      setValidationResult("failed");
    } finally {
      setValidating(false);
    }
  };

  if (!node) return null;

  return (
    <Modal
      isOpen={isOpen}
      title={
        translate("Edit") + " " + (isAnthropic ? "Anthropic" : "OpenAI") + " " + translate("Compatible")
      }
      subtitle={translate("Endpoint settings for this custom node")}
      icon="tune"
      onClose={onClose}
      className="pa-modal"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Changes apply to every model using this node")}
          </span>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {translate("Cancel")}
          </Button>
          <Button
            size="sm"
            onClick={handleSubmit}
            disabled={!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim() || saving}
          >
            {saving ? translate("Saving...") : translate("Save")}
          </Button>
        </>
      }
    >
      <div className="pa-form-grid">
        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Name")}</span>
          <input
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder={(isAnthropic ? "Anthropic" : "OpenAI") + " Compatible (Prod)"}
          />
          <span className="pa-hint">{translate("Required. A friendly label for this node")}</span>
        </div>

        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Prefix")}</span>
          <input
            value={formData.prefix}
            onChange={(e) => setFormData({ ...formData, prefix: e.target.value })}
            placeholder={isAnthropic ? "ac-prod" : "oc-prod"}
          />
          <span className="pa-hint">{translate("Used as the model ID prefix")}</span>
        </div>

        {!isAnthropic && (
          <div className="pa-half flex flex-col">
            <span className="pa-field-label">{translate("API Type")}</span>
            <select
              className="pa-select"
              value={formData.apiType}
              onChange={(e) => setFormData({ ...formData, apiType: e.target.value })}
            >
              {apiTypeOptions.map((opt) => (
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
            placeholder={isAnthropic ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"}
          />
          <span className="pa-hint">
            {translate("Use the base URL (ending in /v1) for your")}{" "}
            {isAnthropic ? "Anthropic" : "OpenAI"}
            {translate("-compatible API")}
          </span>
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
            <span className={`pa-test-status ${validationResult === "success" ? "is-ok" : "is-error"}`}>
              <span className="material-symbols-outlined">
                {validationResult === "success" ? "check_circle" : "error"}
              </span>
              {validationResult === "success"
                ? translate("Endpoint verified")
                : translate("Endpoint rejected the request")}
            </span>
          )}
        </div>

        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Model ID (optional)")}</span>
          <input
            value={checkModelId}
            onChange={(e) => setCheckModelId(e.target.value)}
            placeholder={translate("e.g. my-model-id")}
          />
          <span className="pa-hint">
            {translate("If the provider lacks a /models endpoint, enter a model ID to validate via chat/completions instead")}
          </span>
        </div>
      </div>
    </Modal>
  );
}

EditCompatibleNodeModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  node: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    prefix: PropTypes.string,
    apiType: PropTypes.string,
    baseUrl: PropTypes.string,
  }),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  isAnthropic: PropTypes.bool,
};
