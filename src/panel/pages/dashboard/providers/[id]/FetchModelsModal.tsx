import { useState, useEffect, useMemo, useCallback } from "react";
import PropTypes from "prop-types";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";
import { cn } from "@/shared/utils/cn";

function formatContextWindow(value?: number) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "";
  if (num >= 1000000) {
    const millions = num / 1000000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (num >= 1000) return `${Math.round(num / 1000)}K`;
  return String(num);
}

interface ModelCapabilityDraft {
  vision: boolean;
  reasoning: boolean;
  stt: boolean;
}

export default function FetchModelsModal({
  isOpen,
  providerId,
  providerName,
  providerDisplayAlias,
  connections = [],
  existingModelIds = [],
  builtInModels = [],
  onImport,
  onClose,
}: any) {
  const activeConnections = useMemo(
    () => connections.filter((c: any) => c && c.isActive !== false),
    [connections],
  );

  const [selectedConnectionId, setSelectedConnectionId] = useState("");
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [fetchSource, setFetchSource] = useState<"connection" | "public" | "">("");
  const [fetchedConnectionName, setFetchedConnectionName] = useState("");
  const [remoteModels, setRemoteModels] = useState<any[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [capDrafts, setCapDrafts] = useState<Record<string, ModelCapabilityDraft>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"new" | "all">("new");
  const [typeFilter, setTypeFilter] = useState<"llm" | "all">("llm");

  const existingSet = useMemo(() => new Set(existingModelIds), [existingModelIds]);

  const loadModels = useCallback(async (connIdOverride?: string) => {
    if (!providerId) return;
    setLoading(true);
    setError("");
    setWarning("");

    try {
      const params = new URLSearchParams({ providerId });
      const targetConnId = connIdOverride !== undefined ? connIdOverride : selectedConnectionId;
      if (targetConnId) {
        params.set("connectionId", targetConnId);
      }
      const res = await fetch(`/api/providers/live-models?${params.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRemoteModels([]);
        setFetchSource("");
        setError(translate(data?.error || "Failed to fetch latest models"));
        return;
      }

      const list = Array.isArray(data?.models) ? data.models : [];
      setRemoteModels(list);
      setFetchSource(data?.source || "");
      setFetchedConnectionName(data?.connectionName || "");
      setWarning(data?.warning ? translate(data.warning) : "");
      setCapDrafts({});

      // Auto-select LLM filter only when LLM models exist; otherwise show all types
      const hasLlm = list.some((m: any) => !m.type || m.type === "llm");
      setTypeFilter(hasLlm ? "llm" : "all");
      setSelectedIds(new Set());
    } catch (err: any) {
      setRemoteModels([]);
      setFetchSource("");
      setError(translate(err?.message || "Network error while fetching models"));
    } finally {
      setLoading(false);
    }
  }, [providerId, selectedConnectionId]);

  useEffect(() => {
    if (!isOpen) return;
    const defaultConnId = activeConnections[0]?.id || "";
    setSelectedConnectionId(defaultConnId);
    setSearchQuery("");
    setStatusFilter("new");
    setSelectedIds(new Set());
    setCapDrafts({});
    loadModels(defaultConnId);
    // Intentionally run when modal opens for a provider
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, providerId]);

  const getDraft = useCallback((model: any): ModelCapabilityDraft => {
    const override = capDrafts[model.id];
    if (override) return override;
    return {
      vision: Boolean(model.caps?.vision),
      reasoning: Boolean(model.caps?.reasoning),
      stt: model.type === "stt",
    };
  }, [capDrafts]);

  const toggleDraftCap = (e: any, model: any, key: keyof ModelCapabilityDraft) => {
    e.preventDefault();
    e.stopPropagation();
    if (existingSet.has(model.id) || importing) return;
    const current = getDraft(model);
    setCapDrafts((prev) => ({
      ...prev,
      [model.id]: { ...current, [key]: !current[key] },
    }));
    // Automatically select the model when the user customizes its capabilities
    setSelectedIds((prev) => {
      if (prev.has(model.id)) return prev;
      const next = new Set(prev);
      next.add(model.id);
      return next;
    });
  };

  const hasNonLlmTypes = useMemo(
    () => remoteModels.some((m) => m.type && m.type !== "llm"),
    [remoteModels],
  );

  const missingBuiltInCount = useMemo(() => {
    if (!remoteModels.length || !builtInModels.length) return 0;
    const remoteSet = new Set(remoteModels.map((m) => m.id));
    return builtInModels.filter((m: any) => m?.id && !remoteSet.has(m.id)).length;
  }, [remoteModels, builtInModels]);

  const { newCount, existingCount } = useMemo(() => {
    let added = 0;
    let fresh = 0;
    for (const m of remoteModels) {
      if (existingSet.has(m.id)) added += 1;
      else fresh += 1;
    }
    return { newCount: fresh, existingCount: added };
  }, [remoteModels, existingSet]);

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return remoteModels.filter((m) => {
      if (typeFilter === "llm" && m.type && m.type !== "llm") return false;
      const isAdded = existingSet.has(m.id);
      if (statusFilter === "new" && isAdded) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q)
        || (m.name && m.name.toLowerCase().includes(q))
      );
    });
  }, [remoteModels, typeFilter, statusFilter, searchQuery, existingSet]);

  const selectableFilteredModels = useMemo(
    () => filteredModels.filter((m) => !existingSet.has(m.id)),
    [filteredModels, existingSet],
  );

  const allVisibleSelected = selectableFilteredModels.length > 0
    && selectableFilteredModels.every((m) => selectedIds.has(m.id));

  const toggleModel = (id: string) => {
    if (existingSet.has(id)) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleAllVisible = () => {
    if (selectableFilteredModels.length === 0) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const m of selectableFilteredModels) next.delete(m.id);
      } else {
        for (const m of selectableFilteredModels) next.add(m.id);
      }
      return next;
    });
  };

  const handleImport = async () => {
    if (importing || selectedIds.size === 0) return;
    const chosen = remoteModels
      .filter((m) => selectedIds.has(m.id) && !existingSet.has(m.id))
      .map((m) => {
        const draft = getDraft(m);
        const ctx = Number(m.contextLength);
        const out = Number(m.maxOutputTokens);
        return {
          ...m,
          type: draft.stt ? "stt" : (m.type === "stt" ? "llm" : (m.type || "llm")),
          caps: {
            vision: draft.vision,
            reasoning: draft.reasoning,
            ...(Number.isFinite(ctx) && ctx > 0 ? { contextWindow: Math.floor(ctx) } : {}),
            ...(Number.isFinite(out) && out > 0 ? { maxOutput: Math.floor(out) } : {}),
          },
        };
      });
    if (chosen.length === 0) return;

    setImporting(true);
    setError("");
    try {
      await onImport(chosen);
      onClose();
    } catch (err: any) {
      setError(translate(err?.message || "Failed to import selected models"));
    } finally {
      setImporting(false);
    }
  };

  const handleConnectionChange = (nextConnId: string) => {
    setSelectedConnectionId(nextConnId);
    loadModels(nextConnId);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={translate("Fetch Latest Models")}
      subtitle={`${providerName || providerDisplayAlias} · ${providerDisplayAlias}/<model>`}
      icon="cloud_download"
      className="pa-modal pa-w-680"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Saved to the local database")}
          </span>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={importing}>
            {translate("Cancel")}
          </Button>
          <Button
            size="sm"
            icon={importing ? "progress_activity" : "download"}
            onClick={handleImport}
            disabled={loading || importing || selectedIds.size === 0}
          >
            {importing
              ? translate("Importing...")
              : `${translate("Import Selected")} (${selectedIds.size})`}
          </Button>
        </>
      }
    >
      <div className="pa-fetch-models-body">
        {/* Source & connection bar */}
        <div className="pa-fetch-toolbar">
          {activeConnections.length > 1 ? (
            <select
              className="pa-select pa-fetch-conn-select"
              value={selectedConnectionId}
              onChange={(e) => handleConnectionChange(e.target.value)}
              disabled={loading || importing}
              aria-label={translate("Connection")}
            >
              {activeConnections.map((conn: any) => (
                <option key={conn.id} value={conn.id}>
                  {conn.name || conn.email || conn.id}
                </option>
              ))}
            </select>
          ) : (
            <span className="pa-fetch-source-pill">
              <span className="material-symbols-outlined">
                {fetchSource === "public" ? "public" : "key"}
              </span>
              {fetchSource === "public"
                ? translate("Public catalog (no active connection)")
                : fetchedConnectionName
                  ? `${translate("Connection")}: ${fetchedConnectionName}`
                  : translate("Upstream catalog")}
            </span>
          )}

          <button
            type="button"
            className="pa-btn pa-btn-ghost pa-fetch-refresh-btn"
            onClick={() => loadModels(selectedConnectionId)}
            disabled={loading || importing}
            title={translate("Refresh list")}
          >
            <span
              className="material-symbols-outlined"
              style={loading ? { animation: "spin 1s linear infinite" } : undefined}
            >
              refresh
            </span>
            {translate("Refresh")}
          </button>
        </div>

        {/* Summary & filters */}
        {!loading && remoteModels.length > 0 && (
          <div className="pa-fetch-controls">
            <div className="pa-search pa-fetch-search">
              <span className="material-symbols-outlined">search</span>
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={translate("Search fetched models")}
              />
            </div>

            <div className="pa-filter-chips">
              <button
                type="button"
                className={cn("pa-chip", statusFilter === "new" && "is-active")}
                onClick={() => setStatusFilter("new")}
              >
                {translate("New only")} ({newCount})
              </button>
              <button
                type="button"
                className={cn("pa-chip", statusFilter === "all" && "is-active")}
                onClick={() => setStatusFilter("all")}
              >
                {translate("All")} ({remoteModels.length})
              </button>
            </div>

            {hasNonLlmTypes && (
              <div className="pa-filter-chips">
                <button
                  type="button"
                  className={cn("pa-chip", typeFilter === "llm" && "is-active")}
                  onClick={() => setTypeFilter("llm")}
                >
                  {translate("LLM only")}
                </button>
                <button
                  type="button"
                  className={cn("pa-chip", typeFilter === "all" && "is-active")}
                  onClick={() => setTypeFilter("all")}
                >
                  {translate("All types")}
                </button>
              </div>
            )}
          </div>
        )}

        {!!error && (
          <div className="pa-callout is-error">
            <span className="material-symbols-outlined">error</span>
            <span className="pa-callout-desc">{error}</span>
          </div>
        )}

        {!!warning && !error && (
          <div className="pa-callout">
            <span className="material-symbols-outlined">warning</span>
            <span className="pa-callout-desc">{warning}</span>
          </div>
        )}

        {!loading && !error && missingBuiltInCount > 0 && (
          <div className="pa-callout">
            <span className="material-symbols-outlined">info</span>
            <span className="pa-callout-desc">
              {`${missingBuiltInCount} ${translate("built-in models were not returned by upstream and remain untouched.")}`}
            </span>
          </div>
        )}

        {/* List header with select-all */}
        {!loading && remoteModels.length > 0 && (
          <div className="pa-fetch-list-head">
            <label className="pa-check">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={handleToggleAllVisible}
                disabled={selectableFilteredModels.length === 0 || importing}
              />
              {allVisibleSelected ? translate("Unselect visible") : translate("Select all visible")}
            </label>
            <span className="pa-fetch-stats">
              {translate("Click capability badges to adjust before import")} · {newCount} {translate("unadded")} · {existingCount} {translate("already added")}
            </span>
          </div>
        )}

        {/* Model items */}
        <div className="pa-fetch-list">
          {loading ? (
            <div className="pa-fetch-empty">
              <span className="material-symbols-outlined animate-spin">progress_activity</span>
              <span>{translate("Fetching latest models from provider...")}</span>
            </div>
          ) : error ? null : remoteModels.length === 0 ? (
            <div className="pa-fetch-empty">
              <span className="material-symbols-outlined">inventory_2</span>
              <span>{translate("No models returned by upstream.")}</span>
            </div>
          ) : filteredModels.length === 0 ? (
            <div className="pa-fetch-empty">
              <span className="material-symbols-outlined">check_circle</span>
              <span>
                {statusFilter === "new" && newCount === 0
                  ? translate("All upstream models are already in your local catalog.")
                  : translate("No models match your search filter.")}
              </span>
            </div>
          ) : (
            filteredModels.map((model) => {
              const isAdded = existingSet.has(model.id);
              const isChecked = selectedIds.has(model.id);
              const contextLabel = formatContextWindow(model.contextLength);
              const maxOutputLabel = formatContextWindow(model.maxOutputTokens);
              const draft = getDraft(model);
              return (
                <label
                  key={model.id}
                  className={cn(
                    "pa-fetch-row",
                    isChecked && "is-selected",
                    isAdded && "is-added",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={isAdded ? true : isChecked}
                    disabled={isAdded || importing}
                    onChange={() => toggleModel(model.id)}
                  />
                  <div className="pa-fetch-row-main">
                    <div className="pa-fetch-row-id-line">
                      <code className="pa-fetch-row-id" title={model.id}>{model.id}</code>
                      {model.name && model.name !== model.id && (
                        <span className="pa-fetch-row-name" title={model.name}>{model.name}</span>
                      )}
                    </div>
                  </div>
                  <div className="pa-fetch-row-tags">
                    {model.type && model.type !== "llm" && model.type !== "stt" && (
                      <span className="pa-tag-sm">{model.type}</span>
                    )}
                    {contextLabel && !draft.stt && (
                      <span className="pa-tag-sm" title={translate(`${model.contextLength} tokens context window`)}>
                        {contextLabel}
                      </span>
                    )}
                    {maxOutputLabel && !draft.stt && (
                      <span className="pa-tag-sm" title={translate(`${model.maxOutputTokens} max output tokens`)}>
                        {translate(`${maxOutputLabel} out`)}
                      </span>
                    )}
                    {!isAdded ? (
                      <>
                        <button
                          type="button"
                          onClick={(e) => toggleDraftCap(e, model, "vision")}
                          className={cn("pa-cap-toggle", draft.vision && "is-on-blue")}
                          title={translate("Toggle Vision capability")}
                        >
                          {translate("Vision")}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => toggleDraftCap(e, model, "reasoning")}
                          className={cn("pa-cap-toggle", draft.reasoning && "is-on-green")}
                          title={translate("Toggle Reasoning capability")}
                        >
                          {translate("Reasoning")}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => toggleDraftCap(e, model, "stt")}
                          className={cn("pa-cap-toggle", draft.stt && "is-on-amber")}
                          title={translate("Toggle Speech to text")}
                        >
                          {translate("STT")}
                        </button>
                      </>
                    ) : (
                      <>
                        {draft.vision && <span className="pa-tag-sm pa-tag-blue">{translate("Vision")}</span>}
                        {draft.reasoning && <span className="pa-tag-sm pa-tag-green">{translate("Reasoning")}</span>}
                        {draft.stt && <span className="pa-tag-sm pa-tag-amber">{translate("STT")}</span>}
                      </>
                    )}
                    {isAdded ? (
                      <span className="pa-tag-sm">{translate("Added")}</span>
                    ) : (
                      <span className="pa-tag-sm pa-tag-violet">{translate("Unadded")}</span>
                    )}
                  </div>
                </label>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}

FetchModelsModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerId: PropTypes.string.isRequired,
  providerName: PropTypes.string,
  providerDisplayAlias: PropTypes.string.isRequired,
  connections: PropTypes.arrayOf(PropTypes.object),
  existingModelIds: PropTypes.arrayOf(PropTypes.string),
  builtInModels: PropTypes.arrayOf(PropTypes.object),
  onImport: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
