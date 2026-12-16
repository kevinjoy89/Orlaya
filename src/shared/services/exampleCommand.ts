// Copying the example command out of a provider card.
//
// The command preview shows the masked key until the secret is fetched. The
// clipboard is a hand-off to the shell, so the copied command has to carry a
// real key: the secret is fetched before the command is built. Copying the
// preview as-is would hand out a command with `sk_abc****wxyz` in it, which
// every upstream answers with 401.

export interface CopyExampleCommandOptions {
  /** Builds the command for a key value. */
  build: (key: string) => string;
  /** Fetches the secret of the key to use. */
  ensure: () => Promise<string>;
  /** Puts the command on the clipboard. */
  copy: (text: string) => void;
  /** The key to fall back to when no secret could be fetched. */
  fallback?: string;
}

/**
 * Fetch the key secret and copy the command that uses it.
 *
 * @param options The builders and the clipboard writer
 */
export async function copyExampleCommand({
  build,
  ensure,
  copy,
  fallback = "",
}: CopyExampleCommandOptions): Promise<void> {
  const secret = await ensure();
  copy(build(secret || fallback));
}
