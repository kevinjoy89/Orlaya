import { jsonResponse } from "@/server/response";
import { sendToChild, findPlugin } from "@/lib/mcp/stdioSseBridge";


export async function POST(request, { params }: any) {
  const { plugin } = await params;
  if (!findPlugin(plugin)) {
    return jsonResponse({ error: `Unknown plugin: ${plugin}` }, { status: 404 });
  }
  try {
    const body = await request.json();
    sendToChild(plugin, body);
    return new Response(null, { status: 202 });
  } catch (e) {
    return jsonResponse({ error: e.message }, { status: 500 });
  }
}
