import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { restrictToVerticalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import { Button, Modal, CardSkeleton, ModelSelectModal, ConfirmModal, CapacityBadges, SelectMenu, Toggle } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { translate, getCurrentLocale, onLocaleChange } from "@/i18n/runtime";
import { aggregateComboCapabilities } from "engine/providers/capabilities.js";

// Validate combo name: only a-z, A-Z, 0-9, -, _
const VALID_NAME_REGEX = /^[a-zA-Z0-9_.\-]+$/;

// Capacity adapter: global fallback pools of models per input-modality capability.
// A request needing a capability the target model/combo lacks switches straight
// to the first enabled model here instead of erroring or dropping the data.
const CAPACITY_ADAPTER_CAPS = [
  { key: "vision", label: "Vision", icon: "visibility", desc: "images (png, jpg, webp, …)" },
  // pdf, videoInput temporarily hidden — no translator support yet for those blocks.
  { key: "audioInput", label: "Audio", icon: "graphic_eq", desc: "audio input" },
];
const COMBO_TABS = [
  { id: "general", label: "General", i18nKey: "General Combos" },
  { id: "vision", label: "Vision", i18nKey: "Vision Combos", capability: "vision" },
  { id: "audio", label: "Audio", i18nKey: "Audio Combos", capability: "audioInput" },
];
const DEFAULT_FALLBACK_MODEL = "oc/mimo-v2.6-flash-free";
const EMPTY_CAP_ENTRY = { enabled: true, roundRobin: false, models: [] };
// Reasoning effort caps: the UI only offers the contiguous low..max range; edit the
// effortCaps JSON in settings for sparse sets such as "high only".
const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const EMPTY_CAPACITY_ADAPTER = {
  vision: { ...EMPTY_CAP_ENTRY },
  pdf: { ...EMPTY_CAP_ENTRY },
  audioInput: { ...EMPTY_CAP_ENTRY },
  videoInput: { ...EMPTY_CAP_ENTRY },
};
const upgradeLegacyModel = (m) => (m === "oc/mimo-v2.5-free" ? DEFAULT_FALLBACK_MODEL : m);

// Backward-compat: legacy stored form was an array of {model, enabled}.
function normalizeCapEntry(entry) {
  if (Array.isArray(entry)) {
    return { enabled: true, roundRobin: false, models: entry.map((e) => upgradeLegacyModel(e?.model || e)).filter(Boolean) };
  }
  if (entry && typeof entry === "object") {
    return {
      enabled: entry.enabled !== false,
      roundRobin: !!entry.roundRobin,
      models: Array.isArray(entry.models) ? entry.models.map(upgradeLegacyModel).filter(Boolean) : [],
    };
  }
  return { ...EMPTY_CAP_ENTRY };
}

// Visual language for the three routing strategies: one accent colour per
// strategy drives the card top strip, the strategy chip and the bulk dock dot.
const STRATEGY_ORDER = ["fallback", "round-robin", "fusion"];
const STRATEGY_META: Record<string, { label: string; hint: string; color: string; chipClass: string }> = {
  fallback: {
    label: "Fallback",
    hint: "tries models in order",
    color: "#0d9488",
    chipClass: "border-[#d5f0ec] bg-[#edf9f7] text-[#0b6b60] dark:border-primary/30 dark:bg-primary/10 dark:text-primary",
  },
  "round-robin": {
    label: "Round Robin",
    hint: "rotates across requests",
    color: "#5b5bd6",
    chipClass: "border-[#e0e0fb] bg-[#f0f0ff] text-[#4338ca] dark:border-indigo-400/30 dark:bg-indigo-400/10 dark:text-indigo-300",
  },
  fusion: {
    label: "Fusion",
    hint: "parallel panel + judge",
    color: "#b7791f",
    chipClass: "border-[#f5e4c7] bg-[#fdf4e6] text-[#9a4a06] dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300",
  },
};

const getStrategyMeta = (strategy: string) => STRATEGY_META[strategy] || STRATEGY_META.fallback;

const nextStrategy = (current: string) => {
  const index = STRATEGY_ORDER.indexOf(current);
  return STRATEGY_ORDER[(index + 1) % STRATEGY_ORDER.length];
};

export default function CombosPage() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState("general");
  const [locale, setLocale] = useState(() => getCurrentLocale());
  const [combos, setCombos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingCombo, setEditingCombo] = useState(null);
  const [activeProviders, setActiveProviders] = useState([]);
  const [comboStrategies, setComboStrategies] = useState({});
  const [capacityAdapter, setCapacityAdapter] = useState(EMPTY_CAPACITY_ADAPTER);
  const [effortCaps, setEffortCaps] = useState({});
  const { getCaps } = useModelCaps();
  const [confirmState, setConfirmState] = useState(null);
  const [presetLoading, setPresetLoading] = useState(null); // "cursor" | "claude" | null
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [query, setQuery] = useState("");
  const { copied, copy } = useCopyToClipboard();

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    const readTab = () => {
      const tab = new URLSearchParams(window.location.search).get("tab");
      setActiveTab(COMBO_TABS.some((item) => item.id === tab) ? tab : "general");
    };
    readTab();
    window.addEventListener("popstate", readTab);
    return () => window.removeEventListener("popstate", readTab);
  }, []);

  useEffect(() => {
    return onLocaleChange(() => setLocale(getCurrentLocale()));
  }, []);

  // Drop stale selection when the combo list changes (delete / refresh).
  useEffect(() => {
    const alive = new Set(combos.map((c) => c.id));
    setSelectedIds((prev) => prev.filter((id) => alive.has(id)));
  }, [combos]);

  const filteredCombos = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return combos;
    return combos.filter((combo) =>
      String(combo.name || "").toLowerCase().includes(needle) ||
      (combo.models || []).some((model) => String(model).toLowerCase().includes(needle))
    );
  }, [combos, query]);

  const selectedCombos = combos.filter((c) => selectedIds.includes(c.id));
  const allSelected = filteredCombos.length > 0 && filteredCombos.every((c) => selectedIds.includes(c.id));
  const someSelected = selectedIds.length > 0;

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    ));
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      const visible = new Set(filteredCombos.map((c) => c.id));
      setSelectedIds((prev) => prev.filter((id) => !visible.has(id)));
      return;
    }
    setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredCombos.map((c) => c.id)])));
  };

  const clearSelection = () => setSelectedIds([]);

  const activeTabConfig = COMBO_TABS.find((tab) => tab.id === activeTab);
  const activeCap = activeTabConfig?.capability
    ? CAPACITY_ADAPTER_CAPS.find((cap) => cap.key === activeTabConfig.capability)
    : null;

  const selectTab = (tab) => {
    setActiveTab(tab);
    navigate(`/dashboard/combos?tab=${tab}`, { replace: true, preventScrollReset: true });
  };

  const getTabLabel = (tab) =>
    locale === "en" ? tab.label : translate(tab.i18nKey);

  const handleGeneratePresets = async (source) => {
    const label = source === "cursor" ? "Cursor Default" : "Claude Default";
    setPresetLoading(source);
    try {
      const previewRes = await fetch(`/api/combos/presets?source=${source}`);
      const preview = await previewRes.json();
      if (!previewRes.ok) {
        alert(translate(preview.error || "Failed to preview"));
        return;
      }

      const toCreate = preview.toCreate ?? (preview.items || []).filter((i) => !i.exists).length;
      const toSkip = preview.toSkip ?? (preview.items || []).filter((i) => i.exists).length;
      const total = (preview.items || []).length;

      if (total === 0) {
        alert(translate("No models available to generate."));
        return;
      }

      if (toCreate === 0) {
        alert(translate("All combos already exist. Nothing to create."));
        return;
      }

      setConfirmState({
        title: `Generate ${label}`,
        message: `Create ${toCreate} combo${toCreate === 1 ? "" : "s"} named like ${source === "cursor" ? "Cursor" : "Claude"} model IDs (seeded with cu/… or cc/…). ${toSkip} already exist and will be skipped. You can edit any combo afterward to add fallbacks.`,
        confirmText: "Generate",
        variant: "primary",
        onConfirm: async () => {
          setConfirmState((prev) => prev ? { ...prev, loading: true } : null);
          try {
            const res = await fetch("/api/combos/presets", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ source }),
            });
            const data = await res.json();
            if (!res.ok) {
              alert(translate(data.error || "Failed to generate"));
              return;
            }
            await fetchData();
            setConfirmState(null);
          } catch (error) {
            console.log(`Error generating ${label}:`, error);
            alert(translate("Failed to generate"));
            setConfirmState((prev) => prev ? { ...prev, loading: false } : null);
          }
        },
      });
    } catch (error) {
      console.log(`Error previewing ${label}:`, error);
      alert(translate("Failed to preview"));
    } finally {
      setPresetLoading(null);
    }
  };

  const fetchData = async () => {
    try {
      const [combosRes, providersRes, settingsRes] = await Promise.all([
        fetch("/api/combos"),
        fetch("/api/providers"),
        fetch("/api/settings"),
      ]);
      const combosData = await combosRes.json();
      const providersData = await providersRes.json();
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};

      // Only language-model combos are listed here; retrieval combos are managed elsewhere.
      if (combosRes.ok) setCombos((combosData.combos || []).filter(c => !c.kind || c.kind === "llm"));
      if (providersRes.ok) {
        setActiveProviders((providersData.connections || []).filter((c) => c.isActive !== false));
      }
      setComboStrategies(settingsData.comboStrategies || {});
      setEffortCaps(settingsData.effortCaps || {});
      const rawAdapter = settingsData.capacityAdapter || {};
      const normalized: Record<string, any> = {};
      for (const cap of CAPACITY_ADAPTER_CAPS) {
        normalized[cap.key] = normalizeCapEntry(rawAdapter[cap.key]);
      }
      setCapacityAdapter(normalized as typeof EMPTY_CAPACITY_ADAPTER);
    } catch (error) {
      console.log("Error fetching data:", error);
    } finally {
      setLoading(false);
    }
  };

  const handleSetCapacityAdapter = async (next) => {
    setCapacityAdapter(next);
    try {
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ capacityAdapter: next }),
      });
    } catch (error) {
      console.log("Error updating capacity adapter:", error);
    }
  };

  const handleCreate = async (data) => {
    try {
      const res = await fetch("/api/combos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (res.ok) {
        await fetchData();
        setShowCreateModal(false);
      } else {
        const err = await res.json();
        alert(translate(err.error || "Failed to create combo"));
      }
    } catch (error) {
      console.log("Error creating combo:", error);
    }
  };

  const handleUpdate = async (id, data) => {
    try {
      const res = await fetch(`/api/combos/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (res.ok) {
        await fetchData();
        setEditingCombo(null);
      } else {
        const err = await res.json();
        alert(translate(err.error || "Failed to update combo"));
      }
    } catch (error) {
      console.log("Error updating combo:", error);
    }
  };

  const pruneStrategiesForNames = (names, base = comboStrategies) => {
    const updated = { ...base };
    for (const name of names) delete updated[name];
    return updated;
  };

  const persistComboStrategies = async (updated) => {
    await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comboStrategies: updated }),
    });
    setComboStrategies(updated);
  };

  const handleDelete = async (id) => {
    const combo = combos.find((c) => c.id === id);
    setConfirmState({
      title: "Delete Combo",
      message: combo ? `Delete combo "${combo.name}"?` : "Delete this combo?",
      onConfirm: async () => {
        setConfirmState((prev) => prev ? { ...prev, loading: true } : null);
        try {
          const res = await fetch(`/api/combos/${id}`, { method: "DELETE" });
          if (res.ok) {
            if (combo?.name) {
              await persistComboStrategies(pruneStrategiesForNames([combo.name]));
            }
            setCombos((prev) => prev.filter((c) => c.id !== id));
            setSelectedIds((prev) => prev.filter((x) => x !== id));
          }
          setConfirmState(null);
        } catch (error) {
          console.log("Error deleting combo:", error);
          setConfirmState((prev) => prev ? { ...prev, loading: false } : null);
        }
      }
    });
  };

  const handleBulkDelete = () => {
    if (selectedCombos.length === 0) return;
    const count = selectedCombos.length;
    setConfirmState({
      title: "Delete Selected Combos",
      message: `Delete ${count} selected combo${count === 1 ? "" : "s"}? This cannot be undone.`,
      confirmText: "Delete",
      variant: "danger",
      onConfirm: async () => {
        setConfirmState((prev) => prev ? { ...prev, loading: true } : null);
        setBulkBusy(true);
        try {
          const ids = selectedCombos.map((c) => c.id);
          const names = selectedCombos.map((c) => c.name);
          const results = await Promise.all(
            ids.map((id) => fetch(`/api/combos/${id}`, { method: "DELETE" }))
          );
          const failed = results.filter((r) => !r.ok).length;
          await persistComboStrategies(pruneStrategiesForNames(names));
          setCombos((prev) => prev.filter((c) => !ids.includes(c.id)));
          clearSelection();
          setConfirmState(null);
          if (failed > 0) alert(translate(`Deleted with ${failed} failure${failed === 1 ? "" : "s"}.`));
        } catch (error) {
          console.log("Error bulk deleting combos:", error);
          alert(translate("Failed to delete selected combos"));
          setConfirmState((prev) => prev ? { ...prev, loading: false } : null);
        } finally {
          setBulkBusy(false);
        }
      },
    });
  };

  // Merge a per-combo strategy patch into settings.comboStrategies. Passing an empty
  // patch (strategy back to default "fallback") drops the entry entirely.
  const handleSetComboStrategy = async (comboName, patch) => {
    try {
      const updated = { ...comboStrategies };
      const next = { ...(updated[comboName] || {}), ...patch };
      // Prune to keep settings clean: default fallback with no extras = no entry.
      // effortAwareRoute is an explicit opt-out, so keep the entry for it.
      if ((!next.fallbackStrategy || next.fallbackStrategy === "fallback") && typeof next.effortAwareRoute !== "boolean") {
        delete updated[comboName];
      } else {
        updated[comboName] = next;
      }

      await persistComboStrategies(updated);
    } catch (error) {
      console.log("Error updating combo strategy:", error);
    }
  };

  // Reasoning effort cap: an empty maxLevel removes the declaration; otherwise the
  // cap becomes the contiguous low..maxLevel range.
  const handleSetEffortCap = async (model, maxLevel) => {
    try {
      const updated = { ...effortCaps };
      if (!maxLevel) delete updated[model];
      else updated[model] = EFFORT_LEVELS.slice(0, EFFORT_LEVELS.indexOf(maxLevel) + 1);
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ effortCaps: updated }),
      });
      setEffortCaps(updated);
    } catch (error) {
      console.log("Error updating effort cap:", error);
    }
  };

  const handleBulkSetStrategy = async (strategy) => {
    if (selectedCombos.length === 0 || !strategy) return;
    setBulkBusy(true);
    try {
      const updated = { ...comboStrategies };
      for (const combo of selectedCombos) {
        if (!strategy || strategy === "fallback") {
          delete updated[combo.name];
        } else {
          updated[combo.name] = {
            ...(updated[combo.name] || {}),
            fallbackStrategy: strategy,
          };
        }
      }
      await persistComboStrategies(updated);
    } catch (error) {
      console.log("Error bulk updating combo strategy:", error);
      alert(translate("Failed to update strategy for selected combos"));
    } finally {
      setBulkBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const combosById = Object.fromEntries(combos.map((c) => [c.name, c.models]));

  return (
    <div className="flex min-w-0 flex-col gap-5 pb-24">
      {/* pb-24 reserves space above the fixed batch-ops dock (the only
          page-owned padding); the layout shell owns all other margins. */}
      {/* Page toolbar: guidance, search, create */}
      <header className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <p className="min-w-0 max-w-xl text-[13px] text-text-muted">
          {translate("Every card is one routing unit: model chain, strategy and capabilities at a glance")}
        </p>
        <div className="flex w-full items-center gap-2 md:w-auto">
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-[11px] border border-border bg-surface px-3 py-2 text-xs text-text-muted md:w-[220px] md:flex-none">
            <span className="material-symbols-outlined text-[16px] leading-none">search</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={translate("Search combos or models")}
              aria-label={translate("Search combos or models")}
              className="w-full min-w-0 bg-transparent text-xs text-text-main outline-none placeholder:text-text-muted"
            />
          </label>
          <Button icon="add" onClick={() => setShowCreateModal(true)} className="h-[38px] shrink-0 whitespace-nowrap rounded-[11px]">
            {translate("Create Combo")}
          </Button>
        </div>
      </header>

      {/* Segmented tabs with counts and the bulk selection entry */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <nav
          role="tablist"
          aria-label={translate("Model Combos")}
          className="inline-flex max-w-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-[13px] bg-black/[0.05] p-1 dark:bg-white/[0.06]"
        >
          {COMBO_TABS.map((tab) => {
            const count = tab.id === "general"
              ? combos.length
              : (capacityAdapter[tab.capability]?.models || []).length;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => selectTab(tab.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-[9px] px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                  isActive
                    ? "bg-surface text-text-main shadow-[0_1px_2px_rgba(16,22,28,0.07),0_1px_6px_rgba(16,22,28,0.04)]"
                    : "text-text-muted hover:text-text-main"
                }`}
              >
                <span className="material-symbols-outlined text-[14px] leading-none">
                  {tab.id === "general" ? "layers" : tab.id === "vision" ? "visibility" : "graphic_eq"}
                </span>
                <span data-i18n-skip>{getTabLabel(tab)}</span>
                <em className={`rounded-full px-1.5 text-[10px] font-semibold not-italic ${
                  isActive
                    ? "bg-primary/10 text-primary"
                    : "bg-black/[0.06] text-text-muted dark:bg-white/[0.08]"
                }`}>{count}</em>
              </button>
            );
          })}
        </nav>

        {activeTab === "general" && filteredCombos.length > 0 && (
          <label className="flex shrink-0 cursor-pointer select-none items-center gap-2 text-xs text-text-muted hover:text-primary">
            <input
              type="checkbox"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = someSelected && !allSelected;
              }}
              onChange={toggleSelectAll}
              className="h-3.5 w-3.5 rounded border-gray-300 text-primary accent-primary focus:ring-primary"
            />
            <span>
              {someSelected
                ? `${selectedIds.length} ${translate("selected")}`
                : `${translate("Select all")} (${filteredCombos.length})`}
            </span>
          </label>
        )}
      </div>

      {activeTab === "general" && (
        <section aria-label={translate("General Combos")} className="flex flex-col gap-4">
          {/* Hidden preset generators are retained for later rollout */}
          <div className="hidden">
            <Button
              variant="secondary"
              size="sm"
              icon="edit_note"
              loading={presetLoading === "cursor"}
              disabled={!!presetLoading}
              onClick={() => handleGeneratePresets("cursor")}
            >
              Cursor Default
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon="smart_toy"
              loading={presetLoading === "claude"}
              disabled={!!presetLoading}
              onClick={() => handleGeneratePresets("claude")}
            >
              Claude Default
            </Button>
          </div>

          {combos.length === 0 ? (
            <div className="rounded-[18px] border border-border bg-surface py-16 text-center">
              <div className="mb-4 inline-flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 text-primary">
                <span className="material-symbols-outlined text-[32px]">layers</span>
              </div>
              <p className="mb-1 font-medium text-text-main">{translate("No combos yet")}</p>
              <p className="mb-4 text-sm text-text-muted">{translate("Create model combos with fallback support")}</p>
              <Button icon="add" onClick={() => setShowCreateModal(true)} className="w-full sm:w-auto">
                {translate("Create Combo")}
              </Button>
            </div>
          ) : (
            <>
              {filteredCombos.length === 0 ? (
                <div className="rounded-[18px] border border-dashed border-border bg-surface py-14 text-center text-sm text-text-muted">
                  {translate("No results")}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
                  {filteredCombos.map((combo) => (
                    <ComboCard
                      key={combo.id}
                      combo={combo}
                      getCaps={getCaps}
                      comboByName={combosById}
                      activeProviders={activeProviders}
                      copied={copied}
                      onCopy={copy}
                      onEdit={() => setEditingCombo(combo)}
                      onDelete={() => handleDelete(combo.id)}
                      strategy={comboStrategies[combo.name] || {}}
                      onSetStrategy={(patch) => handleSetComboStrategy(combo.name, patch)}
                      selected={selectedIds.includes(combo.id)}
                      onToggleSelect={() => toggleSelect(combo.id)}
                    />
                  ))}
                </div>
              )}

              <div className="mt-1 flex flex-wrap items-center gap-4 px-0.5 text-[11px] text-text-muted">
                {STRATEGY_ORDER.map((strategy) => (
                  <span key={strategy} className="inline-flex items-center gap-1.5">
                    <i aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: getStrategyMeta(strategy).color }} />
                    {translate(getStrategyMeta(strategy).label)}
                  </span>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {activeTab === "general" && someSelected && (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4 sm:bottom-[22px] lg:pl-56 lg:pr-0">
          <div
            role="region"
            aria-label={translate("Bulk actions")}
            className="pointer-events-auto flex max-w-full items-center justify-center gap-3 rounded-2xl bg-[#10161c] px-4 py-2 text-xs text-white/75 shadow-[0_12px_30px_rgba(8,12,16,0.28)] sm:justify-start sm:rounded-full"
          >
            <span className="whitespace-nowrap capitalize">
              {translate("selected")} <b className="font-semibold text-white">{selectedIds.length}</b>
            </span>
            <span className="flex items-center gap-0.5 border-l border-white/15 pl-2.5">
              <div className="w-[132px]">
                <SelectMenu
                  value=""
                  options={STRATEGY_ORDER.map((value) => ({ value, label: translate(getStrategyMeta(value).label) }))}
                  onChange={(value) => { if (value) handleBulkSetStrategy(value); }}
                  ariaLabel={translate("Set strategy")}
                  placeholder={translate("Set strategy")}
                  disabled={bulkBusy}
                  title={translate("Set strategy")}
                  tone="dark"
                />
              </div>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={handleBulkDelete}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[11.5px] transition-colors hover:bg-[#3a1c1c] hover:text-[#ffb4ac] disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[14px]">delete</span>
                {translate("Delete")}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={clearSelection}
                className="rounded-full px-2.5 py-1.5 text-[11.5px] transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                {translate("Clear")}
              </button>
            </span>
          </div>
        </div>
      )}

      {activeTab !== "general" && activeCap && (
        <CapacityAdapterCap
          cap={activeCap}
          entry={capacityAdapter[activeCap.key] || EMPTY_CAP_ENTRY}
          onChange={(entry) => handleSetCapacityAdapter({ ...capacityAdapter, [activeCap.key]: entry })}
          activeProviders={activeProviders}
          getCaps={getCaps}
        />
      )}

      {/* Create Modal - Use key to force remount and reset state */}
      {showCreateModal && (
        <ComboFormModal
          key="create"
          isOpen={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          onSave={handleCreate}
          activeProviders={activeProviders}
          effortCaps={effortCaps}
          onSetEffortCap={handleSetEffortCap}
        />
      )}

      {editingCombo && (
        <ComboFormModal
          key={editingCombo.id}
          isOpen={!!editingCombo}
          combo={editingCombo}
          onClose={() => setEditingCombo(null)}
          onSave={(data) => handleUpdate(editingCombo.id, data)}
          activeProviders={activeProviders}
          effortCaps={effortCaps}
          onSetEffortCap={handleSetEffortCap}
        />
      )}

      {/* Confirm (delete / generate presets) */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => !confirmState?.loading && setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={translate(confirmState?.title || "Confirm")}
        message={translate(confirmState?.message)}
        confirmText={translate(confirmState?.confirmText || "Confirm")}
        variant={confirmState?.variant || "danger"}
        loading={!!confirmState?.loading}
      />
    </div>
  );
}

const fmtK = (n) => {
  if (!n) return "?";
  if (n >= 1000000) {
    const m = n / 1000000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(n / 1000)}k`;
};

function IconButton({ label, onClick, danger = false, children }: any) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`inline-flex h-[27px] w-[27px] items-center justify-center rounded-[7px] text-text-muted transition-colors ${
        danger
          ? "hover:bg-danger-soft hover:text-danger"
          : "hover:bg-black/[0.05] hover:text-text-main dark:hover:bg-white/[0.08]"
      }`}
    >
      <span className="material-symbols-outlined text-[16px] leading-none">{children}</span>
    </button>
  );
}

function ComboCard({ combo, getCaps, comboByName = {}, activeProviders = [], copied, onCopy, onEdit, onDelete, strategy = {}, onSetStrategy, selected = false, onToggleSelect }: any) {
  const [showJudgeSelect, setShowJudgeSelect] = useState(false);
  const current = strategy?.fallbackStrategy || "fallback";
  const judge = strategy?.judgeModel || "";
  const isFusion = current === "fusion";
  const meta = getStrategyMeta(current);
  const comboCaps = aggregateComboCapabilities(combo.models, comboByName, getCaps);

  return (
    <article
      data-combo
      data-strategy={current === "round-robin" ? "roundrobin" : current}
      className={`group relative flex h-full min-h-[190px] min-w-0 flex-col overflow-hidden rounded-[18px] border border-border bg-surface p-4 pb-3.5 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_24px_rgba(12,18,24,0.07)] ${selected ? "ring-2 ring-primary/40" : ""}`}
    >
      <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[3px]" style={{ background: meta.color, opacity: 0.85 }} />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: `radial-gradient(120% 80% at 100% 0%, ${meta.color}17, transparent 62%)` }}
      />

      <div className="relative flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            onClick={(e) => e.stopPropagation()}
            className="h-[15px] w-[15px] shrink-0 cursor-pointer accent-primary"
            aria-label={translate(`Select combo ${combo.name}`)}
          />
          <code className="truncate font-mono text-[14.5px] font-semibold tracking-tight text-text-main">{combo.name}</code>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton label={translate("Copy combo name")} onClick={(e) => { e.stopPropagation(); onCopy(combo.name, `combo-${combo.id}`); }}>
            {copied === `combo-${combo.id}` ? "check" : "content_copy"}
          </IconButton>
          <IconButton label={translate("Edit")} onClick={onEdit}>edit</IconButton>
          <IconButton label={translate("Delete")} onClick={onDelete} danger>delete</IconButton>
        </div>
      </div>

      <div className="relative mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px] text-text-muted">
        <button
          type="button"
          onClick={() => onSetStrategy({ fallbackStrategy: nextStrategy(current) })}
          title={translate("Click to switch strategy")}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${meta.chipClass}`}
        >
          <i aria-hidden="true" className="h-[5px] w-[5px] rounded-full bg-current" />
          <span>{translate(meta.label)}</span>
          <span className="material-symbols-outlined text-[12px] leading-none">chevron_right</span>
        </button>
        <span>{combo.models.length} {translate(combo.models.length === 1 ? "model" : "models")}</span>
        <span aria-hidden="true">·</span>
        <span>{translate(meta.hint)}</span>
      </div>

      <div className="relative mt-3 flex flex-wrap gap-1.5">
        {combo.models.length === 0 ? (
          <span className="text-xs italic text-text-muted">{translate("No models")}</span>
        ) : (
          combo.models.slice(0, 3).map((model, modelIndex) => (
            <span
              key={`${model}-${modelIndex}`}
              className="inline-flex max-w-full items-center gap-1 rounded-lg border border-border bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-text-main"
            >
              <span className="flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded bg-surface text-[9px] font-bold text-text-muted">{modelIndex + 1}</span>
              <span className="max-w-[170px] truncate">{model}</span>
              <CapacityBadges caps={comboByName[model] ? aggregateComboCapabilities(comboByName[model], comboByName, getCaps) : getCaps?.(model)} />
            </span>
          ))
        )}
        {combo.models.length > 3 && (
          <span className="inline-flex items-center px-1.5 text-[10.5px] text-text-muted">+{combo.models.length - 3} {translate("more")}</span>
        )}
      </div>

      {isFusion && (
        <div className="relative mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[#e3c99c] bg-[#fdfaf3] px-2 py-1 text-[10.5px] text-[#8a5a12] dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300">
            <span className="material-symbols-outlined text-[13px] leading-none">gavel</span>
            <span>{translate("Judge")}</span>
            <button type="button" onClick={() => setShowJudgeSelect(true)} className="max-w-[220px] truncate font-mono font-semibold text-current underline-offset-2 hover:underline" title={translate("Pick the model that fuses panel answers")}>
              {judge || `${translate("Auto")} — ${combo.models[0] || translate("first model")}`}
            </button>
          </span>
          {judge && (
            <button
              type="button"
              onClick={() => onSetStrategy({ judgeModel: "" })}
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-danger-soft hover:text-danger"
              title={translate("Reset judge to Auto")}
              aria-label={translate("Reset judge to Auto")}
            >
              <span className="material-symbols-outlined text-[13px] leading-none">close</span>
            </button>
          )}
        </div>
      )}

      <div className="relative mt-auto flex flex-wrap items-center justify-between gap-2 pt-3.5">
        <CapacityBadges caps={comboCaps} />
        {comboCaps && (
          <span className="ml-auto font-mono text-[10.5px] text-text-muted">{`ctx ${fmtK(comboCaps.contextWindow)} · max ${fmtK(comboCaps.maxOutput)}`}</span>
        )}
        <label
          className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[10.5px] text-text-muted"
          title={translate("Prefer members that natively support the requested reasoning effort (declare caps in the edit dialog)")}
        >
          <Toggle
            size="sm"
            checked={strategy?.effortAwareRoute !== false}
            onChange={(value) => onSetStrategy({ effortAwareRoute: value })}
            aria-label={translate("Effort-aware")}
          />
          <span>{translate("Effort-aware")}</span>
        </label>
      </div>

      {showJudgeSelect && (
        <ModelSelectModal
          isOpen={showJudgeSelect}
          onClose={() => setShowJudgeSelect(false)}
          size="xl"
          onSelect={(m) => { onSetStrategy({ judgeModel: m?.value || "" }); setShowJudgeSelect(false); }}
          activeProviders={activeProviders}
          title={translate("Select Judge Model")}
          addedModelValues={judge ? [judge] : []}
          closeOnSelect={true}
        />
      )}
    </article>
  );
}

function CapacityAdapterCap({ cap, entry, onChange, activeProviders, getCaps }: any) {
  const [showModelSelect, setShowModelSelect] = useState(false);
  const { enabled, roundRobin, models } = entry;

  const patch = (p) => onChange({ ...entry, ...p });

  const handleAdd = (model) => {
    const value = model?.value || model?.name || model;
    if (!value || models.includes(value)) return;
    patch({ models: [...models, value] });
  };

  const handleDeselect = (model) => {
    const value = model?.value || model?.name || model;
    const next = models.filter((m) => m !== value);
    patch({ models: next.length === 0 ? [DEFAULT_FALLBACK_MODEL] : next });
  };

  const handleRemove = (index) => {
    const next = models.filter((_, i) => i !== index);
    patch({ models: next.length === 0 ? [DEFAULT_FALLBACK_MODEL] : next });
  };

  const handleMove = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= models.length) return;
    const next = [...models];
    [next[index], next[target]] = [next[target], next[index]];
    patch({ models: next });
  };

  const intro = cap.key === "vision"
    ? "Requests that carry images and hit a model without vision support are routed to this pool"
    : "Requests that carry audio and hit a model without audio input support are routed to this pool";

  return (
    <section className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight text-text-main">{translate(`${cap.label} Adapter`)}</h2>
          <p className="mt-1 text-xs text-text-muted">{translate(intro)}</p>
        </div>
        <span className="rounded-full border border-[#d2efea] bg-[#e9f7f4] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#0b7a6f] dark:border-primary/30 dark:bg-primary/10 dark:text-primary">
          {translate(cap.key)}
        </span>
      </div>

      <article className={`relative overflow-hidden rounded-[18px] border border-border bg-surface p-4 transition-opacity sm:p-5 ${!enabled ? "opacity-60" : ""}`}>
        <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-primary via-indigo-500 to-transparent opacity-70" />

        <div className="flex flex-wrap items-center gap-3">
          <Toggle checked={enabled} onChange={(value) => patch({ enabled: value })} aria-label={`${translate("Enable")} ${translate(cap.label)} ${translate("Adapter")}`} />
          <span className="inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[11px] bg-primary/10 text-primary">
            <span className="material-symbols-outlined text-[18px]">{cap.icon}</span>
          </span>
          <div className="min-w-0">
            <b className="block text-sm font-semibold text-text-main">{translate(cap.label)}</b>
            <span className="block text-[11.5px] text-text-muted">{translate(cap.desc)}</span>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[11.5px] text-text-muted">
              <Toggle checked={roundRobin} onChange={(value) => patch({ roundRobin: value })} disabled={!enabled} aria-label={`${translate("Round-robin")} ${translate(cap.label)}`} />
              <span>{translate("Round")}</span>
            </label>
            <Button icon="add" variant="outline" size="sm" onClick={() => setShowModelSelect(true)} disabled={!enabled} className="rounded-[9px] border-dashed">
              {translate("Add Model")}
            </Button>
          </div>
        </div>

        {models.length === 0 ? (
          <div className="mt-4 rounded-[12px] border border-dashed border-border py-6 text-center text-xs italic text-text-muted">
            {translate("No models in pool")}
          </div>
        ) : (
          <div className="mt-4 overflow-hidden rounded-[12px] border border-border">
            <div className="hidden grid-cols-[44px_minmax(0,1fr)_92px_74px_34px] gap-2 border-b border-border bg-black/[0.02] px-3 py-1.5 text-[10.5px] font-semibold text-text-muted sm:grid dark:bg-white/[0.02]">
              <span>#</span>
              <span>{translate("Model")}</span>
              <span>{translate("Capabilities")}</span>
              <span className="text-center">{translate("Order")}</span>
              <span />
            </div>
            {models.map((model, index) => (
              <div
                key={`${model}-${index}`}
                className="grid grid-cols-[34px_minmax(0,1fr)_auto_28px] items-center gap-2 border-t border-border/60 px-3 py-2 text-xs first:border-t-0 sm:grid-cols-[44px_minmax(0,1fr)_92px_74px_34px]"
              >
                <span className="font-mono text-[10.5px] font-semibold text-text-muted">#{index + 1}</span>
                <code className="truncate font-mono text-xs text-text-main">{model}</code>
                <span className="hidden min-w-0 items-center gap-1 sm:flex">
                  <CapacityBadges caps={getCaps?.(model)} />
                  {model === DEFAULT_FALLBACK_MODEL && (
                    <span className="rounded bg-success-soft px-1 py-0.5 text-[9.5px] font-semibold text-success">{translate("free default")}</span>
                  )}
                </span>
                <span className="flex items-center justify-center gap-0.5">
                  <button type="button" onClick={() => handleMove(index, -1)} disabled={!enabled || index === 0} className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-[6px] ${!enabled || index === 0 ? "cursor-not-allowed text-text-muted/30" : "text-text-muted hover:bg-black/[0.05] hover:text-text-main dark:hover:bg-white/[0.08]"}`} title={translate("Move up")} aria-label={translate("Move up")}>
                    <span className="material-symbols-outlined text-[14px] leading-none">arrow_upward</span>
                  </button>
                  <button type="button" onClick={() => handleMove(index, 1)} disabled={!enabled || index === models.length - 1} className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-[6px] ${!enabled || index === models.length - 1 ? "cursor-not-allowed text-text-muted/30" : "text-text-muted hover:bg-black/[0.05] hover:text-text-main dark:hover:bg-white/[0.08]"}`} title={translate("Move down")} aria-label={translate("Move down")}>
                    <span className="material-symbols-outlined text-[14px] leading-none">arrow_downward</span>
                  </button>
                </span>
                <button type="button" onClick={() => handleRemove(index)} disabled={!enabled} className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-[6px] ${!enabled ? "cursor-not-allowed text-text-muted/30" : "text-text-muted hover:bg-danger-soft hover:text-danger"}`} title={translate("Remove model")} aria-label={translate("Remove model")}>
                  <span className="material-symbols-outlined text-[14px] leading-none">close</span>
                </button>
              </div>
            ))}
          </div>
        )}

        <p className="mt-3 text-[11.5px] text-text-muted">
          {translate("When no model is configured, falls back to")} <code className="font-mono text-[11px]">{DEFAULT_FALLBACK_MODEL}</code>
        </p>
      </article>

      {showModelSelect && (
        <ModelSelectModal
          isOpen={showModelSelect}
          onClose={() => setShowModelSelect(false)}
          onSelect={handleAdd}
          onDeselect={handleDeselect}
          activeProviders={activeProviders}
          title={`${translate("Add Model")} · ${translate(cap.label)}`}
          addedModelValues={models}
          capFilter={cap.key}
          closeOnSelect={false}
        />
      )}
    </section>
  );
}

function ModelItem({ id, index, model, isFirst, isLast, onEdit, onMoveUp, onMoveDown, onRemove, effortCap = "", onSetEffortCap }: any) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    // No transition: the CSS settle animation otherwise fights React's re-render on drop
    opacity: isDragging ? 0.4 : 1,
    zIndex: isDragging ? 999 : undefined,
  };
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(model);
  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== model) onEdit(trimmed);
    else setDraft(model);
    setEditing(false);
  };

  const handleKeyDown = (event) => {
    if (event.key === "Enter") commit();
    if (event.key === "Escape") { setDraft(model); setEditing(false); }
  };

  const effortOptions = [
    { value: "", label: translate("Undeclared") },
    ...EFFORT_LEVELS.map((level) => ({ value: level, label: level })),
  ];

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group flex min-w-0 items-center gap-2 rounded-[10px] border border-transparent bg-black/[0.02] px-2 py-1.5 transition-colors hover:border-border hover:bg-black/[0.03] dark:bg-white/[0.02] dark:hover:bg-white/[0.04] ${isDragging ? "shadow-md ring-1 ring-primary/30" : ""}`}
    >
      <button
        {...attributes}
        {...listeners}
        type="button"
        className="shrink-0 cursor-grab touch-none rounded p-0.5 text-text-muted hover:text-primary active:cursor-grabbing"
        title={translate("Drag to reorder")}
        aria-label={translate("Drag to reorder")}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="9" cy="4" r="2"/><circle cx="15" cy="4" r="2"/>
          <circle cx="9" cy="12" r="2"/><circle cx="15" cy="12" r="2"/>
          <circle cx="9" cy="20" r="2"/><circle cx="15" cy="20" r="2"/>
        </svg>
      </button>

      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-surface text-[10px] font-bold text-text-muted">{index + 1}</span>

      {editing ? (
        <input
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={handleKeyDown}
          aria-label={translate("Model")}
          className="min-w-0 flex-1 rounded-[6px] border border-primary/40 bg-surface px-1.5 py-0.5 font-mono text-xs text-text-main outline-none"
        />
      ) : (
        <button
          type="button"
          className="min-w-0 flex-1 cursor-text truncate rounded-[6px] px-1.5 py-0.5 text-left font-mono text-xs text-text-main hover:bg-black/5 dark:hover:bg-white/5"
          onClick={() => setEditing(true)}
          title={translate("Click to edit")}
        >
          {model}
        </button>
      )}

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={onMoveUp}
          disabled={isFirst}
          className={`rounded p-0.5 ${isFirst ? "cursor-not-allowed text-text-muted/20" : "text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"}`}
          title={translate("Move up")}
          aria-label={translate("Move up")}
        >
          <span className="material-symbols-outlined text-[12px] leading-none">arrow_upward</span>
        </button>
        <button
          type="button"
          onClick={onMoveDown}
          disabled={isLast}
          className={`rounded p-0.5 ${isLast ? "cursor-not-allowed text-text-muted/20" : "text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"}`}
          title={translate("Move down")}
          aria-label={translate("Move down")}
        >
          <span className="material-symbols-outlined text-[12px] leading-none">arrow_downward</span>
        </button>
      </div>

      <SelectMenu
        value={effortCap}
        options={effortOptions}
        onChange={(value) => onSetEffortCap?.(value)}
        ariaLabel={translate("Max reasoning effort")}
        title={translate("Max reasoning effort this provider accepts (empty = undeclared)")}
        className="shrink-0"
        i18nSkip
      />

      <button
        type="button"
        onClick={onRemove}
        className="rounded p-0.5 text-text-muted transition-all hover:bg-danger-soft hover:text-danger"
        title={translate("Remove")}
        aria-label={translate("Remove")}
      >
        <span className="material-symbols-outlined text-[12px] leading-none">close</span>
      </button>
    </div>
  );
}

function ComboFormModal({ isOpen, combo, onClose, onSave, activeProviders, kindFilter = null, effortCaps = {}, onSetEffortCap }: any) {
  // Parent remounts this component per open via key, so initial state is enough
  const [name, setName] = useState(combo?.name || "");
  const [models, setModels] = useState(combo?.models || []);
  const [showModelSelect, setShowModelSelect] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState("");
  const [modelAliases, setModelAliases] = useState({});

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Stable index-based ids keep duplicates and look-alike names apart
  const modelItems = models.map((model, i) => ({ uid: `item-${i}`, model }));

  const handleDragEnd = (event) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = modelItems.findIndex((m) => m.uid === active.id);
      const newIndex = modelItems.findIndex((m) => m.uid === over.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        setModels((prev) => arrayMove(prev, oldIndex, newIndex));
      }
    }
  };

  const fetchModalData = async () => {
    try {
      const aliasesRes = await fetch("/api/models/alias");
      if (!aliasesRes.ok) return;
      const aliasesData = await aliasesRes.json();
      setModelAliases(aliasesData.aliases || {});
    } catch (error) {
      console.error("Error fetching modal data:", error);
    }
  };

  useEffect(() => {
    if (isOpen) fetchModalData();
  }, [isOpen]);

  const validateName = (value) => {
    if (!value.trim()) {
      setNameError("Name is required");
      return false;
    }
    if (!VALID_NAME_REGEX.test(value)) {
      setNameError("Only letters, numbers, -, _ and . allowed");
      return false;
    }
    setNameError("");
    return true;
  };

  const handleNameChange = (event) => {
    const value = event.target.value;
    setName(value);
    if (value) validateName(value);
    else setNameError("");
  };

  const handleAddModel = (model) => {
    if (!models.includes(model.value)) {
      setModels([...models, model.value]);
    }
  };

  const handleDeselectModel = (model) => {
    setModels(models.filter((m) => m !== model.value));
  };

  const handleRemoveModel = (index) => {
    setModels(models.filter((_, i) => i !== index));
  };

  const handleMoveUp = (index) => {
    if (index === 0) return;
    const newModels = [...models];
    [newModels[index - 1], newModels[index]] = [newModels[index], newModels[index - 1]];
    setModels(newModels);
  };

  const handleMoveDown = (index) => {
    if (index === models.length - 1) return;
    const newModels = [...models];
    [newModels[index], newModels[index + 1]] = [newModels[index + 1], newModels[index]];
    setModels(newModels);
  };

  const handleSave = async () => {
    if (!validateName(name)) return;
    setSaving(true);
    await onSave({ name: name.trim(), models });
    setSaving(false);
  };

  const isEdit = !!combo;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        size="lg"
        title={isEdit ? translate("Edit Combo") : translate("Create Combo")}
        footer={
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
            <Button onClick={onClose} variant="secondary" size="sm" fullWidth>
              {translate("Cancel")}
            </Button>
            <Button
              onClick={handleSave}
              size="sm"
              fullWidth
              disabled={!name.trim() || !!nameError || saving}
              loading={saving}
            >
              {saving ? translate("Saving...") : isEdit ? translate("Save") : translate("Create")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3.5">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-text-main">{translate("Combo Name")}</span>
            <input
              value={name}
              onChange={handleNameChange}
              placeholder="my-combo"
              className={`w-full rounded-[10px] border bg-surface px-3 py-2 font-mono text-[13px] text-text-main outline-none transition-colors focus:ring-2 focus:ring-primary/15 ${
                nameError ? "border-danger" : "border-border focus:border-primary"
              }`}
            />
            <span className={`text-[10.5px] ${nameError ? "text-danger" : "text-text-muted"}`}>
              {nameError ? translate(nameError) : translate("Only letters, numbers, -, _ and . allowed")}
            </span>
          </label>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-text-main">{translate("Models")}</span>
              <span className="rounded-full bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-text-muted dark:bg-white/[0.08]">{models.length}</span>
            </div>

            {models.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-border bg-black/[0.01] py-6 text-center dark:bg-white/[0.01]">
                <span className="material-symbols-outlined mb-1 block text-xl text-text-muted">layers</span>
                <p className="text-xs text-text-muted">{translate("No models added yet")}</p>
              </div>
            ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd} modifiers={[restrictToVerticalAxis, restrictToParentElement]}>
                <SortableContext items={modelItems.map((m) => m.uid)} strategy={verticalListSortingStrategy}>
                  <div className="flex max-h-[55vh] min-w-0 flex-col gap-1 overflow-y-auto sm:max-h-[350px]">
                    {modelItems.map(({ uid, model }: any, index) => (
                      <ModelItem
                        key={uid}
                        id={uid}
                        index={index}
                        model={model}
                        isFirst={index === 0}
                        isLast={index === modelItems.length - 1}
                        onEdit={(newVal) => {
                          const updated = [...models];
                          updated[index] = newVal;
                          setModels(updated);
                        }}
                        onMoveUp={() => handleMoveUp(index)}
                        onMoveDown={() => handleMoveDown(index)}
                        onRemove={() => handleRemoveModel(index)}
                        effortCap={Array.isArray(effortCaps[model]) ? effortCaps[model][effortCaps[model].length - 1] : ""}
                        onSetEffortCap={(v) => onSetEffortCap(model, v)}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            )}

            <button
              type="button"
              onClick={() => setShowModelSelect(true)}
              className="mt-2 flex w-full items-center justify-center gap-1 rounded-[10px] border border-dashed border-border py-2 text-xs font-medium text-primary transition-colors hover:border-primary/50 hover:bg-primary/5"
            >
              <span className="material-symbols-outlined text-[16px] leading-none">add</span>
              {translate("Add Model")}
            </button>
          </div>
        </div>
      </Modal>

      {showModelSelect && (
        <ModelSelectModal
          isOpen={showModelSelect}
          onClose={() => setShowModelSelect(false)}
          size="xl"
          onSelect={handleAddModel}
          onDeselect={handleDeselectModel}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title={translate("Add Model to Combo")}
          kindFilter={kindFilter}
          addedModelValues={models}
          closeOnSelect={false}
        />
      )}
    </>
  );
}
