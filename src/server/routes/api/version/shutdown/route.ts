import { jsonResponse } from "@/server/response";
import { killAppProcesses } from "@/lib/appUpdater";

// Shutdown app to release file locks for manual update
export async function POST() {
  try {
    await killAppProcesses();
  } catch { /* best effort */ }

  const response = jsonResponse({ success: true, message: "Shutting down for manual update..." });

  setTimeout(() => process.exit(0), 500);

  return response;
}
