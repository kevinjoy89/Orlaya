import { statsEmitter } from "@/lib/db/index.js";
import { jsonResponse } from "@/server/response";
import { buildQuickPanelRoutingSnapshot, parseRoutingQuery } from "@/server/quickPanel/routingSummary";

const NO_STORE = { "Cache-Control": "no-store" };
const UPDATE_EVENTS = ["update", "pending", "routing"] as const;

/**
 * GET /api/quick-panel/routing/stream
 * Opens a sanitized SSE feed: one initial snapshot, then one snapshot on each
 * usage, pending or finalized-outcome change, with a keepalive every 25s.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parsed = parseRoutingQuery(url.searchParams);
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  const encoder = new TextEncoder();
  let closed = false;
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let sending = false;
  let sendAgain = false;
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        for (const event of UPDATE_EVENTS) statsEmitter.off(event, schedulePush);
        if (keepalive !== undefined) clearInterval(keepalive);
        request.signal?.removeEventListener("abort", close);
        try {
          controller.close();
        } catch {
          // The stream may already be closed by an abort or a cancellation
        }
      };

      const push = async (): Promise<void> => {
        if (closed) return;
        if (sending) {
          sendAgain = true;
          return;
        }
        sending = true;
        try {
          const snapshot = await buildQuickPanelRoutingSnapshot({
            requestUrl: url,
            period: parsed.period,
            limit: parsed.limit,
          });
          if (closed) return;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(snapshot)}\n\n`));
        } catch {
          close();
        } finally {
          sending = false;
          if (sendAgain && !closed) {
            sendAgain = false;
            void push();
          }
        }
      };

      function schedulePush(): void {
        void push();
      }

      cleanup = close;
      for (const event of UPDATE_EVENTS) statsEmitter.on(event, schedulePush);
      keepalive = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          close();
        }
      }, 25000);
      (keepalive as any)?.unref?.();
      request.signal?.addEventListener("abort", close, { once: true });
      void push();
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-store",
      Connection: "keep-alive",
    },
  });
}
