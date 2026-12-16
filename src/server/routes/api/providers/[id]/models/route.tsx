import { jsonResponse } from "@/server/response";
import { getProviderConnectionById } from "@/models";
import { resolveModelsForConnection } from "@/server/providers/liveModels";

/**
 * GET /api/providers/[id]/models - Get models list from provider connection
 */
export async function GET(request: Request, { params }: any) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    const result = await resolveModelsForConnection(connection, request);
    return jsonResponse(result.body, { status: result.status });
  } catch (error) {
    console.log("Error fetching provider models:", error);
    return jsonResponse({ error: "Failed to fetch models" }, { status: 500 });
  }
}
