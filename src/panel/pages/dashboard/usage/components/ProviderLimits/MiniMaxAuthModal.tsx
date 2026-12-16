import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import {
  pollMiniMaxOAuth,
  startMiniMaxOAuth,
  type MiniMaxOAuthPollResult,
} from "@/shared/services/localAgentQuota";
import type { MiniMaxSiteRegion } from "./types";

type MiniMaxAuthModalProps = {
  isOpen: boolean;
  toolLabel?: string;
  initialSite?: MiniMaxSiteRegion | null;
  onSuccess: (result: MiniMaxOAuthPollResult) => void;
  onClose: () => void;
};

/**
 * Browser device-flow OAuth modal for MiniMax Code independent authorization
 *
 * @param {MiniMaxAuthModalProps} props Modal props
 * @return {JSX.Element | null} Rendered modal
 */
export default function MiniMaxAuthModal({
  isOpen,
  toolLabel,
  initialSite,
  onSuccess,
  onClose,
}: MiniMaxAuthModalProps) {
  const { copied: copiedUrl, copy: copyUrl } = useCopyToClipboard();
  const { copied: copiedCode, copy: copyCode } = useCopyToClipboard();
  const [site, setSite] = useState<MiniMaxSiteRegion>(initialSite || "cn");
  const [step, setStep] = useState<"starting" | "waiting" | "success" | "error">("starting");
  const [authUrl, setAuthUrl] = useState<string>("");
  const [userCode, setUserCode] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const flowIdRef = useRef(0);
  const onSuccessRef = useRef(onSuccess);

  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  useEffect(() => {
    if (isOpen && initialSite) {
      setSite(initialSite);
    }
  }, [initialSite, isOpen]);

  const openAuthUrl = useCallback((url: string) => {
    if (!url || typeof window === "undefined") return;
    window.open(url, "_blank", "noopener,noreferrer");
  }, []);

  const beginFlow = useCallback(
    async (targetSite: MiniMaxSiteRegion) => {
      const flowId = ++flowIdRef.current;
      setStep("starting");
      setAuthUrl("");
      setUserCode("");
      setError(null);

      try {
        const started = await startMiniMaxOAuth(targetSite);
        if (flowIdRef.current !== flowId) return;
        setAuthUrl(started.authUrl);
        setUserCode(started.userCode);
        setStep("waiting");
        openAuthUrl(started.authUrl);

        let intervalMs = Math.max(1500, Number(started.pollIntervalMs) || 5000);
        const deadline = Date.now() + Math.max(30_000, Number(started.timeoutMs) || 600_000);

        while (flowIdRef.current === flowId && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, intervalMs));
          if (flowIdRef.current !== flowId) return;

          const polled = await pollMiniMaxOAuth(started.state);
          if (flowIdRef.current !== flowId) return;

          if (polled.status === "authorized") {
            setStep("success");
            onSuccessRef.current(polled);
            return;
          }
          if (polled.status === "error") {
            throw new Error(polled.message || "MiniMax Code browser authorization failed");
          }
          if (typeof polled.slowDownMs === "number" && polled.slowDownMs > 0) {
            intervalMs = Math.min(30_000, intervalMs + polled.slowDownMs);
          }
        }

        if (flowIdRef.current === flowId) {
          throw new Error("MiniMax Code browser authorization timed out");
        }
      } catch (err: any) {
        if (flowIdRef.current !== flowId) return;
        const message =
          (typeof err === "string" ? err : err?.message) || "MiniMax Code browser authorization failed";
        setError(message);
        setStep("error");
      }
    },
    [openAuthUrl],
  );

  useEffect(() => {
    if (!isOpen) {
      flowIdRef.current += 1;
      return;
    }
    void beginFlow(site);
    return () => {
      flowIdRef.current += 1;
    };
  }, [beginFlow, isOpen, site]);

  const handleClose = () => {
    flowIdRef.current += 1;
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={
        toolLabel
          ? `${translate("Browser authorization")} · ${toolLabel}`
          : translate("MiniMax Code browser authorization")
      }
      size="md"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          {step === "error" && (
            <Button variant="primary" size="sm" onClick={() => void beginFlow(site)}>
              {translate("Retry")}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={handleClose}>
            {translate("Cancel")}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-xs leading-relaxed text-text-muted">
        <p>
          {translate(
            "Sign in to MiniMax Code in your browser using device verification. Orlaya will save an independent credential and renew it automatically without touching local MiniMax files.",
          )}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-text-muted">{translate("Region:")}</span>
          <div
            role="radiogroup"
            aria-label={translate("MiniMax site region")}
            className="inline-flex h-7 items-center rounded-lg border border-border-subtle bg-surface-2 p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="radio"
              aria-checked={site === "cn"}
              onClick={() => setSite("cn")}
              className={`h-full rounded-md px-2.5 font-medium transition-colors ${
                site === "cn"
                  ? "bg-surface text-text-main shadow-xs"
                  : "text-text-muted hover:text-text-main"
              }`}
            >
              {translate("China (minimaxi.com)")}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={site === "en"}
              onClick={() => setSite("en")}
              className={`h-full rounded-md px-2.5 font-medium transition-colors ${
                site === "en"
                  ? "bg-surface text-text-main shadow-xs"
                  : "text-text-muted hover:text-text-main"
              }`}
            >
              {translate("Global (minimax.io)")}
            </button>
          </div>
        </div>

        {step === "starting" && (
          <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface-2 px-3 py-3 text-text-main">
            <span className="material-symbols-outlined animate-spin text-[18px] text-primary">
              progress_activity
            </span>
            <span>{translate("Preparing MiniMax sign-in device code...")}</span>
          </div>
        )}

        {step === "waiting" && (
          <div className="space-y-2.5 rounded-xl border border-border-subtle bg-surface-2 px-3 py-3">
            <div className="flex items-center gap-2 font-medium text-text-main">
              <span className="material-symbols-outlined animate-spin text-[18px] text-primary">
                progress_activity
              </span>
              <span>{translate("Confirm authorization in browser")}</span>
            </div>
            {userCode && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface px-2.5 py-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-text-muted">{translate("Verification code:")}</span>
                  <code className="rounded bg-surface-2 px-2 py-0.5 font-mono text-sm font-semibold tracking-wider text-text-main">
                    {userCode}
                  </code>
                </div>
                <Button variant="ghost" size="xs" onClick={() => copyCode(userCode)}>
                  {copiedCode ? translate("Copied!") : translate("Copy code")}
                </Button>
              </div>
            )}
            {authUrl && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button variant="secondary" size="xs" onClick={() => openAuthUrl(authUrl)}>
                  {translate("Open sign-in page")}
                </Button>
                <Button variant="ghost" size="xs" onClick={() => copyUrl(authUrl)}>
                  {copiedUrl ? translate("Copied!") : translate("Copy sign-in link")}
                </Button>
              </div>
            )}
          </div>
        )}

        {step === "success" && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-3 font-medium text-emerald-700 dark:text-emerald-400">
            <span className="material-symbols-outlined text-[18px]">check_circle</span>
            <span>{translate("MiniMax Code browser authorization completed")}</span>
          </div>
        )}

        {step === "error" && error && (
          <div className="rounded-xl border border-danger-border bg-danger-soft px-3 py-2.5 text-danger">
            {translate(error)}
          </div>
        )}
      </div>
    </Modal>
  );
}
