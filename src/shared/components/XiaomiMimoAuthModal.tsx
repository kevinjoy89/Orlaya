import { useState, useEffect, useRef } from "react";
import PropTypes from "prop-types";
import { Modal, Button } from "@/shared/components";
import { translate } from "@/i18n/runtime";

/**
 * Xiaomi MiMo Desktop Plan auth modal.
 *
 * Desktop Plan = Xiaomi account weekly quota (mimo-v2.6 family). Two ways in:
 *   1. Import local MiMo Desktop credentials (~/.local/share/mimocode/auth.json)
 *   2. Server-side login — no Desktop needed; picks a MiMo account cluster
 *      (cn / sgp / ams / ru / in). The account session (passToken) is captured
 *      server-side and stored per connection.
 *
 * Token Plan (cloud sk- API key) uses the standard "API Key" entry point.
 */

const CLUSTERS = [
  { id: "cn", flag: "🇨🇳", name: "China (Mainland)", host: "mimo-server-cn" },
  { id: "sgp", flag: "🇸🇬", name: "Singapore", host: "mimo-server-sgp" },
  { id: "ams", flag: "🇪🇺", name: "Europe · Amsterdam", host: "mimo-server-ams" },
  { id: "ru", flag: "🇷🇺", name: "Russia", host: "mimo-server-ru" },
  { id: "in", flag: "🇮🇳", name: "India", host: "mimo-server-in" },
];

export default function XiaomiMimoAuthModal({ isOpen, onSuccess, onClose }: any) {
  const [phase, setPhase] = useState("detecting"); // detecting | found | not-found | importing
  const [detectResult, setDetectResult] = useState(null);
  const [existingConnection, setExistingConnection] = useState(null);
  const [error, setError] = useState(null);

  // Server-side session login
  const [showClusterModal, setShowClusterModal] = useState(false);
  const [sessBusy, setSessBusy] = useState(false);
  const [sessPolling, setSessPolling] = useState(false);
  const [sessError, setSessError] = useState(null);
  const [sessPageUrl, setSessPageUrl] = useState(null);
  const [sessRegion, setSessRegion] = useState("cn");
  const sessTimerRef = useRef(null);

  const stopSessionPoll = () => {
    if (sessTimerRef.current) {
      clearInterval(sessTimerRef.current);
      sessTimerRef.current = null;
    }
    setSessPolling(false);
  };

  useEffect(() => () => stopSessionPoll(), []);

  // Detect local credentials when the modal opens (non-blocking: never trap the spinner)
  useEffect(() => {
    if (!isOpen) return;

    setPhase("detecting");
    setError(null);
    setDetectResult(null);
    setExistingConnection(null);
    setShowClusterModal(false);
    setSessError(null);

    const runDetect = async () => {
      try {
        const res = await fetch("/api/oauth/xiaomi-mimo/auto-import", {
          signal: AbortSignal.timeout(5000),
        });
        const data = await res.json();

        if (data.found && data.apiKey) {
          setDetectResult(data);
          setPhase("found");

          // Non-blocking: flag an already-imported account
          fetch("/api/providers", { signal: AbortSignal.timeout(3000) })
            .then((r) => r.json())
            .then((provData) => {
              const foundConn = (provData.connections || []).find(
                (c) =>
                  c.provider === "xiaomi-mimo" &&
                  data.uid &&
                  (c.email === `${data.uid}@xiaomi` ||
                    c.providerSpecificData?.uid === data.uid ||
                    c.providerSpecificData?.mimoUserId === data.uid),
              );
              if (foundConn) setExistingConnection(foundConn);
            })
            .catch(() => {});
        } else {
          setPhase("not-found");
        }
      } catch {
        setPhase("not-found");
      }
    };

    runDetect();
  }, [isOpen]);

  // Import the auto-detected local desktop credentials
  const handleImportLocal = async () => {
    if (!detectResult?.apiKey) return;
    setPhase("importing");
    setError(null);

    try {
      const res = await fetch("/api/oauth/xiaomi-mimo/api-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: detectResult.apiKey,
          uid: detectResult.uid,
          baseUrl: detectResult.baseUrl,
          mimoPassToken: detectResult.mimoPassToken || null,
          mimoUserId: detectResult.mimoUserId || null,
          mimoCUserId: detectResult.mimoCUserId || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Import failed");
      onSuccess?.(data.connection);
      onClose();
    } catch (err) {
      setPhase("found");
      setError(err.message);
    }
  };

  // Server-side login (account.xiaomi.com) for the chosen cluster
  const startSessionLogin = async (region) => {
    setSessBusy(true);
    setSessError(null);
    setShowClusterModal(false);
    setSessRegion(region);
    try {
      const res = await fetch("/api/oauth/xiaomi-mimo/login/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region }),
      });
      const data = await res.json();
      if (!res.ok || !data.pageUrl) throw new Error(data.error || "Failed to start login");
      setSessPageUrl(data.pageUrl);
      window.open(data.pageUrl, "mimo-session-login", "width=500,height=760");
      setSessPolling(true);
      const startedAt = Date.now();
      sessTimerRef.current = setInterval(async () => {
        if (Date.now() - startedAt > 14 * 60 * 1000) {
          stopSessionPoll();
          setSessError("Login timed out. Please retry.");
          return;
        }
        try {
          const sres = await fetch(`/api/oauth/xiaomi-mimo/login/status?state=${data.state}`);
          const sd = await sres.json();
          if (sd.status === "pending") return;
          stopSessionPoll();
          if (sd.status !== "done") {
            setSessError(sd.error || "Login session expired — please retry.");
            return;
          }
          const save = await fetch("/api/oauth/xiaomi-mimo/api-key", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              apiKey: "",
              uid: sd.userId || null,
              mimoPassToken: sd.passToken,
              mimoUserId: sd.userId || null,
              mimoCUserId: sd.cUserId || null,
              region: sd.region || sessRegion,
            }),
          });
          const saved = await save.json();
          if (!save.ok || !saved.success) throw new Error(saved.error || "Failed to save credentials");
          onSuccess?.(saved.connection);
          onClose();
        } catch (err) {
          stopSessionPoll();
          setSessError(err.message);
        }
      }, 2500);
    } catch (err) {
      setSessError(err.message);
    } finally {
      setSessBusy(false);
    }
  };

  // The server-login card, shown in both the found and not-found states
  const renderServerLogin = () => (
    <div className="pa-server-login">
      <div className="pa-server-head">
        <span className="material-symbols-outlined">login</span>
        <span className="pa-server-title">Browser login</span>
        <span className="pa-server-hint">No desktop app required</span>
        <span className="pa-server-hint">Weekly quota</span>
      </div>
      {sessPolling ? (
        <div className="flex flex-col gap-2">
          <Button variant="outline" size="sm" fullWidth disabled>
            Waiting for login...
          </Button>
          {sessPageUrl && (
            <Button
              onClick={() => window.open(sessPageUrl, "mimo-session-login", "width=500,height=760")}
              variant="ghost"
              size="sm"
              fullWidth
            >
              Reopen login window
            </Button>
          )}
        </div>
      ) : (
        <Button onClick={() => setShowClusterModal(true)} variant="outline" size="sm" fullWidth disabled={sessBusy}>
          {sessBusy ? "Starting..." : "Choose cluster and sign in"}
        </Button>
      )}
      {sessError && (
        <p className="pa-test-status is-error">
          <span className="material-symbols-outlined">error</span>
          <span className="break-words">{translate(sessError)}</span>
        </p>
      )}
    </div>
  );

  const busy = phase === "detecting" || phase === "importing";

  return (
    <Modal
      isOpen={isOpen}
      title={translate("Connect Xiaomi MiMo")}
      subtitle="Import the desktop credentials or sign in with your Xiaomi account"
      icon="smartphone"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            Credentials stay in the local database
          </span>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            {phase === "found" && existingConnection ? "Close" : "Cancel"}
          </Button>
          {phase === "found" && !existingConnection && (
            <Button size="sm" onClick={handleImportLocal} disabled={busy}>
              Connect with local credentials
            </Button>
          )}
          {phase === "found" && existingConnection && (
            <Button size="sm" onClick={handleImportLocal} disabled={busy}>
              Re-sync local credentials
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {phase === "detecting" && (
          <div className="pa-oauth-wait" style={{ marginTop: 0 }}>
            <span className="material-symbols-outlined animate-spin">progress_activity</span>
            <span>Reading the local MiMo Desktop credentials...</span>
          </div>
        )}

        {phase === "importing" && (
          <div className="pa-oauth-wait" style={{ marginTop: 0 }}>
            <span className="material-symbols-outlined animate-spin">progress_activity</span>
            <span>Connecting...</span>
          </div>
        )}

        {phase === "found" && detectResult && (
          <div className="flex flex-col gap-3">
            <div className="pa-field-label" style={{ margin: 0 }}>
              Desktop plan · local credentials
            </div>

            {existingConnection ? (
              <div className="pa-callout">
                <span className="material-symbols-outlined">check_circle</span>
                <div>
                  <div className="pa-callout-title">This account is already connected</div>
                  <div className="pa-callout-desc">
                    UID {detectResult.uid || "—"} · Status {existingConnection.testStatus === "active" ? "Active" : "Untested"}
                  </div>
                </div>
              </div>
            ) : (
              <div className="pa-callout">
                <span className="material-symbols-outlined">check_circle</span>
                <div>
                  <div className="pa-callout-title">Xiaomi MiMo desktop credentials found</div>
                  <div className="pa-callout-desc">
                    UID {detectResult.uid || "—"} · Source {detectResult.source?.split("/").pop()}
                  </div>
                </div>
              </div>
            )}

            {error && (
              <p className="pa-test-status is-error">
                <span className="material-symbols-outlined">error</span>
                <span className="break-words">{translate(error)}</span>
              </p>
            )}

            <div className="pa-divider" />
            {renderServerLogin()}
          </div>
        )}

        {phase === "not-found" && (
          <div className="flex flex-col gap-3">
            <div className="pa-callout is-warning">
              <span className="material-symbols-outlined">info</span>
              <div>
                <div className="pa-callout-title">No local desktop credentials found</div>
                <div className="pa-callout-desc">
                  You can still sign in through the browser, no desktop client needed.
                </div>
              </div>
            </div>
            {renderServerLogin()}
          </div>
        )}

        {showClusterModal && (
          <div className="pa-submodal-layer">
            <div className="pa-submodal">
              <div className="pa-submodal-head">
                <span className="material-symbols-outlined">public</span>
                <span className="pa-submodal-title">Select account cluster</span>
                <button
                  type="button"
                  onClick={() => setShowClusterModal(false)}
                  className="pa-submodal-close"
                  aria-label="Close"
                >
                  <span className="material-symbols-outlined">close</span>
                </button>
              </div>
              <p className="pa-callout-desc" style={{ margin: 0 }}>
                Choose the region cluster of your Xiaomi account:
              </p>
              <div className="pa-cluster-list">
                {CLUSTERS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => startSessionLogin(c.id)}
                    className="pa-cluster"
                  >
                    <span className="pa-cluster-flag">{c.flag}</span>
                    <span className="pa-cluster-body">
                      <span className="pa-cluster-name">{c.name}</span>
                      <span className="pa-cluster-host">{c.host}</span>
                    </span>
                  </button>
                ))}
              </div>
              <Button onClick={() => setShowClusterModal(false)} variant="ghost" size="sm" fullWidth>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

XiaomiMimoAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onSuccess: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
