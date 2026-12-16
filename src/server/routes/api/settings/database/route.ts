import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { exportDb, getSettings, importDb } from "@/lib/localDb";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { resetComboRotation } from "engine/services/combo.js";
import { invalidateKnownSecrets } from "@/lib/dlp/index.js";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { hasValidCliToken } from "@/dashboardGuard";
import { encryptConfig, decryptConfig } from "@/lib/db/configEncryption";

const PASSWORD_HEADER = "x-9r-password";

export async function GET(request) {
  try {
    // A CLI request is trusted only when the token itself is valid. Checking
    // that the header merely exists let any dashboard session skip the
    // password re-authentication this endpoint demands.
    const isCliRequest = await hasValidCliToken(request);
    const passphrase = request.headers.get(PASSWORD_HEADER) || "";
    if (!isCliRequest && !(await verifyDashboardPassword(passphrase, request))) {
      return jsonResponse({ error: "Invalid password" }, { status: 401 });
    }
    if (!passphrase) {
      return jsonResponse({ error: "A password is required to export the configuration" }, { status: 400 });
    }

    // The export carries every provider credential in plaintext, so the file
    // is encrypted with the dashboard password. That password has to be a real
    // one: the factory default is public knowledge, and a file "encrypted"
    // with it is readable by anyone.
    const settings = await getSettings();
    if (!settings.password && !process.env.INITIAL_PASSWORD) {
      return jsonResponse(
        { error: "Set a dashboard password before exporting the configuration" },
        { status: 400 }
      );
    }

    const payload = await exportDb();
    const envelope = await encryptConfig(payload, passphrase);
    return jsonResponse(envelope, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error exporting database:", error);
    return jsonResponse({ error: "Failed to export database" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const { password, envelope, ...rest } = body;

    let payload;
    if (envelope !== undefined && envelope !== null) {
      // Encrypted backup: the passphrase is the decryption key, and the AEAD
      // tag proves the file was not tampered with. The target machine's own
      // dashboard password is deliberately not required here (it usually
      // differs from the source machine's).
      //
      // The tag proves integrity, not origin: scrypt and AES-GCM are public
      // algorithms, so anyone can produce a valid envelope. The import is
      // therefore limited to configuration - the local credentials are never
      // taken from the file (see importDb).
      try {
        payload = await decryptConfig(envelope, password);
      } catch (error) {
        return jsonResponse(
          { error: error?.message || "Failed to decrypt configuration file" },
          { status: 400 }
        );
      }
    } else {
      // Legacy plaintext backup (pre-encryption exports): keep accepting it,
      // still behind the password re-authentication.
      const isCliRequest = await hasValidCliToken(request);
      if (!isCliRequest && !(await verifyDashboardPassword(password, request))) {
        return jsonResponse({ error: "Invalid password" }, { status: 401 });
      }
      payload = rest;
    }

    await importDb(payload);

    // An import replaces the whole configuration layer, so all three caches
    // have to be invalidated - unlike PATCH /api/settings, which invalidates
    // per field. Without the combo rotation and the known DLP secrets being
    // dropped, the imported combo models and redaction rules would only take
    // effect after a gateway restart (see ADR 0006).
    try {
      const settings = await getSettings();
      applyOutboundProxyEnv(settings);
      invalidateKnownSecrets();
      resetComboRotation();
    } catch (err) {
      console.warn("[Settings][DatabaseImport] Failed to re-apply imported settings:", err);
    }

    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error importing database:", error);
    return jsonResponse(
      { error: error?.message || "Failed to import database" },
      { status: 400 }
    );
  }
}
