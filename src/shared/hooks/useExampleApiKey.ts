import { useCallback, useEffect, useState } from "react";
import { fetchApiKeyList, revealApiKeySecret, displayMaskedKey } from "@/shared/services/apiKeys";

/**
 * The gateway key an example card sends with its request.
 *
 * The key list carries no secret, so a card shows the masked form and fetches
 * the real one only when the user reveals it or runs the example.
 */
export function useExampleApiKey() {
  const [secret, setSecret] = useState("");
  const [masked, setMasked] = useState("");
  const [keyId, setKeyId] = useState("");

  useEffect(() => {
    let active = true;
    (async () => {
      const list = await fetchApiKeyList();
      if (!active) return;
      const first = list.find((k) => k.isActive !== false) || list[0];
      if (!first) return;
      setKeyId(first.id);
      setMasked(displayMaskedKey(first));
    })();
    return () => {
      active = false;
    };
  }, []);

  const reveal = useCallback(async () => {
    if (!keyId) return "";
    const value = await revealApiKeySecret(keyId).catch(() => "");
    if (value) setSecret(value);
    return value;
  }, [keyId]);

  const hide = useCallback(() => setSecret(""), []);

  /** The secret to send, fetched when it is not known yet. */
  const ensure = useCallback(async () => {
    if (secret) return secret;
    return reveal();
  }, [secret, reveal]);

  return {
    secret,
    masked,
    keyId,
    reveal,
    hide,
    ensure,
    /** What the card shows: the masked key, or the secret once revealed. */
    display: secret || masked,
    /** What the request preview shows. */
    preview: secret || masked || "YOUR_KEY",
  };
}
