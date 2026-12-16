import { EventEmitter } from "node:events";
import http from "node:http";
import type { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { handleExchange } from "../../src/server/http.js";

class TestServerResponse extends EventEmitter {
  statusCode = 200;
  statusMessage = "";
  headersSent = false;
  destroyed = false;
  writableFinished = false;

  setHeader() {}
  appendHeader() {}
  write() { return false; }
  end() { this.writableFinished = true; }
  destroy() { this.destroyed = true; this.emit("close"); }
}

describe("HTTP bridge socket listeners", () => {
  it("keeps socket close listeners stable across reused keep-alive requests", async () => {
    let serverSocket: Socket | undefined;
    let connectionCount = 0;
    const server = http.createServer((nodeReq, nodeRes) => {
      void handleExchange(nodeReq, nodeRes, async () => new Response("ok"), 0).catch(() => {
        nodeRes.destroy();
      });
    });
    server.on("connection", (socket) => {
      connectionCount += 1;
      serverSocket ??= socket;
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });

    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP server address");
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    try {
      let expectedCloseListenerCount: number | undefined;
      for (let index = 0; index < 50; index += 1) {
        const body = await new Promise<string>((resolve, reject) => {
          const request = http.get({ host: "127.0.0.1", port: address.port, agent }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.once("error", reject);
            response.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
          });
          request.once("error", reject);
        });

        expect(body).toBe("ok");
        expect(connectionCount).toBe(1);
        const closeListenerCount = serverSocket?.listenerCount("close");
        expect(closeListenerCount).toBeDefined();
        if (expectedCloseListenerCount === undefined) {
          expectedCloseListenerCount = closeListenerCount;
        } else {
          expect(closeListenerCount).toBe(expectedCloseListenerCount);
        }
      }
    } finally {
      agent.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("aborts dispatch when the client closes before the response starts", async () => {
    const response = new TestServerResponse();
    let resolveDispatchStarted: () => void = () => {};
    const dispatchStarted = new Promise<void>((resolve) => {
      resolveDispatchStarted = resolve;
    });
    let requestSignal: AbortSignal | undefined;

    const exchange = handleExchange(
      { headers: { host: "127.0.0.1" }, method: "GET", url: "/" },
      response as unknown as http.ServerResponse,
      async (request) => {
        requestSignal = request.signal;
        resolveDispatchStarted();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return new Response(null, { status: 204 });
      },
      0,
    );

    await dispatchStarted;
    response.emit("close");
    await exchange;

    expect(requestSignal?.aborted).toBe(true);
    expect(response.listenerCount("close")).toBe(0);
  });

  it("cancels a streamed response and removes a pending drain listener on close", async () => {
    const response = new TestServerResponse();
    let resolveDrainWaitStarted: () => void = () => {};
    const drainWaitStarted = new Promise<void>((resolve) => {
      resolveDrainWaitStarted = resolve;
    });
    let resolveBodyCancelled: () => void = () => {};
    const bodyCancelled = new Promise<void>((resolve) => {
      resolveBodyCancelled = resolve;
    });
    response.on("newListener", (eventName) => {
      if (eventName === "drain") resolveDrainWaitStarted();
    });

    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array([1]));
      },
      cancel() {
        resolveBodyCancelled();
      },
    });
    const exchange = handleExchange(
      { headers: { host: "127.0.0.1" }, method: "GET", url: "/" },
      response as unknown as http.ServerResponse,
      async () => new Response(body),
      0,
    );

    await drainWaitStarted;
    response.emit("close");
    await exchange;
    await bodyCancelled;

    expect(response.listenerCount("drain")).toBe(0);
    expect(response.listenerCount("close")).toBe(0);
  });
});
