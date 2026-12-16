import { jsonResponse } from "@/server/response";
import { isNodeUrlAllowed } from "@/server/nodeUrlGuard.js";
import { fetchPublic } from "engine/utils/ssrfGuard.js";
import { FILTERS } from "./filters.js";

// The catalogue upstream is fetched synchronously inside the request; without a
// bound a slow upstream holds the connection open indefinitely.
const UPSTREAM_TIMEOUT_MS = 10000;

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url");
  const type = searchParams.get("type");

  if (!url || !type) {
    return jsonResponse({ error: "Missing url or type" }, { status: 400 });
  }

  const filter = FILTERS[type];
  if (!filter) {
    return jsonResponse({ error: "Unknown filter type" }, { status: 400 });
  }

  // url is caller-supplied and fetched server-side
  if (!await isNodeUrlAllowed(request, url)) {
    return jsonResponse({ error: "URL not allowed" }, { status: 400 });
  }

  try {
    // The caller-supplied URL is fetched server-side, so it needs the full SSRF
    // stack: the literal check above cannot see a hostname that resolves to an
    // internal address, and a bare fetch() would follow a 30x redirect to an
    // internal target without re-validating the hop.
    const res = await fetchPublic(url, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    if (!res.ok) {
      return jsonResponse({ data: [] });
    }
    const json = await res.json();
    const raw = json.data ?? json.models ?? json;
    // Object-shaped catalogs (minimax-code's {providers:[…]}) ride in as a
    // single-element array so every filter keeps an array input contract.
    const data = filter(Array.isArray(raw) ? raw : typeof raw === "object" && raw !== null ? [raw] : []);
    return jsonResponse({ data });
  } catch (err) {
    // A blocked target is a client error, not an upstream failure.
    if (err instanceof Error && err.message.startsWith("Blocked URL")) {
      return jsonResponse({ error: "URL not allowed" }, { status: 400 });
    }
    return jsonResponse({ data: [] });
  }
}
