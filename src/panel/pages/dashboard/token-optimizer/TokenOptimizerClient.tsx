import { useState, useEffect, useCallback, useRef } from "react";
import {
  Button,
  Input,
  Modal,
  Toggle,
  ConfirmModal,
  SegmentedControl,
} from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { translate, getCurrentLocale, onLocaleChange } from "@/i18n/runtime";
import { cn } from "@/shared/utils/cn";
import {
  WENYAN_LOCALES,
  CAVEMAN_LEVELS,
  PONYTAIL_LEVELS,
} from "../endpoint/endpointConstants";

// Per-optimizer accent palette. Status colors use semantic tokens; the violet
// Caveman accent is decorative and comes from the Tailwind palette with an
// explicit dark-mode lift.
const ACCENTS = {
  rtk: {
    tile: "border-brand-500/20 bg-brand-500/10 text-brand-600 dark:text-brand-400",
    bar: "from-brand-500",
  },
  headroom: {
    tile: "border-info-border bg-info-soft text-info",
    bar: "from-info",
  },
  caveman: {
    tile: "border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-400",
    bar: "from-violet-500",
  },
  ponytail: {
    tile: "border-warning-border bg-warning-soft text-warning",
    bar: "from-warning",
  },
} as const;

type AccentKey = keyof typeof ACCENTS;

// One node in the request-pipeline strip inside the overview panel
function FlowNode({
  icon,
  name,
  sub,
  on,
}: {
  icon: string;
  name: string;
  sub: string;
  on: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-w-[118px] shrink-0 items-center gap-2.5 rounded-[11px] border px-3 py-2 transition-all duration-200",
        on
          ? "border-brand-500/30 bg-brand-500/5 shadow-sm"
          : "border-dashed border-border opacity-55"
      )}
    >
      <span
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-lg",
          on
            ? "bg-brand-500/10 text-brand-600 dark:text-brand-400"
            : "bg-surface-2 text-text-subtle"
        )}
      >
        <span className="material-symbols-outlined text-[15px]">{icon}</span>
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <strong className="whitespace-nowrap text-[12.5px] font-semibold text-text-main">
          {name}
        </strong>
        <small className="mt-0.5 whitespace-nowrap text-[10.5px] text-text-subtle">
          {sub}
        </small>
      </span>
    </div>
  );
}

// Shared building blocks for the four optimizer module cards
function ModuleCard({
  id,
  accent,
  on,
  icon,
  title,
  tag,
  tagHref,
  statusDot,
  statusText,
  children,
  toggle,
}: {
  id: string;
  accent: AccentKey;
  on: boolean;
  icon: string;
  title: string;
  tag: string;
  tagHref?: string;
  statusDot: string;
  statusText: string;
  children: React.ReactNode;
  toggle: React.ReactNode;
}) {
  const a = ACCENTS[accent];
  return (
    <article
      id={id}
      className={cn(
        "relative flex flex-col overflow-hidden rounded-[18px] border bg-surface p-5 shadow-soft transition-all duration-200 hover:-translate-y-0.5 hover:shadow-elevated",
        on ? "border-border hover:border-brand-500/30" : "border-border bg-gradient-to-b from-surface to-bg-alt/40"
      )}
    >
      {/* Top accent strip, visible while the module is enabled */}
      <span
        aria-hidden
        className={cn(
          "absolute inset-x-5 top-0 h-[2.5px] rounded-b-[3px] bg-gradient-to-r to-transparent transition-opacity duration-200",
          a.bar,
          on ? "opacity-90" : "opacity-0"
        )}
      />
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "grid size-11 shrink-0 place-items-center rounded-[13px] border transition-all",
            a.tile,
            !on && "opacity-80 saturate-[.25]"
          )}
        >
          <span className="material-symbols-outlined text-[21px]">{icon}</span>
        </div>
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15.5px] font-semibold tracking-tight text-text-main">
              {title}
            </h3>
            {tagHref ? (
              <a
                href={tagHref}
                target="_blank"
                rel="noreferrer"
                title={tag}
                className="rounded-[5px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tracking-widest text-text-muted transition-colors hover:border-brand-500/40 hover:text-brand-600 dark:hover:text-brand-400"
              >
                {tag}
              </a>
            ) : (
              <span className="rounded-[5px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tracking-widest text-text-muted">
                {tag}
              </span>
            )}
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] font-medium">
            <span
              className={cn(
                "size-[7px] rounded-full ring-[3px]",
                statusDot
              )}
            />
            <span className={statusDot.includes("success") ? "text-success" : statusDot.includes("warning") ? "text-warning" : "text-text-muted"}>
              {statusText}
            </span>
          </div>
        </div>
        {toggle}
      </div>
      {children}
    </article>
  );
}

function ModuleDesc({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-3.5 text-[12.5px] leading-relaxed text-text-muted">
      {children}
    </p>
  );
}

function ModuleFoot({
  impact,
  impactLabel,
  hint,
}: {
  impact: string;
  impactLabel: string;
  hint?: string;
}) {
  return (
    <div className="mt-auto flex items-end justify-between gap-4 pt-[18px]">
      <div className="flex flex-col gap-0.5">
        <strong className="text-[17px] font-bold tracking-tight text-text-main">
          {impact}
        </strong>
        <span className="text-[11px] text-text-subtle">{impactLabel}</span>
      </div>
      {hint && (
        <div className="text-right text-[11px] leading-snug text-text-subtle">
          {hint}
        </div>
      )}
    </div>
  );
}

export default function TokenOptimizerClient() {
  const [rtkEnabled, setRtkEnabledState] = useState(true);
  const [headroomEnabled, setHeadroomEnabled] = useState(false);
  const [headroomUrl, setHeadroomUrl] = useState("http://localhost:8787");
  const [headroomTimeoutMs, setHeadroomTimeoutMs] = useState(3000);
  const [headroomStatus, setHeadroomStatus] = useState({
    installed: false,
    running: false,
    python: null,
    loading: true,
  });
  const [showHeadroomInstallModal, setShowHeadroomInstallModal] =
    useState(false);
  const [headroomActionLoading, setHeadroomActionLoading] = useState(false);
  const [headroomActionError, setHeadroomActionError] = useState("");
  const [headroomExtras, setHeadroomExtras] = useState({
    version: null,
    extras: { code: false, ml: false },
    available: ["code", "ml"],
    loading: false,
  });
  const [pendingExtras, setPendingExtras] = useState([]);
  const [extrasActionLoading, setExtrasActionLoading] = useState(false);
  const [extrasActionError, setExtrasActionError] = useState("");
  const [removingExtra, setRemovingExtra] = useState(null);
  const [installLog, setInstallLog] = useState("");
  const [extrasConfirm, setExtrasConfirm] = useState(null);
  const [codeAware, setCodeAware] = useState(false);
  const [kompress, setKompress] = useState(true);
  const [restartingProxy, setRestartingProxy] = useState(false);
  const logPollRef = useRef(null);
  const [cavemanEnabled, setCavemanEnabled] = useState(false);
  const [cavemanLevel, setCavemanLevel] = useState("full");
  const [ponytailEnabled, setPonytailEnabled] = useState(false);
  const [ponytailLevel, setPonytailLevel] = useState("full");
  const [pxpipeEnabled, setPxpipeEnabled] = useState(false);
  const [pxpipeMinChars, setPxpipeMinChars] = useState(25000);
  const [pxpipeStatus, setPxpipeStatus] = useState({
    installed: false,
    installing: false,
    running: false,
    version: null,
    loading: true,
  });
  const [pxpipeHealth, setPxpipeHealth] = useState(null);
  const [showPxpipeModal, setShowPxpipeModal] = useState(false);
  const [pxpipeActionLoading, setPxpipeActionLoading] = useState(false);
  const [pxpipeActionError, setPxpipeActionError] = useState("");
  const [locale, setLocale] = useState("en");

  const { copied, copy } = useCopyToClipboard();

  useEffect(() => {
    setLocale(getCurrentLocale());
    return onLocaleChange(() => setLocale(getCurrentLocale()));
  }, []);

  const isWenyanLocale = WENYAN_LOCALES.includes(locale);
  const visibleCavemanLevels = isWenyanLocale
    ? CAVEMAN_LEVELS
    : CAVEMAN_LEVELS.filter((lvl) => !lvl.wenyan);

  useEffect(() => {
    const current = CAVEMAN_LEVELS.find((lvl) => lvl.id === cavemanLevel);
    if (current?.wenyan && !isWenyanLocale) {
      setCavemanLevel("ultra");
      patchSetting({ cavemanLevel: "ultra" });
    }
  }, [isWenyanLocale, cavemanLevel]);

  const patchSetting = async (patch) => {
    try {
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
    } catch (error) {
      console.log("Error updating setting:", error);
    }
  };

  const handleRtkEnabled = async (value) => {
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rtkEnabled: value }),
      });
      if (res.ok) setRtkEnabledState(value);
    } catch (error) {
      console.log("Error updating rtkEnabled:", error);
    }
  };

  const handleCavemanEnabled = (value) => {
    setCavemanEnabled(value);
    patchSetting({ cavemanEnabled: value });
  };

  const handleHeadroomEnabled = (value) => {
    const nextUrl = headroomUrl.trim() || "http://localhost:8787";
    setHeadroomUrl(nextUrl);
    setHeadroomEnabled(value);
    patchSetting({ headroomEnabled: value, headroomUrl: nextUrl });
  };

  const handleHeadroomUrlBlur = async () => {
    const next = headroomUrl.trim() || "http://localhost:8787";
    setHeadroomUrl(next);
    await patchSetting({ headroomUrl: next });
    refreshHeadroomStatus();
  };

  const refreshHeadroomStatus = useCallback(async () => {
    setHeadroomStatus((s) => ({ ...s, loading: true }));
    try {
      const res = await fetch("/api/headroom/status", {
        headers: { "Cache-Control": "no-store" },
      });
      const data = await res.json();
      setHeadroomStatus({ ...data, loading: false });
      if (!data?.installed) {
        setHeadroomExtras({
          version: null,
          extras: { code: false, ml: false },
          available: ["code", "ml"],
          loading: false,
        });
        setPendingExtras([]);
        return;
      }
      try {
        const er = await fetch("/api/headroom/extras", {
          headers: { "Cache-Control": "no-store" },
        });
        if (!er.ok) throw new Error("extras status failed");
        const ed = await er.json();
        setHeadroomExtras((s) => ({
          ...s,
          version: ed.version ?? null,
          extras: ed.extras || { code: false, ml: false },
          available: ed.available || ["code", "ml"],
          loading: false,
        }));
        setPendingExtras([]);
      } catch {
        setHeadroomExtras({
          version: null,
          extras: { code: false, ml: false },
          available: ["code", "ml"],
          loading: false,
        });
        setPendingExtras([]);
      }
    } catch {
      setHeadroomStatus({
        installed: false,
        running: false,
        python: null,
        loading: false,
      });
      setHeadroomExtras({
        version: null,
        extras: { code: false, ml: false },
        available: ["code", "ml"],
        loading: false,
      });
      setPendingExtras([]);
    }
  }, []);

  const handleHeadroomStart = useCallback(async () => {
    setHeadroomActionError("");
    setHeadroomActionLoading(true);
    try {
      const res = await fetch("/api/headroom/start", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to start proxy");
      await refreshHeadroomStatus();
    } catch (e) {
      setHeadroomActionError(e.message);
    } finally {
      setHeadroomActionLoading(false);
    }
  }, [refreshHeadroomStatus]);

  const handleHeadroomStop = useCallback(async () => {
    setHeadroomActionLoading(true);
    try {
      await fetch("/api/headroom/stop", { method: "POST" });
      await refreshHeadroomStatus();
    } finally {
      setHeadroomActionLoading(false);
    }
  }, [refreshHeadroomStatus]);

  const togglePendingExtra = (extra) => {
    setPendingExtras((cur) =>
      cur.includes(extra) ? cur.filter((e) => e !== extra) : [...cur, extra]
    );
  };

  // Poll the install log tail while a pip install/uninstall is running.
  const startLogPolling = useCallback(() => {
    setInstallLog("");
    if (logPollRef.current) clearInterval(logPollRef.current);
    const tick = async () => {
      try {
        const r = await fetch("/api/headroom/extras?log=1", {
          headers: { "Cache-Control": "no-store" },
        });
        const d = await r.json().catch(() => ({}));
        if (typeof d.log === "string") setInstallLog(d.log);
      } catch { /* ignore transient poll errors */ }
    };
    tick();
    logPollRef.current = setInterval(tick, 1500);
  }, []);

  const stopLogPolling = useCallback(() => {
    if (logPollRef.current) {
      clearInterval(logPollRef.current);
      logPollRef.current = null;
    }
  }, []);

  useEffect(() => () => stopLogPolling(), [stopLogPolling]);

  const installExtrasConfirmed = useCallback(async () => {
    if (pendingExtras.length === 0) return;
    setExtrasActionLoading(true);
    setExtrasActionError("");
    startLogPolling();
    try {
      const res = await fetch("/api/headroom/extras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extras: pendingExtras }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Install failed");
      setHeadroomExtras((s) => ({
        ...s,
        version: data.version ?? s.version,
        extras: data.extras || s.extras,
      }));
      setPendingExtras([]);
    } catch (e) {
      setExtrasActionError(e.message);
    } finally {
      stopLogPolling();
      setExtrasActionLoading(false);
    }
  }, [pendingExtras, startLogPolling, stopLogPolling]);

  const removeExtraConfirmed = useCallback(async (extra) => {
    setRemovingExtra(extra);
    setExtrasActionError("");
    startLogPolling();
    try {
      const res = await fetch("/api/headroom/extras", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extras: [extra] }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Remove failed");
      setHeadroomExtras((s) => ({
        ...s,
        version: data.version ?? s.version,
        extras: data.extras || s.extras,
      }));
    } catch (e) {
      setExtrasActionError(e.message);
    } finally {
      stopLogPolling();
      setRemovingExtra(null);
    }
  }, [startLogPolling, stopLogPolling]);

  const handleInstallExtras = useCallback(() => {
    if (pendingExtras.length === 0) return;
    // Warn about the heavy ~1GB torch download before installing [ml].
    if (pendingExtras.includes("ml")) {
      setExtrasConfirm({
        title: translate("Install [ml]"),
        message: translate("[ml] downloads ~1 GB (torch + huggingface-hub). Continue?"),
        confirmText: translate("Install"),
        variant: "primary",
        onConfirm: installExtrasConfirmed,
      });
      return;
    }
    installExtrasConfirmed();
  }, [pendingExtras, installExtrasConfirmed]);

  const handleRemoveExtra = useCallback((extra) => {
    setExtrasConfirm({
      title: translate(`Remove [${extra}]`),
      message: translate(`Remove [${extra}] and its packages?`),
      confirmText: translate("Remove"),
      variant: "danger",
      onConfirm: () => removeExtraConfirmed(extra),
    });
  }, [removeExtraConfirmed]);

  // Toggle an extra's active state (persist setting), then restart the proxy so
  // the new --code-aware / --disable-kompress flags take effect.
  const toggleExtraActive = useCallback(async (extra, value) => {
    setExtrasActionError("");
    if (extra === "code") setCodeAware(value);
    if (extra === "ml") setKompress(value);
    const key = extra === "code" ? "headroomCodeAware" : "headroomKompress";
    await patchSetting({ [key]: value });
    if (!headroomStatus.running) return;
    setRestartingProxy(true);
    try {
      const res = await fetch("/api/headroom/restart", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Restart failed");
      await refreshHeadroomStatus();
    } catch (e) {
      setExtrasActionError(e.message);
    } finally {
      setRestartingProxy(false);
    }
  }, [headroomStatus.running, refreshHeadroomStatus]);

  const handleCavemanLevel = (level) => {
    setCavemanLevel(level);
    patchSetting({ cavemanLevel: level });
  };

  const handlePonytailEnabled = (value) => {
    setPonytailEnabled(value);
    patchSetting({ ponytailEnabled: value });
  };

  const handlePonytailLevel = (level) => {
    setPonytailLevel(level);
    patchSetting({ ponytailLevel: level });
  };

  const refreshPxpipeStatus = useCallback(async () => {
    setPxpipeStatus((s) => ({ ...s, loading: true }));
    try {
      const res = await fetch("/api/pxpipe/status", {
        headers: { "Cache-Control": "no-store" },
      });
      const data = await res.json();
      setPxpipeStatus({ ...data, loading: false });
      if (typeof data.minChars === "number") setPxpipeMinChars(data.minChars);
    } catch {
      setPxpipeStatus({ installed: false, installing: false, running: false, version: null, loading: false });
    }
  }, []);

  const runPxpipeHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/pxpipe/health", { method: "POST" });
      setPxpipeHealth(await res.json());
    } catch (e) {
      setPxpipeHealth({ healthy: false, checks: [], error: e.message });
    }
  }, []);

  const pxpipeAction = useCallback(
    async (endpoint) => {
      setPxpipeActionError("");
      setPxpipeActionLoading(true);
      try {
        const res = await fetch(`/api/pxpipe/${endpoint}`, { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `PXPIPE ${endpoint} failed`);
        await refreshPxpipeStatus();
        await runPxpipeHealth();
      } catch (e) {
        setPxpipeActionError(e.message);
      } finally {
        setPxpipeActionLoading(false);
      }
    },
    [refreshPxpipeStatus, runPxpipeHealth]
  );

  const handlePxpipeEnabled = (value) => {
    setPxpipeEnabled(value);
    patchSetting({ pxpipeEnabled: value });
  };

  const handlePxpipeMinCharsBlur = () => {
    const next = Math.max(0, Number(pxpipeMinChars) || 25000);
    setPxpipeMinChars(next);
    patchSetting({ pxpipeMinChars: next });
  };

  const handleHeadroomTimeoutBlur = () => {
    const raw = Math.round(Number(headroomTimeoutMs));
    const next = Number.isFinite(raw) && raw > 0 ? raw : 3000;
    setHeadroomTimeoutMs(next);
    patchSetting({ headroomTimeoutMs: next });
  };

  useEffect(() => {
    const loadSettings = async () => {
      try {
        const res = await fetch("/api/settings");
        if (res.ok) {
          const data = await res.json();
          setRtkEnabledState(data.rtkEnabled !== false);
          setHeadroomEnabled(!!data.headroomEnabled);
          setHeadroomUrl(data.headroomUrl || "http://localhost:8787");
          if (typeof data.headroomTimeoutMs === "number") setHeadroomTimeoutMs(data.headroomTimeoutMs);
          setCodeAware(data.headroomCodeAware === true);
          setKompress(data.headroomKompress !== false);
          setCavemanEnabled(!!data.cavemanEnabled);
          setCavemanLevel(data.cavemanLevel || "full");
          setPonytailEnabled(!!data.ponytailEnabled);
          setPonytailLevel(data.ponytailLevel || "full");
          setPxpipeEnabled(!!data.pxpipeEnabled);
          if (typeof data.pxpipeMinChars === "number") setPxpipeMinChars(data.pxpipeMinChars);
          refreshHeadroomStatus();
          // PRD: run the PXPIPE health check automatically when the page opens
          refreshPxpipeStatus().then(runPxpipeHealth);
        }
      } catch {}
    };
    loadSettings();
  }, [refreshHeadroomStatus, refreshPxpipeStatus, runPxpipeHealth]);

  const headroomRunning = !!headroomStatus.running;
  const headroomStatusLabel = headroomStatus.loading
    ? translate("Checking…")
    : headroomRunning
      ? translate("Running")
      : (headroomStatus as any).localUrl !== false && !headroomStatus.installed
        ? translate("Not installed")
        : (headroomStatus as any).localUrl !== false
          ? translate("Stopped")
          : translate("External");
  const headroomLocalUrl = (headroomStatus as any).localUrl !== false;
  const headroomCanStart = !!(headroomStatus as any).canStart;
  const headroomManaged =
    headroomLocalUrl && !!(headroomStatus as any).managedPid;
  const headroomStatusDot = headroomRunning
    ? "bg-success ring-success/10"
    : headroomStatus.loading
      ? "bg-info ring-info/10"
      : "bg-warning ring-warning/10";

  const pxpipeHealthy = pxpipeHealth?.healthy === true;
  const pxpipeStatusLabel = pxpipeStatus.loading
    ? translate("Checking…")
    : pxpipeStatus.installing
      ? translate("Installing…")
      : !pxpipeStatus.installed
        ? translate("Not installed")
        : pxpipeHealthy
          ? translate("Healthy")
          : pxpipeStatus.running
            ? translate("Running")
            : translate("Stopped");
  const pxpipeChipClass =
    pxpipeHealthy || pxpipeStatus.running
      ? "bg-success/15 text-success"
      : "bg-warning/15 text-warning";

  const activeCount = [
    rtkEnabled,
    headroomEnabled,
    cavemanEnabled,
    ponytailEnabled,
  ].filter(Boolean).length;

  const enabledDot = "bg-success ring-success/10 text-success";
  const disabledDot = "bg-text-subtle ring-transparent text-text-muted";

  return (
    <div className="space-y-6">
      {/* ============ Overview: request optimization pipeline ============ */}
      <section className="relative overflow-hidden rounded-[22px] border border-brand-500/20 bg-surface p-6 shadow-soft">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-gradient-to-bl from-brand-500/8 via-transparent to-transparent"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -right-16 -top-24 size-56 rounded-full border border-brand-500/10"
        />
        <div className="relative flex items-start justify-between gap-6">
          <div className="min-w-0">
            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-brand-600 dark:text-brand-400">
              Optimization Flow
            </div>
            <h2 className="text-[19px] font-semibold tracking-tight text-text-main">
              {translate("Request optimization flow")}
            </h2>
            <p className="mt-1.5 max-w-[520px] text-[13px] leading-relaxed text-text-muted">
              {translate(
                "Four optimizers act on different stages of a request and combine freely. Disabling one skips its stage."
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-baseline gap-1.5 pt-1">
            <strong className="text-[38px] font-bold leading-none tracking-tight text-brand-600 dark:text-brand-400">
              {activeCount}
            </strong>
            <span className="text-xs text-text-muted">
              / 4 {translate("Enabled")}
            </span>
          </div>
        </div>

        <div className="relative mt-5 flex items-center gap-1.5 overflow-x-auto rounded-2xl border border-brand-500/15 bg-surface/70 px-4 py-3.5 scrollbar-hide">
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1 text-xs font-semibold text-text-muted">
            <span className="material-symbols-outlined text-[14px]">
              arrow_forward
            </span>
            {translate("Request")}
          </div>
          <span aria-hidden className="h-px w-4 shrink-0 bg-gradient-to-r from-border to-brand-500/40" />
          <FlowNode
            icon="terminal"
            name="RTK"
            sub={translate("Tool output")}
            on={rtkEnabled}
          />
          <span aria-hidden className="h-px w-4 shrink-0 bg-gradient-to-r from-border to-brand-500/40" />
          <FlowNode
            icon="layers"
            name="Headroom"
            sub={translate("Context")}
            on={headroomEnabled}
          />
          <span aria-hidden className="h-px w-4 shrink-0 bg-gradient-to-r from-border to-brand-500/40" />
          <FlowNode
            icon="chat"
            name="Caveman"
            sub={translate("Model output")}
            on={cavemanEnabled}
          />
          <span aria-hidden className="h-px w-4 shrink-0 bg-gradient-to-r from-border to-brand-500/40" />
          <FlowNode
            icon="code"
            name="Ponytail"
            sub={translate("Output style")}
            on={ponytailEnabled}
          />
          <span aria-hidden className="h-px w-4 shrink-0 bg-gradient-to-r from-border to-brand-500/40" />
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1 text-xs font-semibold text-text-muted">
            {translate("Response")}
            <span className="material-symbols-outlined text-[14px]">
              arrow_forward
            </span>
          </div>
        </div>

        <div className="relative mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="inline-flex items-center gap-1.5 text-xs text-text-muted">
            <i className="size-[7px] rounded-full bg-success ring-[3px] ring-success/10" />
            RTK · {translate("Input tokens drop by an estimated 60–90%")}
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs text-text-muted">
            <i className="size-[7px] rounded-full bg-success ring-[3px] ring-success/10" />
            Caveman · {translate("Output tokens drop by an estimated ~65%")}
          </span>
          <span className="ml-auto text-xs text-text-subtle">
            {translate("Changes take effect immediately")}
          </span>
        </div>
      </section>

      {/* ============ Optimizer module cards ============ */}
      <div className="flex items-end justify-between gap-5 px-0.5 pt-2">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-text-main">
            {translate("Optimizers")}
          </h2>
          <p className="mt-1 text-[12.5px] text-text-muted">
            {translate("Arranged by request stage, each with an independent switch")}
          </p>
        </div>
        <div className="flex items-center gap-3.5 text-[11.5px] text-text-subtle">
          <span className="inline-flex items-center gap-1.5">
            <i className="size-[7px] rounded-full bg-success" />
            {translate("Running")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="size-[7px] rounded-full bg-border-hover" />
            {translate("Not enabled")}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-[18px] min-[1200px]:grid-cols-2">
        {/* ---- RTK ---- */}
        <ModuleCard
          id="rtk"
          accent="rtk"
          on={rtkEnabled}
          icon="terminal"
          title={translate("Compress tool output")}
          tag="RTK"
          tagHref="https://github.com/rtk-ai/rtk"
          statusDot={rtkEnabled ? enabledDot : disabledDot}
          statusText={rtkEnabled ? translate("Enabled") : translate("Not enabled")}
          toggle={
            <Toggle
              checked={rtkEnabled}
              onChange={() => handleRtkEnabled(!rtkEnabled)}
              aria-label={translate("Compress tool output")}
            />
          }
        >
          <ModuleDesc>
            {translate(
              "Detects and compresses git, grep, ls, tree and log tool output, cutting input tokens without losing key information."
            )}
          </ModuleDesc>
          <div className="mt-3.5 flex flex-wrap gap-1.5">
            {["git", "grep", "ls", "tree", "logs"].map((tool) => (
              <span
                key={tool}
                className="inline-flex h-6 items-center rounded-md bg-surface-2 px-2 text-[11px] font-medium text-text-muted"
              >
                {tool}
              </span>
            ))}
          </div>
          <ModuleFoot
            impact="60–90%"
            impactLabel={translate("fewer input tokens")}
            hint={translate("On by default, no extra service needed")}
          />
        </ModuleCard>

        {/* ---- Headroom ---- */}
        <ModuleCard
          id="headroom"
          accent="headroom"
          on={headroomEnabled}
          icon="layers"
          title={translate("Compress context")}
          tag="Headroom"
          tagHref="https://github.com/chopratejas/headroom"
          statusDot={headroomStatusDot}
          statusText={headroomStatusLabel}
          toggle={
            <Toggle
              checked={headroomEnabled}
              onChange={() => handleHeadroomEnabled(!headroomEnabled)}
              aria-label={translate("Compress context")}
            />
          }
        >
          <ModuleDesc>
            {translate(
              "Compress prompts via /v1/compress before routing to the model"
            )}
          </ModuleDesc>
          {headroomStatus.installed && (
            <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-text-muted">
                {translate("Compression extras")}
                {headroomExtras.version ? ` · v${headroomExtras.version}` : ""}:
              </span>
              {headroomExtras.available.map((extra) => {
                const installed = !!headroomExtras.extras[extra];
                const pending = pendingExtras.includes(extra);
                const extraTitle =
                  extra === "code"
                    ? translate("tree-sitter AST compression for code responses")
                    : translate("Kompress-v2 HF model for prose/agentic traces (~+1GB)");

                if (installed) {
                  const active = extra === "code" ? codeAware : kompress;
                  return (
                    <div
                      key={extra}
                      className="flex items-center gap-1.5 rounded-md border border-success-border bg-success-soft px-2 py-1 text-xs text-text"
                      title={extraTitle}
                    >
                      <Toggle
                        size="sm"
                        checked={active}
                        disabled={restartingProxy}
                        onChange={() => toggleExtraActive(extra, !active)}
                      />
                      <span className="font-medium">[{extra}]</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveExtra(extra)}
                        disabled={removingExtra === extra}
                        className="ml-1 text-danger underline hover:opacity-80 disabled:opacity-50"
                        title={translate(`Uninstall [${extra}]`)}
                      >
                        {removingExtra === extra ? translate("Uninstalling…") : translate("Uninstall")}
                      </button>
                    </div>
                  );
                }

                return (
                  <label
                    key={extra}
                    className={cn(
                      "flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
                      pending
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-dashed border-border-hover text-text-muted hover:bg-surface-2"
                    )}
                    title={extraTitle}
                  >
                    <input
                      type="checkbox"
                      className="h-3 w-3"
                      checked={pending}
                      onChange={() => togglePendingExtra(extra)}
                    />
                    <span className="font-medium">[{extra}]</span>
                    <span className="opacity-70">{translate("not installed")}</span>
                  </label>
                );
              })}
              {pendingExtras.length > 0 && (
                <button
                  onClick={handleInstallExtras}
                  disabled={extrasActionLoading}
                  className="rounded-md bg-primary px-2.5 py-1 text-xs text-white hover:opacity-90 disabled:opacity-50"
                >
                  {extrasActionLoading
                    ? translate("Installing…")
                    : translate(`Install [proxy,${pendingExtras.join(",")}]`)}
                </button>
              )}
              {extrasActionError && (
                <p className="w-full text-xs text-danger">{translate(extrasActionError)}</p>
              )}
              {restartingProxy && (
                <p className="w-full text-xs text-text-muted">{translate("Restarting proxy…")}</p>
              )}
              {(extrasActionLoading || removingExtra) && installLog && (
                <pre className="custom-scrollbar mt-1 max-h-32 w-full overflow-auto rounded bg-surface-2 p-2 text-[10px] leading-tight text-text-muted whitespace-pre-wrap">
                  {installLog}
                </pre>
              )}
            </div>
          )}
          <div className="mt-3.5 flex items-center gap-2 rounded-[9px] border border-border bg-surface-2 px-2.5 py-2">
            <span className="material-symbols-outlined text-[14px] text-text-subtle">
              dns
            </span>
            <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-muted">
              {headroomUrl}
            </code>
            <button
              type="button"
              onClick={() => setShowHeadroomInstallModal(true)}
              className="h-[25px] shrink-0 rounded-md border border-border-hover bg-surface px-2.5 text-[11px] font-medium text-text transition-colors hover:border-brand-500 hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-brand-500/10 dark:hover:text-brand-400"
            >
              {translate(headroomRunning ? "Manage" : "Setup Headroom")}
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-snug text-text-subtle">
            {translate(
              "Installing adds the package; use on/off to activate it (restarts the proxy). Default install is [proxy] only (SmartCrusher for JSON). Adding [code] enables AST compression (Python/JS/TS/Go/Rust/Java/C/C++/Perl). Adding [ml] enables the Kompress-v2 HF model for prose/agentic traces but adds ~1 GB (torch + huggingface-hub)."
            )}
          </p>
          <ModuleFoot
            impact={translate("Enable as needed")}
            impactLabel={translate("Requires a local service")}
          />
        </ModuleCard>

        {/* ---- Caveman ---- */}
        <ModuleCard
          id="caveman"
          accent="caveman"
          on={cavemanEnabled}
          icon="chat"
          title={translate("Compress LLM output")}
          tag="Caveman"
          tagHref="https://github.com/JuliusBrussee/caveman"
          statusDot={cavemanEnabled ? enabledDot : disabledDot}
          statusText={cavemanEnabled ? translate("Enabled") : translate("Not enabled")}
          toggle={
            <Toggle
              checked={cavemanEnabled}
              onChange={() => handleCavemanEnabled(!cavemanEnabled)}
              aria-label={translate("Compress LLM output")}
            />
          }
        >
          <ModuleDesc>
            {translate(
              "Refines the system prompt so the model says the same with fewer words, directly cutting output tokens."
            )}
          </ModuleDesc>
          <div className={cn("mt-4 border-t border-dashed border-border pt-4", !cavemanEnabled && "opacity-55")}>
            <div className="flex items-center justify-between gap-2.5">
              <span className="text-[11px] font-semibold tracking-wide text-text-subtle">
                {translate("Compression level")}
              </span>
              <div
                aria-disabled={!cavemanEnabled}
                className={cn(!cavemanEnabled && "pointer-events-none")}
              >
                <SegmentedControl
                  size="sm"
                  value={cavemanLevel}
                  onChange={handleCavemanLevel}
                  options={visibleCavemanLevels.map((lvl) => ({
                    value: lvl.id,
                    label: translate(lvl.label),
                    title: translate(lvl.desc),
                  }))}
                />
              </div>
            </div>
            <p className="mt-2 min-h-4 text-[11px] text-text-subtle">
              {translate(
                CAVEMAN_LEVELS.find((lvl) => lvl.id === cavemanLevel)?.desc
              )}
            </p>
          </div>
          <ModuleFoot
            impact="~65%"
            impactLabel={translate("fewer output tokens (up to 87%)")}
          />
        </ModuleCard>

        {/* ---- Ponytail ---- */}
        <ModuleCard
          id="ponytail"
          accent="ponytail"
          on={ponytailEnabled}
          icon="code"
          title={translate("Lazy senior dev")}
          tag="Ponytail"
          tagHref="https://github.com/DietrichGebert/ponytail"
          statusDot={ponytailEnabled ? enabledDot : disabledDot}
          statusText={ponytailEnabled ? translate("Enabled") : translate("Not enabled")}
          toggle={
            <Toggle
              checked={ponytailEnabled}
              onChange={() => handlePonytailEnabled(!ponytailEnabled)}
              aria-label={translate("Lazy senior dev")}
            />
          }
        >
          <ModuleDesc>
            {translate(
              "Guides the model toward minimal code: avoid over-engineering (YAGNI), reuse the stdlib, delete over add."
            )}
          </ModuleDesc>
          <div className={cn("mt-4 border-t border-dashed border-border pt-4", !ponytailEnabled && "opacity-55")}>
            <div className="flex items-center justify-between gap-2.5">
              <span className="text-[11px] font-semibold tracking-wide text-text-subtle">
                {translate("Simplification level")}
              </span>
              <div
                aria-disabled={!ponytailEnabled}
                className={cn(!ponytailEnabled && "pointer-events-none")}
              >
                <SegmentedControl
                  size="sm"
                  value={ponytailLevel}
                  onChange={handlePonytailLevel}
                  options={PONYTAIL_LEVELS.map((lvl) => ({
                    value: lvl.id,
                    label: translate(lvl.label),
                    title: translate(lvl.desc),
                  }))}
                />
              </div>
            </div>
            <p className="mt-2 min-h-4 text-[11px] text-text-subtle">
              {translate(
                PONYTAIL_LEVELS.find((lvl) => lvl.id === ponytailLevel)?.desc
              )}
            </p>
          </div>
          <ModuleFoot
            impact={translate("Less code")}
            impactLabel={translate("Focused changes and shorter replies")}
          />
        </ModuleCard>
      </div>

      {/* PXPIPE hidden from UI — experimental, not exposed to users yet */}
      {false && (
        <div className="flex items-center justify-between gap-4 rounded-[18px] border border-border bg-surface p-5 shadow-soft flex-wrap">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-medium">
                Compress prompts as images{" "}
                <a
                  href="https://github.com/teamchong/pxpipe"
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-normal text-primary underline hover:opacity-80"
                >
                  (PXPIPE)
                </a>
              </p>
              <span className={`rounded px-2 py-0.5 text-xs ${pxpipeChipClass}`}>
                {pxpipeStatusLabel}
              </span>
              <button
                type="button"
                onClick={() => setShowPxpipeModal(true)}
                className="text-xs text-primary underline hover:opacity-80"
              >
                {pxpipeStatus.installed ? "Manage" : "Setup"}
              </button>
              <a
                href="/dashboard/pxpipe"
                className="text-xs text-primary underline hover:opacity-80"
              >
                Dashboard
              </a>
            </div>
            <p className="mt-1 text-sm text-text-muted">
              Transforms large textual context into optimized images before
              sending to the LLM. Ideal for huge prompts, tool outputs and long
              conversations.
            </p>
          </div>
          <Toggle
            checked={pxpipeEnabled}
            disabled={!pxpipeStatus.installed}
            onChange={() => handlePxpipeEnabled(!pxpipeEnabled)}
          />
        </div>
      )}

      {/* ============ Notice ============ */}
      <div className="mt-1 flex items-center gap-3 rounded-[14px] border border-dashed border-border-hover bg-surface/60 px-4 py-3.5 text-xs leading-relaxed text-text-muted">
        <span className="material-symbols-outlined shrink-0 text-[16px] text-brand-600 dark:text-brand-400">
          info
        </span>
        <span className="min-w-0 flex-1">
          <strong className="font-semibold text-text-main">{translate("Tip:")}</strong>{" "}
          {translate(
            "All switches save automatically; installing or toggling Headroom extras restarts the local proxy."
          )}
        </span>
      </div>

      <Modal
        isOpen={showHeadroomInstallModal}
        title={translate(headroomRunning ? "Headroom" : "Setup Headroom")}
        onClose={() => setShowHeadroomInstallModal(false)}
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between text-sm">
            <span>{translate("Status")}</span>
            <span
              className={headroomRunning ? "text-success" : "text-warning"}
            >
              {headroomStatusLabel}
            </span>
          </div>
          {headroomRunning && (
            <a
              href="/api/headroom/proxy/dashboard"
              target="_blank"
              rel="noreferrer"
              className="w-full rounded border border-border px-4 py-2 text-center text-sm hover:bg-surface-2"
            >
              {translate("Open Headroom Dashboard")}
            </a>
          )}
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">{translate("Proxy URL")}</p>
            <Input
              value={headroomUrl}
              onChange={(e) => setHeadroomUrl(e.target.value)}
              onBlur={handleHeadroomUrlBlur}
              placeholder="http://localhost:8787"
              className="font-mono text-sm"
            />
            <p className="text-xs text-text-muted">
              {translate("Use a local proxy for Start/Stop, or an external Docker sidecar like http://headroom:8787.")}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">{translate("Timeout (ms)")}</p>
            <Input
              value={String(headroomTimeoutMs)}
              onChange={(e) => setHeadroomTimeoutMs(e.target.value)}
              onBlur={handleHeadroomTimeoutBlur}
              placeholder="3000"
              className="font-mono text-sm"
            />
            <p className="text-xs text-text-muted">
              {translate("Request timeout in milliseconds. Defaults to 3000 ms.")}
            </p>
          </div>
          {headroomManaged ? (
            <Button
              onClick={handleHeadroomStop}
              variant="ghost"
              fullWidth
              disabled={headroomActionLoading}
            >
              {headroomActionLoading ? translate("Stopping…") : translate("Stop Headroom")}
            </Button>
          ) : headroomRunning ? (
            <p className="text-sm text-success">
              {translate("Headroom proxy is reachable. You can enable the token saver.")}
            </p>
          ) : headroomCanStart ? (
            <Button
              onClick={handleHeadroomStart}
              fullWidth
              disabled={headroomActionLoading}
            >
              {headroomActionLoading ? translate("Starting…") : translate("Start Headroom")}
            </Button>
          ) : !headroomLocalUrl ? (
            <p className="text-sm text-warning">
              {translate("Start Headroom separately at the configured URL, then recheck.")}
            </p>
          ) : !headroomStatus.python ? (
            <p className="text-sm text-warning">
              {translate("Python ≥ 3.10 required for local managed mode. Install Python first, or use an external proxy URL.")}
            </p>
          ) : (
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium">{translate("Install then click Start:")}</p>
              <div className="flex items-center gap-2">
                <pre className="flex-1 rounded bg-black/5 p-2 font-mono text-xs overflow-x-auto dark:bg-white/5">
                  {`pip install "headroom-ai[proxy]"`}
                </pre>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    copy(`pip install "headroom-ai[proxy]"`)
                  }
                >
                  {copied ? translate("Copied") : translate("Copy")}
                </Button>
              </div>
            </div>
          )}
          {headroomActionError && (
            <p className="text-sm text-warning">{translate(headroomActionError)}</p>
          )}
          <div className="flex gap-2">
            <Button
              onClick={() => refreshHeadroomStatus()}
              variant="ghost"
              fullWidth
            >
              {translate("Recheck")}
            </Button>
            <Button
              onClick={() => setShowHeadroomInstallModal(false)}
              fullWidth
            >
              {translate("Done")}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={false}
        title={pxpipeStatus.installed ? "PXPIPE" : "Setup PXPIPE"}
        onClose={() => setShowPxpipeModal(false)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-muted">
            Compress prompts using multimodal encoding. Runs in-process — no
            extra server or environment variables required.
          </p>
          <div className="flex items-center justify-between text-sm">
            <span>Status</span>
            <span className={pxpipeHealthy || pxpipeStatus.running ? "text-success" : "text-warning"}>
              {pxpipeStatusLabel}
              {pxpipeStatus.version ? ` · v${pxpipeStatus.version}` : ""}
            </span>
          </div>
          {pxpipeHealth?.checks?.length > 0 && (
            <div className="flex flex-col gap-1 rounded border border-border p-3">
              <p className="mb-1 text-sm font-medium">Health check</p>
              {pxpipeHealth.checks.map((check) => (
                <div key={check.id} className="flex items-center justify-between text-xs">
                  <span className={check.ok ? "text-success" : "text-warning"}>
                    {check.ok ? "●" : "○"} {check.label}
                  </span>
                  {check.detail && (
                    <span className="max-w-[50%] truncate font-mono text-text-muted">{check.detail}</span>
                  )}
                </div>
              ))}
              {pxpipeHealth.error && (
                <p className="mt-1 text-xs text-warning">{pxpipeHealth.error}</p>
              )}
            </div>
          )}
          {!pxpipeStatus.installed ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-warning">PXPIPE is not installed.</p>
              <Button
                onClick={() => pxpipeAction("install")}
                fullWidth
                disabled={pxpipeActionLoading || pxpipeStatus.installing}
              >
                {pxpipeActionLoading || pxpipeStatus.installing ? "Installing…" : "Install"}
              </Button>
              <p className="text-xs text-text-muted">
                Installs the npm package <code className="font-mono">pxpipe-proxy</code> into
                the Orlaya data directory. May take a few minutes.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {pxpipeStatus.running ? (
                <>
                  <Button onClick={() => pxpipeAction("restart")} variant="ghost" disabled={pxpipeActionLoading}>
                    Restart
                  </Button>
                  <Button onClick={() => pxpipeAction("stop")} variant="ghost" disabled={pxpipeActionLoading}>
                    Stop
                  </Button>
                </>
              ) : (
                <Button onClick={() => pxpipeAction("start")} disabled={pxpipeActionLoading}>
                  {pxpipeActionLoading ? "Starting…" : "Start"}
                </Button>
              )}
              <Button onClick={() => pxpipeAction("install")} variant="ghost" disabled={pxpipeActionLoading}>
                Repair
              </Button>
              <a
                href="/dashboard/pxpipe#logs"
                className="col-span-2 rounded border border-border px-4 py-2 text-center text-sm hover:bg-surface-2"
              >
                Open Logs
              </a>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">Minimum prompt size (chars)</p>
            <Input
              value={String(pxpipeMinChars)}
              onChange={(e) => setPxpipeMinChars(e.target.value)}
              onBlur={handlePxpipeMinCharsBlur}
              placeholder="25000"
              className="font-mono text-sm"
            />
            <p className="text-xs text-text-muted">
              Requests smaller than this bypass PXPIPE and are sent as-is.
            </p>
          </div>
          {pxpipeActionError && (
            <p className="text-sm text-warning">{pxpipeActionError}</p>
          )}
          <div className="flex gap-2">
            <Button
              onClick={() => refreshPxpipeStatus().then(runPxpipeHealth)}
              variant="ghost"
              fullWidth
            >
              Recheck
            </Button>
            <Button onClick={() => setShowPxpipeModal(false)} fullWidth>
              Done
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={!!extrasConfirm}
        onClose={() => setExtrasConfirm(null)}
        onConfirm={() => {
          const fn = extrasConfirm?.onConfirm;
          setExtrasConfirm(null);
          fn?.();
        }}
        title={extrasConfirm?.title}
        message={extrasConfirm?.message}
        confirmText={extrasConfirm?.confirmText}
        variant={extrasConfirm?.variant}
      />
    </div>
  );
}
