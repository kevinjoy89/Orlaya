import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import {
  pollWorkBuddyOAuth,
  startWorkBuddyOAuth,
  type WorkBuddyOAuthPollResult,
} from "@/shared/services/localAgentQuota";

type WorkBuddyAuthModalProps = {
  isOpen: boolean;
  tool: string | null;
  toolLabel?: string;
  onSuccess: (result: WorkBuddyOAuthPollResult) => void;
  onClose: () => void;
};

/**
 * Browser OAuth modal for WorkBuddy browser authorization mode
 *
 * @param {WorkBuddyAuthModalProps} props Modal props
 * @return {JSX.Element | null} Rendered modal
 */
export default function WorkBuddyAuthModal({
  isOpen,
  tool,
  toolLabel,
  onSuccess,
  onClose,
}: WorkBuddyAuthModalProps) {
  const { copied, copy } = useCopyToClipboard();
  const [step, setStep] = useState<"starting" | "waiting" | "success" | "error">("starting");
  const [authUrl, setAuthUrl] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const onSuccessRef = useRef(onSuccess);

  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  const openAuthUrl = useCallback((url: string) => {
    if (!url || typeof window === "undefined") return;
    window.open(url, "_blank", "noopener,noreferrer");
  }, []);

  const beginFlow = useCallback(async () => {
    if (!tool) return;
    cancelledRef.current = false;
    setStep("starting");
    setAuthUrl("");
    setError(null);

    try {
      const started = await startWorkBuddyOAuth(tool);
      if (cancelledRef.current) return;
      setAuthUrl(started.authUrl);
      setStep("waiting");
      openAuthUrl(started.authUrl);

      const intervalMs = Math.max(1000, Number(started.pollIntervalMs) || 1500);
      const deadline = Date.now() + Math.max(30_000, Number(started.timeoutMs) || 300_000);

      while (!cancelledRef.current && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
        if (cancelledRef.current) return;

        const polled = await pollWorkBuddyOAuth(tool, started.state);
        if (cancelledRef.current) return;

        if (polled.status === "authorized") {
          setStep("success");
          onSuccessRef.current(polled);
          return;
        }
        if (polled.status === "error") {
          throw new Error(polled.message || "WorkBuddy browser authorization failed");
        }
      }

      if (!cancelledRef.current) {
        throw new Error("WorkBuddy browser authorization timed out");
      }
    } catch (err: any) {
      if (cancelledRef.current) return;
      const message = (typeof err === "string" ? err : err?.message) || "WorkBuddy browser authorization failed";
      setError(message);
      setStep("error");
    }
  }, [openAuthUrl, tool]);

  useEffect(() => {
    if (!isOpen || !tool) {
      cancelledRef.current = true;
      return;
    }
    void beginFlow();
    return () => {
      cancelledRef.current = true;
    };
  }, [beginFlow, isOpen, tool]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        cancelledRef.current = true;
        onClose();
      }}
      title={toolLabel ? `${translate("Browser authorization")} · ${toolLabel}` : translate("WorkBuddy browser authorization")}
      size="md"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          {step === "error" && (
            <Button variant="primary" size="sm" onClick={() => void beginFlow()}>
              {translate("Retry")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              cancelledRef.current = true;
              onClose();
            }}
          >
            {translate("Cancel")}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-xs leading-relaxed text-text-muted">
        <p>
          {translate(
            "Sign in to WorkBuddy in your browser once. Orlaya will save an independent credential for Browser auth mode to query quotas and check in without opening the WorkBuddy app.",
          )}
        </p>

        {step === "starting" && (
          <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface-2 px-3 py-3 text-text-main">
            <span className="material-symbols-outlined animate-spin text-[18px] text-primary">
              progress_activity
            </span>
            <span>{translate("Preparing WorkBuddy sign-in page...")}</span>
          </div>
        )}

        {step === "waiting" && (
          <div className="space-y-2.5 rounded-xl border border-border-subtle bg-surface-2 px-3 py-3">
            <div className="flex items-center gap-2 font-medium text-text-main">
              <span className="material-symbols-outlined animate-spin text-[18px] text-primary">
                progress_activity
              </span>
              <span>{translate("Waiting for sign-in confirmation in browser...")}</span>
            </div>
            {authUrl && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button variant="secondary" size="xs" onClick={() => openAuthUrl(authUrl)}>
                  {translate("Open sign-in page")}
                </Button>
                <Button variant="ghost" size="xs" onClick={() => copy(authUrl)}>
                  {copied ? translate("Copied!") : translate("Copy sign-in link")}
                </Button>
              </div>
            )}
          </div>
        )}

        {step === "success" && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-3 font-medium text-emerald-700 dark:text-emerald-400">
            <span className="material-symbols-outlined text-[18px]">check_circle</span>
            <span>{translate("WorkBuddy browser authorization completed")}</span>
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
