import { useEffect, useState } from "react";
import { translate } from "@/i18n/runtime";

/**
 * Copy the selected provider key without holding the secret in React state
 * @param props Connection identity and public display mask
 * @returns The per-connection copy control
 */
export default function CopyProviderKey({ id, mask }: { id: string; mask: string }) {
  const [status, setStatus] = useState<"idle" | "pending" | "copied" | "failed">("idle");

  useEffect(() => {
    if (status === "pending" || status === "idle") return;
    const timer = setTimeout(() => setStatus("idle"), 2500);
    return () => clearTimeout(timer);
  }, [status]);

  /**
   * Fetch only after a user gesture
   * @returns The exact upstream key
   * @throws When the connection has no readable key
   */
  async function readKey(): Promise<string> {
    const response = await fetch(`/api/providers/${encodeURIComponent(id)}/copy-key`, {
      method: "POST", cache: "no-store",
    });
    if (!response.ok) throw new Error("Key unavailable");
    const { apiKey } = await response.json();
    if (typeof apiKey !== "string" || !apiKey.trim() || apiKey === mask) throw new Error("Key unavailable");
    return apiKey;
  }

  /** Write the requested key before acknowledging the copy */
  async function copy() {
    setStatus("pending");
    try {
      const clipboard = navigator.clipboard;
      if (typeof ClipboardItem !== "undefined" && typeof clipboard.write === "function") {
        // WebKit requires write() within the click gesture even when fetching the text asynchronously
        const text = readKey().then(key => new Blob([key], { type: "text/plain" }));
        // The clipboard can reject before consuming the deferred blob
        void text.catch(() => {});
        await clipboard.write([new ClipboardItem({ "text/plain": text })]);
      } else {
        await clipboard.writeText(await readKey());
      }
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <button type="button" className={`pa-tag-sm hover:underline ${status === "failed" ? "pa-tag-rose" : "pa-tag-blue"}`} onClick={copy} disabled={status === "pending"}>
      <span className="font-mono">{mask}</span>
      <span aria-live="polite">{translate(status === "copied" ? "Copied!" : status === "failed" ? "Copy failed" : "Copy")}</span>
    </button>
  );
}
