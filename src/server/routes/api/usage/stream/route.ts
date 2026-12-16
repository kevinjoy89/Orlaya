import { statsEmitter, getActiveRequests } from "@/lib/usageDb";


export async function GET() {
  const encoder = new TextEncoder();
  const state = { closed: false, keepalive: null, sendRealtime: null };

  const stream = new ReadableStream({
    async start(controller) {
      // Lightweight realtime push: only active/recent requests, errorProvider and pending counts
      state.sendRealtime = async () => {
        if (state.closed) return;
        try {
          const snapshot = await getActiveRequests();
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(snapshot)}\n\n`));
        } catch {
          state.closed = true;
          statsEmitter.off("update", state.sendRealtime);
          statsEmitter.off("pending", state.sendRealtime);
          clearInterval(state.keepalive);
        }
      };

      await state.sendRealtime();

      statsEmitter.on("update", state.sendRealtime);
      statsEmitter.on("pending", state.sendRealtime);

      state.keepalive = setInterval(() => {
        if (state.closed) { clearInterval(state.keepalive); return; }
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          state.closed = true;
          clearInterval(state.keepalive);
        }
      }, 25000);
    },

    cancel() {
      state.closed = true;
      statsEmitter.off("update", state.sendRealtime);
      statsEmitter.off("pending", state.sendRealtime);
      clearInterval(state.keepalive);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
