import { useState, useCallback, useEffect } from "react";
import PropTypes from "prop-types";
import { Link } from "react-router";
import { Button, Modal } from "@/shared/components";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { getProviderAlias } from "@/shared/constants/providers";
import { translate } from "@/i18n/runtime";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

// ── ModelRow ───────────────────────────────────────────────────
// Compact aurora model card used by the media sections of the provider
// detail page. Mirrors the markup of the main Models tab so both grids
// share one visual language.
export function ModelRow({ model, fullModel, copied, onCopy, testStatus, isCustom, isFree, onDeleteAlias, onDelete, onTest, isTesting }: any) {
  const iconColor = testStatus === "ok" ? "#34d399" : testStatus === "error" ? "#fb7185" : undefined;
  const iconName = testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy";

  return (
    <div className="pa-model-card is-compact">
      <div className="pa-model-top">
        <span className="pa-model-ico" style={iconColor ? { color: iconColor } : undefined}>
          <span className="material-symbols-outlined">{iconName}</span>
        </span>
        <div className="min-w-0">
          <code className="pa-model-name" title={fullModel}>{fullModel}</code>
          {model.name && <div className="pa-model-desc" title={model.name}>{model.name}</div>}
        </div>
      </div>

      <div className="pa-model-meta">
        {isFree && <span className="pa-tag-sm pa-tag-green">Free</span>}
        {isCustom && <span className="pa-tag-sm pa-tag-violet">Custom</span>}
        {testStatus === "error" && <span className="pa-tag-sm pa-tag-rose">Error</span>}
      </div>

      <div className="pa-model-actions">
        {onTest && (
          <button onClick={onTest} disabled={isTesting} title={isTesting ? "Testing..." : "Test model"}>
            <span className="material-symbols-outlined" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
              {isTesting ? "progress_activity" : "science"}
            </span>
          </button>
        )}
        <button onClick={() => onCopy(fullModel, "model-" + model.id)} title={copied === "model-" + model.id ? "Copied!" : "Copy model name"}>
          <span className="material-symbols-outlined">{copied === "model-" + model.id ? "check" : "content_copy"}</span>
        </button>
        <Link
          to={`/dashboard/speedtest?model=${encodeURIComponent(model.id)}&provider=${encodeURIComponent(fullModel.split("/")[0] || "")}`}
          title="Open in speedtest"
          className="pa-model-action-link"
        >
          <span className="material-symbols-outlined">speed</span>
        </Link>
        {isCustom ? (
          <button onClick={onDeleteAlias} title="Remove custom model">
            <span className="material-symbols-outlined">close</span>
          </button>
        ) : onDelete ? (
          <button onClick={onDelete} title="Delete this model">
            <span className="material-symbols-outlined">close</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

ModelRow.propTypes = {
  model: PropTypes.shape({ id: PropTypes.string.isRequired }).isRequired,
  fullModel: PropTypes.string.isRequired,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  onDeleteAlias: PropTypes.func,
  onDelete: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
};

// ── AddCustomModelModal ────────────────────────────────────────
function AddCustomModelModal({ isOpen, onSave, onClose, providerAlias }: any) {
  const [modelId, setModelId] = useState("");

  useEffect(() => {
    if (isOpen) setModelId("");
  }, [isOpen]);

  const handleSave = () => {
    if (!modelId.trim()) return;
    onSave(modelId.trim());
  };

  return (
    <Modal
      isOpen={isOpen}
      title="Add Custom Model"
      subtitle={providerAlias ? "Passed through to " + providerAlias + " as-is" : "Passed through to the provider as-is"}
      icon="layers"
      className="pa-modal"
      onClose={onClose}
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Saved to the local database")}
          </span>
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={handleSave} disabled={!modelId.trim()}>Add Model</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div>
          <label className="pa-field-label">Model ID</label>
          <input
            className="w-full"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSave()}
            placeholder="e.g. tts-1-hd"
            autoFocus
          />
          <div className="pa-test-status">
            <span className="material-symbols-outlined">info</span>
            Stored as {providerAlias ? providerAlias + "/" : ""}{modelId.trim() || "model-id"}
          </div>
        </div>
      </div>
    </Modal>
  );
}

AddCustomModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  providerAlias: PropTypes.string,
};

// ── ModelsCard ─────────────────────────────────────────────────
// Self-contained card: shows models for a provider, filtered by optional `kindFilter`.
// kindFilter: if provided, only shows models with matching type/kinds field.
export default function ModelsCard({ providerId, kindFilter, providerAliasOverride }: any) {
  const { copied, copy } = useCopyToClipboard();
  const [modelAliases, setModelAliases] = useState({});
  const [customModels, setCustomModels] = useState([]);
  const [deletedModelIds, setDeletedModelIds] = useState([]);
  const [modelTestResults, setModelTestResults] = useState({});
  const [testingModelId, setTestingModelId] = useState(null);
  const [testError, setTestError] = useState("");
  const [showAddCustomModel, setShowAddCustomModel] = useState(false);

  const providerAlias = providerAliasOverride || getProviderAlias(providerId);
  const effectiveType = kindFilter || "llm";

  const fetchData = useCallback(async () => {
    try {
      const [aliasRes, customRes, deletedRes] = await Promise.all([
        fetch("/api/models/alias"),
        fetch("/api/models/custom", { cache: "no-store" }),
        fetch(`/api/models/deleted?providerAlias=${encodeURIComponent(providerAlias)}`, { cache: "no-store" }),
      ]);
      const aliasData = await aliasRes.json();
      const customData = await customRes.json();
      const deletedData = await deletedRes.json();
      if (aliasRes.ok) setModelAliases(aliasData.aliases || {});
      if (customRes.ok) setCustomModels(customData.models || []);
      if (deletedRes.ok) setDeletedModelIds(deletedData.ids || []);
    } catch (e) { console.log("ModelsCard fetch error:", e); }
  }, [providerAlias]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleSetAlias = async (modelId, alias) => {
    const fullModel = `${providerAlias}/${modelId}`;
    try {
      const res = await fetch("/api/models/alias", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: fullModel, alias }),
      });
      if (res.ok) await fetchData();
    } catch (e) { console.log("set alias error:", e); }
  };

  const handleDeleteAlias = async (alias) => {
    try {
      const res = await fetch(`/api/models/alias?alias=${encodeURIComponent(alias)}`, { method: "DELETE" });
      if (res.ok) await fetchData();
    } catch (e) { console.log("delete alias error:", e); }
  };

  const handleAddCustomModel = async (modelId) => {
    try {
      const res = await fetch("/api/models/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerAlias, id: modelId, type: effectiveType }),
      });
      if (res.ok) {
        await fetchData();
        window.dispatchEvent(new CustomEvent("customModelChanged"));
      }
    } catch (e) { console.log("add custom model error:", e); }
  };

  const handleDeleteCustomModel = async (modelId) => {
    try {
      const params = new URLSearchParams({ providerAlias, id: modelId, type: effectiveType });
      const res = await fetch(`/api/models/custom?${params}`, { method: "DELETE" });
      if (res.ok) {
        await fetchData();
        window.dispatchEvent(new CustomEvent("customModelChanged"));
      }
    } catch (e) { console.log("delete custom model error:", e); }
  };

  const handleDeleteBuiltInModel = async (modelId) => {
    try {
      const res = await fetch("/api/models/deleted", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerAlias, ids: [modelId] }),
      });
      if (res.ok) {
        await fetchData();
        window.dispatchEvent(new CustomEvent("customModelChanged"));
      }
    } catch (e) { console.log("delete built-in model error:", e); }
  };

  const handleTestModel = async (modelId) => {
    if (testingModelId) return;
    setTestingModelId(modelId);
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerAlias}/${modelId}`, kind: kindFilter }),
      });
      const data = await res.json();
      setModelTestResults((prev) => ({ ...prev, [modelId]: data.ok ? "ok" : "error" }));
      setTestError(data.ok ? "" : translate(data.error || "Model not reachable"));
    } catch {
      setModelTestResults((prev) => ({ ...prev, [modelId]: "error" }));
      setTestError(translate("Network error"));
    } finally { setTestingModelId(null); }
  };

  // Built-in models — filter out deleted ones and filter by kindFilter if provided
  const deletedSet = new Set(deletedModelIds);
  const allBuiltIn = getModelsByProviderId(providerId).filter((m) => !deletedSet.has(m.id));
  const builtInModels = kindFilter
    ? allBuiltIn.filter((m) => {
        if (m.kinds) return m.kinds.includes(kindFilter);
        return getModelKind(m, "llm") === kindFilter;
      })
    : allBuiltIn;

  // Custom models for this provider + kind, dedupe vs built-in
  const myCustomModels = customModels.filter(
    (m) => m.providerAlias === providerAlias
      && getModelKind(m, "llm") === effectiveType
      && !builtInModels.some((b) => b.id === m.id)
  );

  const displayModels = builtInModels;
  const totalModels = displayModels.length + myCustomModels.length;

  return (
    <>
      <section className="pa-card">
        <div className="pa-card-head">
          <div>
            <h3 className="pa-card-title">Models{kindFilter ? ` — ${kindFilter.toUpperCase()}` : ""}</h3>
            <p className="pa-card-sub">{totalModels} {totalModels === 1 ? "model" : "models"} available</p>
          </div>
        </div>
        {testError && <p className="text-xs text-danger px-[18px] pt-3 break-words">{testError}</p>}

        <div className="pa-model-grid is-compact">
          {displayModels.map((model) => {
            const fullModel = `${providerAlias}/${model.id}`;
            const existingAlias = Object.entries(modelAliases).find(([, m]) => m === fullModel)?.[0];
            return (
              <ModelRow
                key={model.id}
                model={model}
                fullModel={`${providerAlias}/${model.id}`}
                alias={existingAlias}
                copied={copied}
                onCopy={copy}
                onSetAlias={(alias) => handleSetAlias(model.id, alias)}
                onDeleteAlias={() => handleDeleteAlias(existingAlias)}
                onDelete={() => handleDeleteBuiltInModel(model.id)}
                testStatus={modelTestResults[model.id]}
                onTest={() => handleTestModel(model.id)}
                isTesting={testingModelId === model.id}
                isFree={model.isFree}
              />
            );
          })}

          {myCustomModels.map((model) => (
            <ModelRow
              key={`${model.id}-${model.type}`}
              model={{ id: model.id, name: model.name }}
              fullModel={`${providerAlias}/${model.id}`}
              copied={copied}
              onCopy={copy}
              onSetAlias={() => {}}
              onDeleteAlias={() => handleDeleteCustomModel(model.id)}
              testStatus={modelTestResults[model.id]}
              onTest={() => handleTestModel(model.id)}
              isTesting={testingModelId === model.id}
              isCustom
            />
          ))}

          <button
            onClick={() => setShowAddCustomModel(true)}
            className="pa-add-model is-compact"
          >
            <span className="material-symbols-outlined">add</span>
            Add Model
          </button>
        </div>
      </section>

      <AddCustomModelModal
        isOpen={showAddCustomModel}
        providerAlias={providerAlias}
        onSave={async (modelId) => {
          await handleAddCustomModel(modelId);
          setShowAddCustomModel(false);
        }}
        onClose={() => setShowAddCustomModel(false)}
      />
    </>
  );
}

ModelsCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  kindFilter: PropTypes.string, // e.g. "tts", "embedding" — filters models shown
  providerAliasOverride: PropTypes.string, // override alias (e.g. for custom-embedding nodes using prefix)
};
