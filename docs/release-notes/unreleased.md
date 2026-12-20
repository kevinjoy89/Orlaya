# Orlaya — Unreleased changes

> **Check both rules before publishing**
> 1. **Use only final, verified information.** Leave out placeholders and estimates. File sizes and checksums belong in the attached `checksums.txt` file.
> 2. **Describe changes users can see.** Omit internal project names, development phases, task numbers, and promotional claims.
>
> Keep this file in sync with the [Simplified Chinese notes](unreleased.zh-CN.md). Once the Chinese text is final, translate it into `vX.Y.Z.en.md` by hand. Update the translation whenever the Chinese text changes. Each version must stand on its own.

---

## Unreleased

- Orlaya now ships its own Node.js runtime (`orlaya-node`) for the gateway. No system installation of Node.js is required. The installer drops Bun and the previous dashboard framework. The dashboard now uses static pages built with Vite and still shares a local port with the API. API addresses, authentication, and data files stay the same. You can keep your existing data directory. Orlaya migrates the database automatically when needed.
- Xingchi API (`xingchiapi.com`), a community service built on sub2api, now supports OpenAI Chat Completions, Anthropic Messages, and the Responses API in Orlaya. Orlaya fetches the live model list from the site, so new models become available without an app update.
- You can now check weekly quotas and collect daily credits automatically on Xingchi API. Sign in to the site in your browser, then select **Authorize** on the quota card. Orlaya reads the sign-in token directly from the browser without launching another program. The card shows used and remaining quota for each group. You can also check in manually from the card. Orlaya checks in automatically once a day and skips the check-in if you have already collected your credits. If the token expires, Orlaya prompts you once to renew it.
- u1s1 now has separate entries for its international site (`u1s1.dev`) and its China site (`u1s1app.com`). Each has its own accounts, balances, and keys. Both support OpenAI Chat Completions and Anthropic Messages. After you enter a key, Orlaya retrieves the current model list and also accepts unlisted model IDs. On the quota page, you can import multiple signed-in browser accounts as separate cards or paste a session manually. Each card shows the USD balance, daily free quota, remaining tokens in each pack, and check-in status.
- The new **Local Agent** quota source reads usage limits from agents signed in on your computer. Manual check-in is available for Trae CN, both editions of Qoder, MiniMax Code, WorkBuddy China, FunIDE, and ZCode. Refreshing a quota does not trigger a check-in.
- When your FunIDE session expires, quota checks and manual check-ins can renew it without opening FunIDE. Orlaya uses the saved refresh token and writes the renewed credentials back to FunIDE so you stay signed in. Each renewal starts a new 180-day validity period for the refresh token. When FunIDE is running, it handles renewal itself to avoid interrupting your session.
- Click the tray or menu bar icon to open the Quick Panel with a usage overview. The panel opens on the same display as the icon, stays within the screen edges, and adjusts its height to fit the content. Press Esc or click away to close it.
- The Quick Panel has four tabs. **Overview** summarizes tokens, requests, failures, and cache hit rate for gateway traffic or local sessions. **Quota** lists remaining allowances and reset times by provider and local tool. **Usage** shows trends and rankings by model, provider, or tool. **Routing** lets you expand a request to see the model, provider, masked account, outcome, and duration of each fallback attempt.
- You can temporarily change the data source and time period at the top of the Quick Panel. The menu bar keeps its own filters and refresh schedule.
- **Menu Bar and Tray** settings now group the tray click action, tray usage display, default Quick Panel tab, refresh interval, global shortcut, and alert notifications. The menu bar can show just the icon, total tokens, estimated cost, request count, or lowest remaining quota. Opening settings from the panel brings the main window back into view at this section.
- Overview now shows the model count and ranks all models by token usage. Refresh failures still appear in the footer and on the affected page, without a duplicate banner at the top.
- Star projects on the Quota tab to choose which projects count toward the lowest remaining quota. System notifications are off by default. Once enabled, they alert you when a condition worsens and wait for recovery before repeating the same alert.

### Security and stability fixes

- When a local session expires in either edition of Trae, the quota card prompts you to sign in again. Returning to the quota page after signing in refreshes your quota and, for Trae CN, your check-in status. You still claim credits manually.
- Usage costs now group model aliases consistently, carry prices across date boundaries, and use consistent snapshots for local reconciliation. Historical amounts and cost breakdowns by account, API key, and endpoint are available again. Discount calculations include only requests with complete pricing.
- Local Antigravity quota names now support Simplified and Traditional Chinese. Confirmed local agent check-ins survive refreshes and remain available offline until the next day.
- Orlaya can read credentials from the local discovery file used by newer Antigravity clients. This fixes the “No quota data available” message for signed-in users.
- Forged CLI tokens can no longer bypass password confirmation for database imports and exports. Only local CLI credentials allow a full database export without a password.
- Access to the data directory and database is restricted to their owner. Permissions are now `0700` for the directory and `0600` for the database, protecting stored credentials from other accounts on the same computer.
- Provider connection details no longer expose nested credentials such as OAuth access tokens, client secrets, and session tokens. Browsers cannot cache responses containing keys.
- OIDC and SAML callback URLs no longer rely on client-supplied forwarding headers that could redirect sign-in to an external site. Cross-site forms can no longer force a sign-out.
- Orlaya rejects SAML assertions that lack the state recorded at the start of sign-in, preventing assertion replay and login CSRF.
- The gateway checks resolved addresses before fetching external URLs and repeats the check after each redirect. It blocks private network destinations for provider nodes, model catalogs, OIDC discovery documents, JWKS, speed tests, and MCP probes.
- Failed sign-in attempts now share one limit across all source addresses. Switching addresses no longer bypasses a lockout.
- Only local clients can call endpoints that read local credentials or start subprocesses, including Xiaomi account import and pxpipe installation.
- Models deleted from the dashboard no longer respond to requests.
- Requests now honor the context length and maximum output settings you configure for each model in the dashboard. Orlaya caps output at the configured limit.
- Desktop windows can no longer navigate outside the dashboard address, protecting the dashboard access token from external sites. Release builds also ignore the development environment variable for the dashboard address.
- The dashboard can change only explicitly allowed app settings. Pages can no longer overwrite cached software update data.
- Orlaya checks the URL scheme of provider image links and update release links. Browsers no longer execute links with schemes such as `javascript:`.
- Provider keys saved in CLI tool cards last only for the browser session and disappear when you close the window. Drop-down lists no longer display full keys.
- Configuration exports require a dashboard password. Orlaya derives a key with scrypt and encrypts the file with AES-256-GCM. Use the same password to import it. The encrypted file preserves the full credentials.
- Gateway key lists return only masked values and fingerprints. The dashboard retrieves a full key only when you reveal or copy it, configure an external CLI, or run an example. Browsers cannot cache these responses.
- Only the desktop app can sign in with the default password. It identifies itself with a random panel guard token generated at launch. Other clients require a custom dashboard password. When publishing through a reverse proxy, enable the reverse proxy setting or set `ORLAYA_TRUSTED_PROXY=1` to treat every request outside the desktop app as remote and keep local-only endpoints private.
- Configuration decryption now derives keys asynchronously, keeping the gateway responsive to other requests when it encounters a damaged or forged file.
- Configuration exports exclude the dashboard and MITM administrator passwords. Imports leave both passwords unchanged, so someone with a dashboard session cannot replace the password through an import and then export all provider credentials.
- Browsers no longer cache dashboard API responses, keeping credentials out of local cache files.
- **Copy** on a provider example card now retrieves the full key before assembling the command. You can run the copied command without getting a 401 error from a masked key.
- The MITM card displays only a masked key. Selecting a key no longer leaves its full value on the page. Orlaya includes the full key only in outgoing requests.
- Desktop OIDC and SAML sign-in now opens in a separate window. The identity provider never receives the dashboard access token, and the main window takes over the session after sign-in. This also fixes sign-in buttons that previously appeared unresponsive because of navigation restrictions.
- If a provider stops responding during token renewal, Orlaya times out and retries. You no longer need to restart the gateway to unblock that provider.
- The gateway limits memory use for compressed upstream frames and individual lines. A malformed frame or an unterminated line now fails only the affected request.
- OIDC sign-in checks that the ID token’s nonce matches the current sign-in attempt and rejects unrelated tokens.
- Orlaya regenerates the dashboard session signing key if its file is empty or too short. Existing sessions expire, so you will need to sign in again.
- Each sign-in attempt reserves a slot in the failed-attempt limit before password verification. Simultaneous incorrect guesses can no longer exceed the lockout limit.
- **Test OIDC configuration** sends the saved client secret only when the issuer URL matches the saved issuer. Changing the URL no longer sends the secret to another destination.
- New gateway keys use a cryptographically secure random generator with 128 bits of randomness, up from about 31 bits. Existing keys still work. We recommend generating replacements and switching to them.
- Requests forwarded by a local reverse proxy can no longer use the default password, even when the reverse proxy setting is off. Set a dashboard password before accessing Orlaya through a proxy.
- The SAML callback now matches the assertion to the current sign-in using the parsed response after signature verification. A comment prepended to the response can no longer supply a false request ID.
- When you register a custom site URL for the OAuth authorization code loopback flow, Orlaya checks for private network addresses just as it does during manual code exchange.
- Only the dashboard’s own origin can make changes using a signed-in session. Pages on other local ports or sibling subdomains can no longer use that session to change settings.

<!-- Add user-visible changes here and use them to prepare the English release notes -->
