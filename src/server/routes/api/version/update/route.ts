import { jsonResponse } from "@/server/response";

// The npm-based CLI updater was removed: no verified npm channel exists for
// this package, and desktop users receive updates through the shell updater.
export async function POST() {
  return jsonResponse(
    { success: false, message: "Updates are handled by the desktop shell." },
    { status: 410 },
  );
}
