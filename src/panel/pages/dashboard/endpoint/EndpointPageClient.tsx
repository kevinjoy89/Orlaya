import { useState, useEffect } from "react";
import { Button, Input, Modal, Toggle, ConfirmModal, CardSkeleton } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { translate } from "@/i18n/runtime";
import { cn } from "@/shared/utils/cn";
import useSettingsStore from "@/store/settingsStore";
import { fetchApiKeyList, revealApiKeySecret } from "@/shared/services/apiKeys";
import SecurityWarning from "./components/SecurityWarning";
import KeyAccessControls from "./components/KeyAccessControls";

// Small pill used in the stat strip and the endpoint card header
function StatePill({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-[5px] text-[11px] font-semibold",
        on
          ? "border-success-border bg-success-soft text-success"
          : "border-warning-border bg-warning-soft text-warning"
      )}
    >
      <i className={cn("size-[5px] rounded-full", on ? "bg-success" : "bg-warning")} />
      {children}
    </span>
  );
}

// One cell of the three-up stat strip under the page head
function Stat({
  icon,
  main,
  sub,
}: {
  icon: string;
  main: React.ReactNode;
  sub: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 px-5 py-4">
      <span className="grid size-[34px] shrink-0 place-items-center rounded-[10px] bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-400">
        <span className="material-symbols-outlined text-[17px]">{icon}</span>
      </span>
      <div className="min-w-0">
        <b className="flex items-center gap-1.5 text-[13.5px] font-semibold leading-snug text-text-main">
          {main}
        </b>
        <small className="mt-0.5 block truncate text-[11.5px] text-text-subtle">
          {sub}
        </small>
      </div>
    </div>
  );
}

export default function APIPageClient() {
  const [keys, setKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [createdKey, setCreatedKey] = useState(null);
  const [confirmState, setConfirmState] = useState(null);

  const [requireApiKey, setRequireApiKey] = useState(false);
  // Secrets the user asked to see, keyed by key id. The list itself only
  // carries masked keys.
  const [revealedKeys, setRevealedKeys] = useState({});
  const [hostPort, setHostPort] = useState("");

  // Client-side local/remote detection (UI hint only, not a security gate)
  const [isRemoteHost, setIsRemoteHost] = useState(false);
  useEffect(() => {
    if (typeof window !== "undefined") {
      setIsRemoteHost(!["localhost", "127.0.0.1", "::1"].includes(window.location.hostname));
      setHostPort(window.location.host);
    }
  }, []);

  const { copied, copy } = useCopyToClipboard();

  useEffect(() => {
    fetchData();
    loadSettings();
  }, []);

  const loadSettings = async () => {
    try {
      const settingsData = await (useSettingsStore.getState() as any).fetchSettings();
      if (settingsData) {
        setRequireApiKey(settingsData.requireApiKey || false);
      }
    } catch (error) {
      console.log("Error loading settings:", error);
    }
  };

  const handleRequireApiKey = async (value) => {
    try {
      const updated = await (useSettingsStore.getState() as any).patchSettings({ requireApiKey: value });
      if (updated) setRequireApiKey(value);
    } catch (error) {
      console.log("Error updating requireApiKey:", error);
    }
  };

  const fetchData = async () => {
    try {
      let existing = await fetchApiKeyList();
      // Auto-provision a default key for first-time users so the endpoint works out of the box
      if (existing.length === 0) {
        try {
          const createRes = await fetch("/api/keys", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Default Key" }),
          });
          if (createRes.ok) existing = await fetchApiKeyList();
        } catch { /* fall through to empty render */ }
      }
      setKeys(existing);
    } catch (error) {
      console.log("Error fetching data:", error);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateKey = async () => {
    if (!newKeyName.trim()) return;

    try {
      const res = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newKeyName }),
      });
      const data = await res.json();

      if (res.ok) {
        setCreatedKey(data.key);
        await fetchData();
        setNewKeyName("");
        setShowAddModal(false);
      }
    } catch (error) {
      console.log("Error creating key:", error);
    }
  };

  const handleDeleteKey = async (id) => {
    setConfirmState({
      title: "Delete API Key",
      message: "Delete this API key?",
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch("/api/keys/" + id, { method: "DELETE" });
          if (res.ok) {
            setKeys(keys.filter((k) => k.id !== id));
            setRevealedKeys(prev => {
              const next = { ...prev };
              delete next[id];
              return next;
            });
          }
        } catch (error) {
          console.log("Error deleting key:", error);
        }
      }
    });
  };

  const handleToggleKey = async (id, isActive) => {
    try {
      const res = await fetch("/api/keys/" + id, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      if (res.ok) {
        setKeys(prev => prev.map(k => k.id === id ? { ...k, isActive } : k));
      }
    } catch (error) {
      console.log("Error toggling key:", error);
    }
  };

  // Save a key's access restrictions and allow list
  const handleUpdateKeyAccess = async (id, access) => {
    try {
      const res = await fetch("/api/keys/" + id, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.key) {
        setKeys(prev => prev.map(k => k.id === id ? { ...k, access: data.key.access } : k));
      } else {
        console.log("Error updating key access:", data.error || res.status);
      }
    } catch (error) {
      console.log("Error updating key access:", error);
    }
  };

  const maskKey = (fullKey) => {
    if (!fullKey || fullKey.length <= 10) return fullKey || "";
    return fullKey.slice(0, 6) + "•".repeat(fullKey.length - 10) + fullKey.slice(-4);
  };

  // The secret is fetched only when the user asks for it.
  const toggleKeyVisibility = async (keyId) => {
    if (revealedKeys[keyId]) {
      setRevealedKeys(prev => {
        const next = { ...prev };
        delete next[keyId];
        return next;
      });
      return;
    }
    try {
      const secret = await revealApiKeySecret(keyId);
      if (!secret) return;
      setRevealedKeys(prev => ({ ...prev, [keyId]: secret }));
    } catch (error) {
      console.log("Error revealing key:", error);
    }
  };

  const handleCopyKey = async (key) => {
    try {
      const secret = revealedKeys[key.id] || (await revealApiKeySecret(key.id));
      if (!secret) return;
      copy(secret, key.id);
    } catch (error) {
      console.log("Error revealing key:", error);
    }
  };

  const [baseUrl, setBaseUrl] = useState("/v1");
  useEffect(() => {
    if (typeof window !== "undefined") {
      setBaseUrl(window.location.origin + "/v1");
    }
  }, []);

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const enabledCount = keys.filter((k) => k.isActive !== false).length;
  const pausedCount = keys.length - enabledCount;

  return (
    <div>
      {/* ============ Page head ============ */}
      <header className="flex flex-col gap-4 min-[820px]:flex-row min-[820px]:items-start min-[820px]:justify-between min-[820px]:gap-8">
        <div className="min-w-0">
          <div className="mb-2.5 inline-flex items-center gap-[7px] text-[11px] font-bold uppercase tracking-[0.1em] text-primary">
            <i className="size-1.5 rounded-full bg-success ring-[3px] ring-success/15" />
            {translate("Local Gateway")}
          </div>
          <h1 className="text-[29px] font-semibold leading-[1.15] tracking-[-0.025em] text-text-main">
            {translate("API Access")}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-text-muted">
            {translate(
              "Manage API endpoints and access keys in one place. OpenAI- and Anthropic-compatible."
            )}
          </p>
        </div>
        <div className="flex shrink-0 gap-2.5 pt-1.5">
          <Button icon="add" onClick={() => setShowAddModal(true)}>
            {translate("Create API Key")}
          </Button>
        </div>
      </header>

      {/* ============ Stat strip ============ */}
      <div className="mt-6 grid grid-cols-1 divide-y divide-border-subtle overflow-hidden rounded-[14px] border border-border bg-surface shadow-soft min-[820px]:grid-cols-3 min-[820px]:divide-x min-[820px]:divide-y-0">
        <Stat
          icon="dns"
          main={
            <>
              <i className="size-1.5 rounded-full bg-success" />
              {translate("Gateway running")}
            </>
          }
          sub={
            hostPort
              ? `${translate("Local service")} · ${hostPort}`
              : translate("Local service")
          }
        />
        <Stat
          icon="vpn_key"
          main={translate(`${keys.length} API Keys`)}
          sub={translate(`${enabledCount} enabled · ${pausedCount} paused`)}
        />
        <Stat
          icon="shield"
          main={
            <span className={requireApiKey ? "text-text-main" : "text-warning"}>
              {requireApiKey
                ? translate("Request auth is on")
                : translate("Request auth is off")}
            </span>
          }
          sub={translate("Invalid keys will be rejected")}
        />
      </div>

      {/* ============ Access address ============ */}
      <section className="mt-5 rounded-2xl border border-border bg-surface p-6 shadow-soft">
        <div className="flex flex-col gap-4 min-[820px]:flex-row min-[820px]:items-start min-[820px]:justify-between">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight text-text-main">
              {translate("Access Address")}
            </h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-text-muted">
              {translate(
                "Paste this address into any OpenAI-compatible client, or call /v1/chat/completions directly."
              )}
            </p>
          </div>
          <StatePill on>{translate("Service healthy")}</StatePill>
        </div>

        <div className="mt-[18px] grid grid-cols-1 items-stretch gap-[22px] lg:grid-cols-[minmax(0,1.12fr)_minmax(0,.88fr)]">
          <div className="min-w-0">
            <p className="mb-2 text-[10.5px] font-bold uppercase tracking-[0.09em] text-text-subtle">
              Base URL
            </p>
            <div className="flex h-[46px] items-center gap-2 rounded-[11px] border border-border bg-surface-2 py-2 pl-3.5 pr-2">
              <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-text-main">
                {baseUrl}
              </code>
              <button
                type="button"
                onClick={() => copy(baseUrl, "base_url")}
                aria-label={translate("Copy endpoint address")}
                className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-[7px] bg-primary px-3 text-[11.5px] font-semibold text-white transition-colors hover:bg-primary-hover"
              >
                <span className="material-symbols-outlined text-[13px]">
                  {copied === "base_url" ? "check" : "content_copy"}
                </span>
                {copied === "base_url" ? translate("Copied") : translate("Copy")}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <span className="inline-flex items-center rounded-full border border-brand-100 bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700 dark:border-brand-500/25 dark:bg-brand-500/10 dark:text-brand-300">
                {translate("OpenAI compatible")}
              </span>
              <span className="inline-flex items-center rounded-full border border-brand-100 bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700 dark:border-brand-500/25 dark:bg-brand-500/10 dark:text-brand-300">
                {translate("Anthropic compatible")}
              </span>
              <span className="inline-flex items-center rounded-full border border-brand-100 bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700 dark:border-brand-500/25 dark:bg-brand-500/10 dark:text-brand-300">
                Responses API
              </span>
            </div>
            <div className="mt-3.5 flex flex-wrap gap-3.5 text-[11.5px] text-text-muted">
              <span className="inline-flex items-center gap-1.5">
                <span className="material-symbols-outlined text-[13px] text-text-subtle">
                  {isRemoteHost ? "language" : "home"}
                </span>
                {isRemoteHost
                  ? translate("Remote address")
                  : translate("Local address")}
              </span>
            </div>
          </div>

          <div className="min-w-0 overflow-hidden rounded-[13px] bg-[#0C1420] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)]">
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-3.5 py-2.5 text-[10.5px] tracking-wide text-slate-400">
              <b className="font-semibold text-slate-300">{translate("Quick test")}</b>
              <span>cURL</span>
            </div>
            <pre className="m-0 whitespace-pre-wrap break-words p-3.5 font-mono text-[11px] leading-[1.72] text-slate-200">
              <span className="text-teal-300">curl</span> {baseUrl}/chat/completions {"\\\n  "}
              <span className="text-blue-300">-H</span> <span className="text-amber-300">&quot;Authorization: Bearer $ORLAYA_API_KEY&quot;</span> {"\\\n  "}
              <span className="text-blue-300">-H</span> <span className="text-amber-300">&quot;Content-Type: application/json&quot;</span> {"\\\n  "}
              <span className="text-blue-300">-d</span> <span className="text-amber-300">{"'{\"model\":\"gpt-4o\",\"messages\":[{\"role\":\"user\",\"content\":\"Hello\"}]}'"}</span>
            </pre>
          </div>
        </div>
      </section>

      {/* ============ API keys ============ */}
      <section id="require-api-key" className="mt-5 rounded-2xl border border-border bg-surface p-6 shadow-soft">
        <div className="flex flex-col gap-4 min-[820px]:flex-row min-[820px]:items-start min-[820px]:justify-between">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight text-text-main">
              {translate("API Keys")}{" "}
              <span className="font-medium text-text-subtle">{keys.length}</span>
            </h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-text-muted">
              {translate(
                "Every key can be paused individually, or restricted to specific combos and models."
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3 self-start rounded-[10px] border border-border-subtle bg-bg-alt/60 px-3.5 py-2">
            <div className="flex flex-col">
              <b className="whitespace-nowrap text-xs font-semibold text-text-main">
                {translate("Require API key")}
              </b>
              <span className="whitespace-nowrap text-[10.5px] text-text-subtle">
                {translate("Requests without a valid key will be rejected")}
              </span>
            </div>
            <Toggle
              size="sm"
              checked={requireApiKey}
              onChange={() => handleRequireApiKey(!requireApiKey)}
            />
          </div>
        </div>

        {isRemoteHost && !requireApiKey && (
          <div className="mt-4">
            <SecurityWarning message="Endpoint is exposed without an API key." />
          </div>
        )}

        {keys.length === 0 ? (
          <div className="py-12 text-center">
            <div className="mb-4 inline-flex size-16 items-center justify-center rounded-full bg-primary/10 text-primary">
              <span className="material-symbols-outlined text-[32px]">vpn_key</span>
            </div>
            <p className="mb-1 font-medium text-text-main">
              {translate("No API keys yet")}
            </p>
            <p className="mb-4 text-sm text-text-muted">
              {translate("Create your first API key to get started")}
            </p>
            <Button icon="add" onClick={() => setShowAddModal(true)}>
              {translate("Create Key")}
            </Button>
          </div>
        ) : (
          <div className="mt-4 border-t border-border-subtle">
            {keys.map((key) => {
              const active = key.isActive !== false;
              return (
                <div
                  key={key.id}
                  className={cn(
                    "group flex items-center justify-between gap-3 border-b border-border-subtle py-3.5 last:border-b-0 min-[820px]:gap-6",
                    !active && "opacity-55"
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-semibold tracking-tight text-text-main">
                        {key.name}
                      </span>
                      <span
                        className={cn(
                          "ml-0.5 inline-flex items-center gap-1 text-[10.5px] font-semibold",
                          active ? "text-success" : "text-text-subtle"
                        )}
                      >
                        <i
                          className={cn(
                            "size-[5px] rounded-full",
                            active ? "bg-success" : "bg-text-subtle"
                          )}
                        />
                        {active ? translate("Enabled") : translate("Paused")}
                      </span>
                    </div>
                    <div className="mt-1.5 flex min-h-[22px] flex-wrap items-center gap-1.5 text-[11px] text-text-subtle">
                      <code className="min-w-0 break-all font-mono text-[11px] tracking-tight text-zinc-600 dark:text-zinc-300">
                        {revealedKeys[key.id] || key.keyMasked || maskKey(key.key)}
                      </code>
                      <button
                        onClick={() => toggleKeyVisibility(key.id)}
                        className={cn(
                          "grid size-[23px] place-items-center rounded-md text-text-subtle transition-colors hover:bg-surface-2 hover:text-text-muted",
                          revealedKeys[key.id] && "text-primary hover:text-primary"
                        )}
                        title={revealedKeys[key.id] ? translate("Hide key") : translate("Show key")}
                      >
                        <span className="material-symbols-outlined text-[14px]">
                          {revealedKeys[key.id] ? "visibility_off" : "visibility"}
                        </span>
                      </button>
                      <button
                        onClick={() => handleCopyKey(key)}
                        className="grid size-[23px] place-items-center rounded-md text-text-subtle transition-colors hover:bg-surface-2 hover:text-text-muted"
                        title={translate("Copy")}
                      >
                        <span className="material-symbols-outlined text-[14px]">
                          {copied === key.id ? "check" : "content_copy"}
                        </span>
                      </button>
                      <span className="mx-1 h-2.5 w-px bg-border" />
                      <span>
                        {translate("Created")}{" "}
                        {new Date(key.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <KeyAccessControls
                      apiKey={key}
                      onChange={(access) => handleUpdateKeyAccess(key.id, access)}
                      onRequestRestrict={() => setConfirmState({
                        title: "Restrict API Key",
                        message: "Restrict API key \"" + key.name + "\"?\n\nIt will only be able to call the combos and models you add. Until you add one, it can call nothing.",
                        onConfirm: async () => {
                          setConfirmState(null);
                          handleUpdateKeyAccess(key.id, { restricted: true, allow: key.access?.allow || [] });
                        }
                      })}
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-3 pt-0.5">
                    <span className="hidden text-[10.5px] text-text-subtle min-[520px]:inline">
                      {active ? translate("Running") : translate("Paused")}
                    </span>
                    <Toggle
                      size="sm"
                      checked={active}
                      onChange={(checked) => {
                        if (active && !checked) {
                          setConfirmState({
                            title: "Pause API Key",
                            message: "Pause API key \"" + key.name + "\"?\n\nThis key will stop working immediately but can be resumed later.",
                            onConfirm: async () => {
                              setConfirmState(null);
                              handleToggleKey(key.id, checked);
                            }
                          });
                        } else {
                          handleToggleKey(key.id, checked);
                        }
                      }}
                      title={active ? "Pause key" : "Resume key"}
                    />
                    <button
                      onClick={() => handleDeleteKey(key.id)}
                      className="grid size-[23px] place-items-center rounded-md text-text-subtle transition-colors hover:bg-danger-soft hover:text-danger"
                      title={translate("Delete API Key")}
                    >
                      <span className="material-symbols-outlined text-[15px]">delete</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex items-center gap-[7px] pt-3 text-[11px] text-text-subtle">
          <span className="material-symbols-outlined text-[14px]">lock</span>
          {translate(
            "Keys are stored in the local database — anyone holding a key can spend your provider quota, so keep them private."
          )}
        </div>
      </section>

      {/* Add Key Modal */}
      <Modal
        isOpen={showAddModal}
        title={translate("Create API Key")}
        onClose={() => {
          setShowAddModal(false);
          setNewKeyName("");
        }}
      >
        <div className="flex flex-col gap-4">
          <Input
            label={translate("Key Name")}
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder="Production Key"
          />
          <div className="flex gap-2">
            <Button onClick={handleCreateKey} fullWidth disabled={!newKeyName.trim()}>
              {translate("Create")}
            </Button>
            <Button
              onClick={() => {
                setShowAddModal(false);
                setNewKeyName("");
              }}
              variant="ghost"
              fullWidth
            >
              {translate("Cancel")}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Created Key Modal */}
      <Modal
        isOpen={!!createdKey}
        title={translate("API Key Created")}
        onClose={() => setCreatedKey(null)}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-warning-border bg-warning-soft p-4">
            <p className="mb-2 text-sm font-medium text-warning">
              {translate("Save this key now!")}
            </p>
            <p className="text-sm text-warning">
              {translate(
                "Store this key securely. You can view or copy it later from the API Keys list."
              )}
            </p>
          </div>
          <div className="flex gap-2">
            <Input
              value={createdKey || ""}
              readOnly
              className="flex-1 font-mono text-sm"
            />
            <Button
              variant="secondary"
              icon={copied === "created_key" ? "check" : "content_copy"}
              onClick={() => copy(createdKey, "created_key")}
            >
              {copied === "created_key" ? translate("Copied") : translate("Copy")}
            </Button>
          </div>
          <Button onClick={() => setCreatedKey(null)} fullWidth>
            {translate("Done")}
          </Button>
        </div>
      </Modal>

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={confirmState?.title || "Confirm"}
        message={confirmState?.message}
        variant="danger"
        confirmText={translate("Delete")}
        cancelText={translate("Cancel")}
      />
    </div>
  );
}
