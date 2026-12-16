import { useState } from "react";
import PropTypes from "prop-types";
import { translate } from "@/i18n/runtime";
import { getProviderCustomModelRows } from "@/shared/utils/providerCustomModels";
import AddCustomModelModal from "./AddCustomModelModal";

// A pass-through model rendered with the same aurora card the built-in model
// grid uses, so the compatible node page reads like every other provider
function CompatibleModelCard({ modelId, fullModel, copied, onCopy, onDelete, onTest, testStatus, isTesting }: any) {
  const iconColor = testStatus === "ok" ? "#34d399" : testStatus === "error" ? "#fb7185" : undefined;
  const iconName = testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy";

  return (
    <div className="pa-model-card is-passthrough">
      <div className="pa-model-top">
        <span className="pa-model-ico" style={iconColor ? { color: iconColor } : undefined}>
          <span className="material-symbols-outlined">{iconName}</span>
        </span>
        <div className="min-w-0">
          <code className="pa-model-name" title={fullModel}>{fullModel}</code>
        </div>
      </div>

      <div className="pa-model-meta">
        <span className="pa-tag-sm">{translate("Passthrough")}</span>
        {testStatus === "error" && <span className="pa-tag-sm pa-tag-rose">{translate("Error")}</span>}
      </div>

      <div className="pa-model-actions">
        {onTest && (
          <button type="button" onClick={onTest} disabled={isTesting} title={isTesting ? translate("Testing...") : translate("Test model")}>
            <span className="material-symbols-outlined" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
              {isTesting ? "progress_activity" : "science"}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={() => onCopy(fullModel, "model-" + modelId)}
          title={copied === "model-" + modelId ? translate("Copied!") : translate("Copy model name")}
        >
          <span className="material-symbols-outlined">
            {copied === "model-" + modelId ? "check" : "content_copy"}
          </span>
        </button>
        <button type="button" onClick={onDelete} title={translate("Remove model")}>
          <span className="material-symbols-outlined">close</span>
        </button>
      </div>
    </div>
  );
}

export default function CompatibleModelsSection({ providerStorageAlias, providerDisplayAlias, modelAliases, customModels, copied, onCopy, onDeleteAlias, onAddCustomModel, onDeleteCustomModel, connections, isAnthropic }: any) {
  const [showAddModel, setShowAddModel] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [testingModelId, setTestingModelId] = useState(null);
  const [modelTestResults, setModelTestResults] = useState({});

  const handleTestModel = async (modelId) => {
    if (testingModelId) return;
    setTestingModelId(modelId);
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerStorageAlias}/${modelId}` }),
      });
      const data = await res.json();
      setModelTestResults((prev) => ({ ...prev, [modelId]: data.ok ? "ok" : "error" }));
    } catch {
      setModelTestResults((prev) => ({ ...prev, [modelId]: "error" }));
    } finally {
      setTestingModelId(null);
    }
  };

  const allModels = getProviderCustomModelRows({
    customModels,
    modelAliases,
    providerAlias: providerStorageAlias,
    type: "llm",
  });

  const handleImport = async () => {
    if (importing) return;
    const activeConnection = connections.find((conn) => conn.isActive !== false);
    if (!activeConnection) return;

    setImporting(true);
    setImportError("");
    try {
      const res = await fetch(`/api/providers/${activeConnection.id}/models`);
      const data = await res.json();
      if (!res.ok) {
        setImportError(translate(data.error || "Failed to import models"));
        return;
      }
      const models = data.models || [];
      if (models.length === 0) {
        setImportError(translate("No models returned from /models."));
        return;
      }
      let importedCount = 0;
      for (const model of models) {
        const modelId = model.id || model.name || model.model;
        if (!modelId) continue;
        if (allModels.some((entry) => entry.id === modelId)) continue;
        await onAddCustomModel(modelId);
        importedCount += 1;
      }
      if (importedCount === 0) {
        setImportError(translate("No new models were added."));
      }
    } catch (error) {
      console.log("Error importing models:", error);
      setImportError(translate("Failed to import models"));
    } finally {
      setImporting(false);
    }
  };

  const canImport = connections.some((conn) => conn.isActive !== false);

  return (
    <>
      <p className="pa-model-intro">
        {translate(
          `Add ${isAnthropic ? "Anthropic" : "OpenAI"}-compatible models manually or import them from the /models endpoint.`,
        )}
      </p>

      <div className="pa-model-grid">
        {allModels.map(({ id, alias, source }: any) => (
          <CompatibleModelCard
            key={`${source}-${providerStorageAlias}/${id}`}
            modelId={id}
            fullModel={`${providerDisplayAlias}/${id}`}
            copied={copied}
            onCopy={onCopy}
            onDelete={() => source === "custom" ? onDeleteCustomModel(id) : onDeleteAlias(alias)}
            onTest={connections.length > 0 ? () => handleTestModel(id) : undefined}
            testStatus={modelTestResults[id]}
            isTesting={testingModelId === id}
          />
        ))}

        <button
          type="button"
          className="pa-add-model"
          onClick={() => setShowAddModel(true)}
        >
          <span className="material-symbols-outlined">add</span>
          {translate("Add Model")}
        </button>
      </div>

      <div className="pa-model-extra-row">
        <button
          type="button"
          className="pa-import-model"
          onClick={handleImport}
          disabled={!canImport || importing}
        >
          <span
            className="material-symbols-outlined"
            style={importing ? { animation: "spin 1s linear infinite" } : undefined}
          >
            {importing ? "progress_activity" : "download"}
          </span>
          {importing ? translate("Importing...") : translate("Import from /models")}
        </button>
        {!canImport && (
          <span className="pa-hint" style={{ marginTop: 0 }}>
            {translate("Add a connection to enable importing models.")}
          </span>
        )}
        {!!importError && (
          <span className="pa-hint is-error" style={{ marginTop: 0 }}>{importError}</span>
        )}
      </div>

      <AddCustomModelModal
        isOpen={showAddModel}
        providerAlias={providerStorageAlias}
        providerDisplayAlias={providerDisplayAlias}
        onSave={async (modelId) => {
          await onAddCustomModel(modelId);
          setShowAddModel(false);
        }}
        onClose={() => setShowAddModel(false)}
      />
    </>
  );
}

CompatibleModelsSection.propTypes = {
  providerStorageAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  modelAliases: PropTypes.object.isRequired,
  customModels: PropTypes.arrayOf(PropTypes.object),
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  onDeleteAlias: PropTypes.func.isRequired,
  onAddCustomModel: PropTypes.func.isRequired,
  onDeleteCustomModel: PropTypes.func.isRequired,
  connections: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    isActive: PropTypes.bool,
  })).isRequired,
  isAnthropic: PropTypes.bool,
};
