import { jsonResponse } from "@/server/response";
import { requestHeaders } from "@/server/context";

export async function POST() {
  if (process.env.NODE_ENV === "production") {
    return jsonResponse({ success: false, message: "Not allowed in production" }, { status: 403 });
  }

  const secret = process.env.SHUTDOWN_SECRET;
  const authorization = requestHeaders().get("authorization");

  if (!secret || authorization !== `Bearer ${secret}`) {
    return jsonResponse({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  const response = jsonResponse({ success: true, message: "Shutting down..." });

  setTimeout(() => {
    process.exit(0);
  }, 500);

  return response;
}

