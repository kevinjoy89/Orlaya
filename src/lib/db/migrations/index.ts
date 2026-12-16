// Migration registry — append new entries when schema changes.
// Each migration: { version: number, name: string, up(db): void }
// Versions MUST be unique and monotonically increasing.
import m001 from "./001-initial.js";
import m002 from "./002-local-agent-usage.js";
import m003 from "./003-dedupe-agent-usage-replays.js";
import m004 from "./004-agent-usage-content-dedupe.js";
import m005 from "./005-agent-usage-content-key-seq.js";
import m006 from "./006-remove-tunnel-tailscale-settings.js";
import m007 from "./007-noop-via-gateway-slot.js";
import m008 from "./008-ensure-via-gateway-column.js";

import m009 from "./009-remove-mitm.js";

export const MIGRATIONS = [m001, m002, m003, m004, m005, m006, m007, m008, m009].sort((a, b) => a.version - b.version);

export function latestVersion() {
  return MIGRATIONS.length ? MIGRATIONS[MIGRATIONS.length - 1].version : 0;
}
