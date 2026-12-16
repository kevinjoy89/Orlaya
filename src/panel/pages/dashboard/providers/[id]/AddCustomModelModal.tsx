import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Button, Modal, Toggle } from "@/shared/components";
import { CAPACITY_META, STT_TRANSPORT_META, STT_TRANSPORTS } from "@/shared/constants/models";
import { translate } from "@/i18n/runtime";

const defaultCaps = () => ({
  ...Object.fromEntries(Object.keys(CAPACITY_META).map((key) => [key, false])),
  stt: false,
});

export default function AddCustomModelModal({
  isOpen,
  providerAlias,
  providerDisplayAlias,
  editModel = null,
  onSave,
  onClose,
}: any) {
  const isEditing = Boolean(editModel?.id);
  const [modelId, setModelId] = useState("");
  const [caps, setCaps] = useState<any>(defaultCaps);
  const [contextWindow, setContextWindow] = useState("");
  const [maxOutput, setMaxOutput] = useState("");
  const [testStatus, setTestStatus] = useState<string | null>(null); // null | "testing" | "ok" | "error"
  const [testError, setTestError] = useState("");
  const [saving, setSaving] = useState(false);
  // Realtime dispatch marker for the transport select; "" = provider default REST.
  const [transport, setTransport] = useState("");

  // Reset or hydrate state when modal opens
  useEffect(() => {
    if (!isOpen) return;
    if (editModel?.id) {
      setModelId(editModel.id);
      setCaps({
        vision: Boolean(editModel.caps?.vision),
        reasoning: Boolean(editModel.caps?.reasoning),
        stt: editModel.type === "stt",
      });
      const storedCtx = editModel.storedCaps?.contextWindow;
      const storedOut = editModel.storedCaps?.maxOutput;
      setContextWindow(storedCtx ? String(storedCtx) : "");
      setMaxOutput(storedOut ? String(storedOut) : "");
      setTransport(editModel.transport || "");
    } else {
      setModelId("");
      setCaps(defaultCaps());
      setContextWindow("");
      setMaxOutput("");
      setTransport("");
    }
    setTestStatus(null);
    setTestError("");
  }, [isOpen, editModel]);

  // Strip provider's own alias prefix (e.g. "cc/model" -> "model" for cc provider)
  const stripAlias = (id: string) => {
    const prefix = providerAlias + "/";
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
  };

  const handleTest = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId) return;
    setTestStatus("testing");
    setTestError("");
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: providerAlias + "/" + cleanId, kind: caps.stt ? "stt" : "llm" }),
      });
      const data = await res.json();
      setTestStatus(data.ok ? "ok" : "error");
      setTestError(data.error ? translate(data.error) : "");
    } catch (err: any) {
      setTestStatus("error");
      setTestError(translate(err.message));
    }
  };

  const parsePositiveInt = (raw: string) => {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return undefined;
    const num = Number(trimmed);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : undefined;
  };

  const handleSave = async () => {
    const cleanId = isEditing ? editModel.id : stripAlias(modelId.trim());
    if (!cleanId || saving) return;
    setSaving(true);
    try {
      const parsedCtx = parsePositiveInt(contextWindow);
      const parsedOut = parsePositiveInt(maxOutput);
      const payloadCaps = {
        ...caps,
        ...(parsedCtx ? { contextWindow: parsedCtx } : {}),
        ...(parsedOut ? { maxOutput: parsedOut } : {}),
      };
      // caps.stt is UI-only; the parent save flow derives the model type from
      // it and forwards the pinned transport (null unless the caller picked one).
      await onSave(cleanId, payloadCaps, caps.stt ? transport : null);
    } catch (err: any) {
      alert(err?.message || "Failed to save model capabilities");
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: any) => {
    if (e.key === "Enter" && !isEditing) handleTest();
  };

  // The card is a div so the inner Toggle keeps its own switch semantics; a
  // click that lands on the switch itself must not toggle twice.
  const toggleCap = (key: string, event: any) => {
    if (event && event.target && event.target.closest('[role="switch"]')) return;
    setCaps((prev: any) => ({ ...prev, [key]: !prev[key] }));
    if (key === "stt" && caps.stt) setTransport("");
  };

  return (
    <Modal
      isOpen={isOpen}
      title={isEditing ? translate("Edit Model Capabilities") : translate("Add Custom Model")}
      subtitle={isEditing
        ? `${providerDisplayAlias}/${editModel.id}`
        : translate(`Passed through to ${providerDisplayAlias} as-is`)}
      icon={isEditing ? "tune" : "layers"}
      onClose={onClose}
      className="pa-modal pa-w-520"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Saved to the local database")}
          </span>
          <Button variant="ghost" size="sm" onClick={onClose}>{translate("Cancel")}</Button>
          <Button size="sm" onClick={handleSave} disabled={(!isEditing && !modelId.trim()) || saving}>
            {saving
              ? (isEditing ? translate("Saving...") : translate("Adding..."))
              : (isEditing ? translate("Save Changes") : translate("Add Model"))}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div>
          <label className="pa-field-label">{translate("Model ID")}</label>
          <div className="pa-input-wrap">
            <input
              type="text"
              value={modelId}
              disabled={isEditing}
              onChange={(e) => { setModelId(e.target.value); setTestStatus(null); setTestError(""); }}
              onKeyDown={handleKeyDown}
              placeholder={translate("e.g. claude-opus-4-5")}
              autoFocus={!isEditing}
            />
            <button
              type="button"
              className="pa-inside-btn"
              onClick={handleTest}
              disabled={!modelId.trim() || testStatus === "testing"}
            >
              {testStatus === "testing" ? translate("Testing...") : translate("Test")}
            </button>
          </div>
          <div className="pa-test-status">
            <span className="material-symbols-outlined">info</span>
            <span>{translate("Sent to provider as")}</span>
            <code>{stripAlias(modelId.trim()) || "model-id"}</code>
          </div>
          {testStatus === "ok" && (
            <div className="pa-test-status is-ok">
              <span className="material-symbols-outlined">check_circle</span>
              {translate("Model is reachable")}
            </div>
          )}
          {testStatus === "error" && (
            <div className="pa-test-status is-error">
              <span className="material-symbols-outlined">cancel</span>
              {testError || translate("Model not reachable")}
            </div>
          )}
        </div>

        <div className="pa-divider" />

        <div>
          <span className="pa-field-label">{translate("Capabilities")}</span>
          <div className="pa-cap-grid">
            {Object.entries(CAPACITY_META).map(([key, meta]) => (
              <div
                key={key}
                className={"pa-cap-card" + (caps[key] ? " is-on" : "")}
                onClick={(event) => toggleCap(key, event)}
              >
                <Toggle
                  checked={!!caps[key]}
                  onChange={(v) => setCaps((prev: any) => ({ ...prev, [key]: v }))}
                  size="sm"
                  aria-label={translate(meta.label)}
                />
                <span>
                  <span className="pa-cap-title">{translate(meta.label)}</span>
                  <span className="pa-cap-desc">{translate(meta.desc)}</span>
                </span>
              </div>
            ))}
            {/* STT is a model TYPE, not a chat capability: the save flow turns this
                flag into type "stt" (the API honours a transport only on stt
                records). The select pins the realtime dispatch marker persisted
                with the model; the whitelist is the shared STT_TRANSPORT_META. */}
            <div
              className={"pa-cap-card" + (caps.stt ? " is-on" : "")}
              onClick={(event) => toggleCap("stt", event)}
            >
              <Toggle
                checked={!!caps.stt}
                onChange={(v) => { setCaps((prev: any) => ({ ...prev, stt: v })); if (!v) setTransport(""); }}
                size="sm"
                aria-label={translate("Speech to text")}
              />
              <span>
                <span className="pa-cap-title">{translate("Speech to text")}</span>
                <span className="pa-cap-desc">{translate("Transcribes audio via /v1/audio/transcriptions")}</span>
              </span>
            </div>
          </div>
          {!caps.stt && (
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <label className="pa-field-label">{translate("Context window")}</label>
                <input
                  type="number"
                  min={1}
                  step={1000}
                  value={contextWindow}
                  onChange={(e) => setContextWindow(e.target.value)}
                  placeholder={editModel?.caps?.contextWindow
                    ? `${translate("Auto")}: ${editModel.caps.contextWindow}`
                    : "e.g. 200000"}
                />
              </div>
              <div>
                <label className="pa-field-label">{translate("Max output tokens")}</label>
                <input
                  type="number"
                  min={1}
                  step={1000}
                  value={maxOutput}
                  onChange={(e) => setMaxOutput(e.target.value)}
                  placeholder={editModel?.caps?.maxOutput
                    ? `${translate("Auto")}: ${editModel.caps.maxOutput}`
                    : "e.g. 64000"}
                />
              </div>
            </div>
          )}
          {caps.stt && (
            <div className="mt-3 flex flex-col">
              <span className="pa-field-label">{translate("Transport")}</span>
              <select
                className="pa-select"
                value={transport}
                onChange={(e) => setTransport(e.target.value)}
              >
                <option value="">{translate("Provider default (REST)")}</option>
                {STT_TRANSPORTS.map((t) => (
                  <option key={t} value={t}>{translate(STT_TRANSPORT_META[t].label)}</option>
                ))}
              </select>
              <span className="pa-hint">
                {translate("Realtime transport marker for the STT dispatcher. Empty keeps the provider's REST format.")}
              </span>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

AddCustomModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  editModel: PropTypes.object,
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
