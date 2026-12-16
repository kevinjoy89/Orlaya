import { jsonResponse } from "@/server/response";
import { testSingleConnection } from "./testUtils.js";

// POST /api/providers/[id]/test - Test connection
export async function POST(request, { params }: any) {
  try {
    const { id } = await params;
    const result = await testSingleConnection(id, request);

    if (result.error === "Connection not found") {
      return jsonResponse({ error: "Connection not found" }, { status: 404 });
    }

    return jsonResponse({
      valid: result.valid,
      error: result.error,
      refreshed: result.refreshed || false,
    });
  } catch (error) {
    console.log("Error testing connection:", error);
    return jsonResponse({ error: "Test failed" }, { status: 500 });
  }
}
