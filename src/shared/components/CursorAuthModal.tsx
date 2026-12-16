import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Modal, Button, Input } from "@/shared/components";

/**
 * Cursor Auth Modal
 * Auto-detect and import token from Cursor IDE's local SQLite database
 */
export default function CursorAuthModal({ isOpen, onSuccess, onClose }: any) {
  const [accessToken, setAccessToken] = useState("");
  const [machineId, setMachineId] = useState("");
  const [error, setError] = useState(null);
  const [importing, setImporting] = useState(false);
  const [autoDetecting, setAutoDetecting] = useState(false);
  const [autoDetected, setAutoDetected] = useState(false);
  const [windowsManual, setWindowsManual] = useState(false);

  const runAutoDetect = async () => {
    setAutoDetecting(true);
    setError(null);
    setAutoDetected(false);
    setWindowsManual(false);

    try {
      const res = await fetch("/api/oauth/cursor/auto-import");
      const data = await res.json();

      if (data.found) {
        setAccessToken(data.accessToken);
        setMachineId(data.machineId);
        setAutoDetected(true);
      } else if (data.windowsManual) {
        setWindowsManual(true);
      } else {
        setError(data.error || "Could not auto-detect tokens");
      }
    } catch (err) {
      setError("Failed to auto-detect tokens");
    } finally {
      setAutoDetecting(false);
    }
  };

  // Auto-detect tokens when modal opens
  useEffect(() => {
    if (!isOpen) return;
    runAutoDetect();
  }, [isOpen]);

  const handleImportToken = async () => {
    if (!accessToken.trim()) {
      setError("Please enter an access token");
      return;
    }

    if (!machineId.trim()) {
      setError("Please enter a machine ID");
      return;
    }

    setImporting(true);
    setError(null);

    try {
      const res = await fetch("/api/oauth/cursor/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accessToken: accessToken.trim(),
          machineId: machineId.trim(),
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Import failed");
      }

      onSuccess?.();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      title="Connect Cursor IDE"
      subtitle="Import the session tokens Cursor IDE keeps on this machine"
      icon="terminal"
      onClose={onClose}
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            Stored in the local database
          </span>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={importing}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={handleImportToken}
            disabled={importing || !accessToken.trim() || !machineId.trim()}
          >
            {importing ? "Importing..." : "Import token"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {autoDetecting && (
          <div className="pa-oauth-wait" style={{ marginTop: 0 }}>
            <span className="material-symbols-outlined animate-spin">progress_activity</span>
            <span>Auto-detecting tokens from the Cursor IDE database...</span>
          </div>
        )}

        {!autoDetecting && (
          <>
            {autoDetected && (
              <p className="pa-test-status is-ok">
                <span className="material-symbols-outlined">check_circle</span>
                <span>Tokens auto-detected from Cursor IDE successfully</span>
              </p>
            )}

            {windowsManual && (
              <div className="pa-callout is-warning">
                <span className="material-symbols-outlined">info</span>
                <div>
                  <div className="pa-callout-title">Could not read the Cursor database</div>
                  <div className="pa-callout-desc">
                    Open Cursor IDE at least once, then retry. If it still fails, paste the tokens manually below.
                  </div>
                  <Button onClick={runAutoDetect} variant="outline" size="sm">
                    Retry detection
                  </Button>
                </div>
              </div>
            )}

            {!autoDetected && !windowsManual && !error && (
              <div className="pa-callout">
                <span className="material-symbols-outlined">info</span>
                <div>
                  <div className="pa-callout-title">Cursor IDE not detected</div>
                  <div className="pa-callout-desc">Paste the access token and machine ID manually below.</div>
                </div>
              </div>
            )}

            <div>
              <span className="pa-field-label">Access token</span>
              <div className="pa-input-wrap">
                <textarea
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="Access token will be auto-filled..."
                  rows={3}
                  disabled={importing}
                />
              </div>
            </div>

            <div>
              <span className="pa-field-label">Machine ID</span>
              <div className="pa-input-wrap">
                <Input
                  value={machineId}
                  onChange={(e) => setMachineId(e.target.value)}
                  placeholder="Machine ID will be auto-filled..."
                  disabled={importing}
                />
              </div>
            </div>

            {error && (
              <p className="pa-test-status is-error">
                <span className="material-symbols-outlined">error</span>
                <span className="break-words">{error}</span>
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

CursorAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onSuccess: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
