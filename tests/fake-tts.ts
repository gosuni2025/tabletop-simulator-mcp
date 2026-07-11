import { createConnection, createServer, type AddressInfo, type Server } from "node:net";

import type { OutboundMessage } from "../src/tts/protocol.js";

const LOOPBACK = "127.0.0.1";

interface RequestWaiter {
  reject: (error: Error) => void;
  resolve: (request: OutboundMessage) => void;
  timer: NodeJS.Timeout;
}

export class FakeTtsServer {
  readonly #server: Server;
  readonly #requests: OutboundMessage[] = [];
  readonly #waiters: RequestWaiter[] = [];
  #callbackPort: number | undefined;

  private constructor(server: Server) {
    this.#server = server;
  }

  public static async start(): Promise<FakeTtsServer> {
    let instance: FakeTtsServer | undefined;
    const server = createServer((socket) => {
      let body = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        body += chunk;
      });
      socket.on("end", () => {
        const parsed = JSON.parse(body) as OutboundMessage;
        if (instance) {
          instance.#pushRequest(parsed);
        }
      });
    });
    instance = new FakeTtsServer(server);

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, LOOPBACK, () => resolve());
    });
    return instance;
  }

  public get commandPort(): number {
    const address = this.#server.address() as AddressInfo;
    return address.port;
  }

  public set callbackPort(value: number) {
    this.#callbackPort = value;
  }

  public async nextRequest(timeoutMs = 1_000): Promise<OutboundMessage> {
    const queued = this.#requests.shift();
    if (queued) {
      return queued;
    }

    return new Promise<OutboundMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.#waiters.findIndex((waiter) => waiter.timer === timer);
        if (index >= 0) {
          this.#waiters.splice(index, 1);
        }
        reject(new Error("Timed out waiting for a fake TTS request."));
      }, timeoutMs);
      this.#waiters.push({ reject, resolve, timer });
    });
  }

  public async respond(message: unknown, chunkSizes: number[] = []): Promise<void> {
    await this.respondRaw(JSON.stringify(message), chunkSizes);
  }

  public async respondRaw(payload: string, chunkSizes: number[] = []): Promise<void> {
    const callbackPort = this.#callbackPort;
    if (callbackPort === undefined) {
      throw new Error("Set callbackPort before responding.");
    }

    const bytes = Buffer.from(payload, "utf8");
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: LOOPBACK, port: callbackPort });
      socket.once("error", reject);
      socket.once("connect", async () => {
        try {
          let offset = 0;
          for (const size of chunkSizes) {
            const chunk = bytes.subarray(offset, offset + size);
            offset += size;
            if (chunk.length > 0) {
              socket.write(chunk);
              await new Promise((chunkResolve) => setTimeout(chunkResolve, 1));
            }
          }
          socket.end(bytes.subarray(offset), () => resolve());
        } catch (error) {
          socket.destroy();
          reject(error);
        }
      });
    });
  }

  public async respondToExecute(
    request: OutboundMessage,
    value: unknown,
    options: { chunkSizes?: number[]; ok?: boolean; error?: string } = {},
  ): Promise<void> {
    if (request.messageID !== 3) {
      throw new Error("Expected an Execute Lua request.");
    }
    const requestId = extractRequestId(request.script);
    const ok = options.ok ?? true;
    const envelope = {
      error: ok ? undefined : (options.error ?? "fake Lua error"),
      has_value: value !== undefined,
      ok,
      protocol: "tabletop-simulator-mcp",
      request_id: requestId,
      value,
      version: 1,
    };

    await this.respond({ messageID: 5, returnValue: JSON.stringify(envelope) }, options.chunkSizes);
  }

  public async close(): Promise<void> {
    const error = new Error("Fake TTS server closed.");
    for (const waiter of this.#waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #pushRequest(request: OutboundMessage): void {
    const waiter = this.#waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(request);
    } else {
      this.#requests.push(request);
    }
  }
}

function extractRequestId(script: string): string {
  const match = script.match(/local __tts_mcp_request_id = "([0-9a-f-]+)"/i);
  if (!match?.[1]) {
    throw new Error("Could not find request ID in generated Lua.");
  }
  return match[1];
}
