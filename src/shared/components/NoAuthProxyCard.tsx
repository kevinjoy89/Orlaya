import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import { translate } from "@/i18n/runtime";

const NONE_PROXY_POOL_VALUE = "__none__";
const STRATEGIES = [
  { value: "none", label: "None (single pool)" },
  { value: "round-robin", label: "Round-robin" },
  { value: "random", label: "Random" },
];

export default function NoAuthProxyCard({ providerId }: any) {
  const [proxyPools, setProxyPools] = useState([]);
  const [proxyPoolId, setProxyPoolId] = useState(NONE_PROXY_POOL_VALUE);
  const [rotateStrategy, setRotateStrategy] = useState("none");
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch("/api/proxy-pools?isActive=true", { cache: "no-store" }).then((r) => r.ok ? r.json() : { proxyPools: [] }),
      fetch("/api/settings", { cache: "no-store" }).then((r) => r.ok ? r.json() : {}),
    ]).then(([poolData, settingsData]) => {
      if (cancelled) return;
      setProxyPools(poolData.proxyPools || []);
      const override = ((settingsData as any).providerStrategies || {})[providerId] || {};
      setProxyPoolId(override.proxyPoolId || NONE_PROXY_POOL_VALUE);
      setRotateStrategy(override.rotateStrategy || "none");
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [providerId]);

  const save = useCallback(async (poolId, strategy) => {
    setSaving(true);
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      const data = res.ok ? await res.json() : {};
      const current = data.providerStrategies || {};
      const override = { ...(current[providerId] || {}) };
      if (poolId === NONE_PROXY_POOL_VALUE) delete override.proxyPoolId;
      else override.proxyPoolId = poolId;
      if (strategy === "none") delete override.rotateStrategy;
      else override.rotateStrategy = strategy;
      const updated = { ...current };
      if (Object.keys(override).length === 0) delete updated[providerId];
      else updated[providerId] = override;
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerStrategies: updated }),
      });
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1500);
    } catch (e) {
      console.log("Save proxy config error:", e);
    } finally {
      setSaving(false);
    }
  }, [providerId]);

  const handlePoolChange = (newPoolId) => {
    setProxyPoolId(newPoolId);
    save(newPoolId, rotateStrategy);
  };

  const handleStrategyChange = (newStrategy) => {
    setRotateStrategy(newStrategy);
    save(proxyPoolId, newStrategy);
  };

  const canRotate = proxyPools.length >= 2;
  const isRotation = rotateStrategy !== "none";

  return (
    <section className="pa-card">
      <div className="pa-card-head">
        <div className="pa-card-heading">
          <h2 className="pa-card-title">{translate("Connections")}</h2>
          <p className="pa-card-sub">{translate("No credentials required")}</p>
        </div>
        {savedFlash && (
          <div className="pa-card-actions">
            <span className="pa-tag-sm pa-tag-green">{translate("Saved")}</span>
          </div>
        )}
      </div>

      <div className="pa-card-body">
        <div className="pa-callout">
          <span className="material-symbols-outlined">lock_open</span>
          <span className="pa-callout-desc">
            {translate("This provider is ready to use. Optionally route requests through a proxy pool to bypass IP-based limits.")}
          </span>
        </div>

        <div className="pa-form-grid">
          <div className="pa-half flex flex-col">
            <span className="pa-field-label">{translate("Proxy Pool")}</span>
            <select
              className="pa-select"
              value={proxyPoolId}
              onChange={(e) => handlePoolChange(e.target.value)}
              disabled={saving || isRotation}
            >
              <option value={NONE_PROXY_POOL_VALUE}>{translate("None (direct)")}</option>
              {proxyPools.map((pool: any) => (
                <option key={pool.id} value={pool.id}>{pool.name}</option>
              ))}
            </select>
            {isRotation && (
              <span className="pa-hint">{translate("Pool selector is ignored when rotation is active - all active pools are used.")}</span>
            )}
          </div>
          <div className="pa-half flex flex-col">
            <span className="pa-field-label">{translate("Rotation Strategy")}</span>
            <select
              className="pa-select"
              value={rotateStrategy}
              onChange={(e) => handleStrategyChange(e.target.value)}
              disabled={saving}
            >
              {STRATEGIES.map((s) => (
                <option key={s.value} value={s.value} disabled={s.value !== "none" && !canRotate}>
                  {translate(s.label)}
                </option>
              ))}
            </select>
            <span className="pa-hint">
              {!canRotate
                ? translate("Need at least 2 active proxy pools for rotation.")
                : isRotation
                  ? rotateStrategy === "round-robin"
                    ? translate("Rotating through all active pools in order. State is in-memory (resets on restart).")
                    : translate("Picking a random pool from the active pools each request.")
                  : translate("Uses the selected pool above. Set to Round-robin or Random to rotate across all active pools.")}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

NoAuthProxyCard.propTypes = {
  providerId: PropTypes.string.isRequired,
};
