import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Modal, Button } from "@/shared/components";
import { translate } from "@/i18n/runtime";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

// Dual-mode modal: edit when `node` provided, add otherwise
export default function AddCustomEmbeddingModal({ isOpen, onClose, onCreated, onSaved, node }: any) {
  const isEdit = !!node;
  const [formData, setFormData] = useState({
    name: "",
    prefix: "",
    baseUrl: DEFAULT_BASE_URL,
  });
  const [submitting, setSubmitting] = useState(false);
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setValidationResult(null);
    setCheckKey("");
    setCheckModelId("");
    if (isEdit) {
      setFormData({
        name: node.name || "",
        prefix: node.prefix || "",
        baseUrl: node.baseUrl || DEFAULT_BASE_URL,
      });
    } else {
      setFormData({ name: "", prefix: "", baseUrl: DEFAULT_BASE_URL });
    }
  }, [isOpen, isEdit, node]);

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    setSubmitting(true);
    try {
      const url = isEdit ? `/api/provider-nodes/${node.id}` : "/api/provider-nodes";
      const method = isEdit ? "PUT" : "POST";
      const payload = {
        name: formData.name,
        prefix: formData.prefix,
        baseUrl: formData.baseUrl,
      };
      if (!isEdit) (payload as any).type = "custom-embedding";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok) {
        if (isEdit) onSaved?.(data.node);
        else onCreated?.(data.node);
      }
    } catch (error) {
      console.log("Error saving custom embedding node:", error);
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
          type: "custom-embedding",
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
      title={isEdit ? "Edit Custom Embedding" : "Add Custom Embedding"}
      subtitle={
        isEdit
          ? translate("Update this embedding endpoint")
          : translate("Route embedding requests to any OpenAI-compatible endpoint")
      }
      icon="scatter_plot"
      onClose={onClose}
      className="pa-modal"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Stored in the local database")}
          </span>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {translate("Cancel")}
          </Button>
          <Button
            size="sm"
            onClick={handleSubmit}
            disabled={!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim() || submitting}
          >
            {submitting
              ? (isEdit ? translate("Saving...") : translate("Creating..."))
              : (isEdit ? translate("Save") : translate("Create"))}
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
            placeholder="Voyage AI"
          />
          <span className="pa-hint">{translate("Required. A friendly label for this embedding provider")}</span>
        </div>

        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Prefix")}</span>
          <input
            value={formData.prefix}
            onChange={(e) => setFormData({ ...formData, prefix: e.target.value })}
            placeholder="voyage"
          />
          <span className="pa-hint">{translate("Used as the model ID prefix")}</span>
        </div>

        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Model ID (for Check)")}</span>
          <input
            value={checkModelId}
            onChange={(e) => setCheckModelId(e.target.value)}
            placeholder="voyage-3"
          />
          <span className="pa-hint">{translate("Required for validation")}</span>
        </div>

        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Base URL")}</span>
          <input
            value={formData.baseUrl}
            onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
            placeholder={DEFAULT_BASE_URL}
          />
          <span className="pa-hint">
            {translate("Most embedding APIs are OpenAI-compatible: Voyage, Cohere, Jina, Mistral, Together")}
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
              disabled={!checkKey || !checkModelId.trim() || validating || !formData.baseUrl.trim()}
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
                ? `${translate("Endpoint verified")}${validationResult.dimensions ? ` · ${validationResult.dimensions} ${translate("dims")}` : ""}`
                : validationResult.error || translate("Endpoint rejected the request")}
            </span>
          )}
        </div>
      </div>
    </Modal>
  );
}
