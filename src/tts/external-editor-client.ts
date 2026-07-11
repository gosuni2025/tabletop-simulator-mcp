import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import {
  createConnection,
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net";
import * as z from "zod/v4";

import {
  TtsConnectionError,
  TtsLuaError,
  TtsProtocolError,
  TtsRequestAbortedError,
  TtsRequestTimeoutError,
} from "./errors.js";
import { JsonValueStreamDecoder } from "./json-stream.js";
import { wrapLuaRequest } from "./lua.js";
import {
  isInboundMessage,
  type ExecuteLuaMessage,
  type InboundMessage,
  type OutboundMessage,
} from "./protocol.js";

const LOOPBACK = "127.0.0.1";
const MAX_INBOUND_BUFFER_BYTES = 64 * 1024 * 1024;
const TTS_MCP_ENVELOPE_SCHEMA = z
  .object({
    error: z.string().optional(),
    has_value: z.boolean(),
    ok: z.boolean(),
    protocol: z.literal("tabletop-simulator-mcp"),
    request_id: z.string(),
    value: z.unknown().optional(),
    version: z.literal(1),
  })
  .strict();

export interface ExternalEditorClientOptions {
  commandPort: number;
  eventPort: number;
  requestTimeoutMs: number;
}

export interface ExecuteLuaOptions<T> {
  mayMutate?: boolean;
  schema?: z.ZodType<T>;
  signal?: AbortSignal;
  targetGuid?: string;
}

interface PendingRequest {
  dispatched: boolean;
  mayMutate: boolean;
  parseValue?: (value: unknown) => unknown;
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
  targetGuid: string;
  timer?: NodeJS.Timeout;
}

export interface BridgeDiagnostic {
  error?: Error;
  kind: "lua-error" | "protocol-error" | "unmatched-message";
  message?: InboundMessage;
}

export class ExternalEditorClient extends EventEmitter {
  readonly #options: ExternalEditorClientOptions;
  readonly #pending = new Map<string, PendingRequest>();
  readonly #inboundSockets = new Set<Socket>();
  #server: Server | undefined;
  #queueTail: Promise<void> = Promise.resolve();
  #activeRequestId: string | undefined;
  #nextReturnId = 1;
  #closed = false;

  public constructor(options: ExternalEditorClientOptions) {
    super();
    this.#options = options;
  }

  public get listening(): boolean {
    return this.#server?.listening ?? false;
  }

  public get pendingRequestCount(): number {
    return this.#pending.size;
  }

  public get callbackPort(): number | undefined {
    const address = this.#server?.address();
    return address && typeof address !== "string" ? (address as AddressInfo).port : undefined;
  }

  public async start(): Promise<void> {
    if (this.#closed) {
      throw new TtsConnectionError("The TTS bridge has already been closed.");
    }

    if (this.#server?.listening) {
      return;
    }

    const server = createServer((socket) => this.#acceptInboundSocket(socket));
    this.#server = server;

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(
          new TtsConnectionError(
            error.message.includes("EADDRINUSE")
              ? `Could not listen on ${LOOPBACK}:${this.#options.eventPort}. Close any TTS Atom/VS Code editor using port ${this.#options.eventPort}.`
              : `Could not listen for TTS callbacks on ${LOOPBACK}:${this.#options.eventPort}: ${error.message}`,
            { cause: error },
          ),
        );
      };
      const onListening = (): void => {
        server.off("error", onError);
        server.on("error", (error) => this.#emitProtocolError(error));
        resolve();
      };

      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.#options.eventPort, LOOPBACK);
    });
  }

  /**
   * Execute a fixed Lua template in Global scope and decode its self-identifying
   * return envelope. Calls are serialized because the official protocol does
   * not correlate compile-error messages.
   */
  public execute<T>(body: string, options: ExecuteLuaOptions<T> = {}): Promise<T> {
    const task = this.#queueTail.then(() => {
      throwIfAborted(options.signal);
      return this.#executeNow<T>(body, options);
    });
    this.#queueTail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  public async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;

    const error = new TtsConnectionError("The TTS bridge was closed.");
    for (const [requestId, pending] of this.#pending) {
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.reject(error);
      this.#pending.delete(requestId);
    }
    this.#activeRequestId = undefined;

    for (const socket of this.#inboundSockets) {
      socket.destroy();
    }

    const server = this.#server;
    this.#server = undefined;
    if (server?.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async #executeNow<T>(body: string, options: ExecuteLuaOptions<T>): Promise<T> {
    throwIfAborted(options.signal);
    if (this.#closed) {
      throw new TtsConnectionError("The TTS bridge is closed.");
    }
    if (!this.listening) {
      throw new TtsConnectionError("The TTS callback listener is not running.");
    }

    const requestId = randomUUID();
    const script = wrapLuaRequest(body, requestId);
    const returnID = this.#nextReturnId;
    this.#nextReturnId = returnID >= 2_147_483_647 ? 1 : returnID + 1;
    const message: ExecuteLuaMessage = {
      guid: options.targetGuid ?? "-1",
      messageID: 3,
      returnID,
      script,
    };

    const schema = options.schema;
    const response = new Promise<T>((resolve, reject) => {
      this.#pending.set(requestId, {
        dispatched: false,
        mayMutate: options.mayMutate ?? false,
        ...(schema ? { parseValue: (value: unknown): T => schema.parse(value) } : {}),
        reject,
        resolve: resolve as (value: unknown) => void,
        targetGuid: options.targetGuid ?? "-1",
      });
    });
    // A callback can reject this promise while the command socket is still
    // flushing. Mark it handled now; the original promise is still returned.
    void response.catch(() => undefined);

    try {
      await this.#send(message, options.signal, () => {
        const pending = this.#pending.get(requestId);
        if (!pending) {
          return;
        }

        pending.dispatched = true;
        this.#activeRequestId = requestId;
        pending.timer = setTimeout(() => {
          const timedOut = this.#takePending(requestId);
          if (!timedOut) {
            return;
          }

          const mayHaveExecuted = timedOut.mayMutate && timedOut.dispatched;
          timedOut.reject(
            new TtsRequestTimeoutError(
              `TTS did not return request ${requestId} within ${this.#options.requestTimeoutMs}ms. The game may be paused, loading, or not running.`,
              {
                mayHaveExecuted,
                retryable: !mayHaveExecuted,
              },
            ),
          );
        }, this.#options.requestTimeoutMs);
      });
    } catch (error) {
      const pending = this.#takePending(requestId);
      if (pending) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }

    return response;
  }

  async #send(
    message: OutboundMessage,
    signal: AbortSignal | undefined,
    onDispatch: () => void,
  ): Promise<void> {
    throwIfAborted(signal);
    const payload = JSON.stringify(message);

    await new Promise<void>((resolve, reject) => {
      let dispatched = false;
      let settled = false;
      const socket = createConnection({ host: LOOPBACK, port: this.#options.commandPort });

      const settle = (error?: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        socket.removeAllListeners();
        if (error) {
          socket.destroy();
          reject(error);
        } else {
          resolve();
        }
      };

      const onAbort = (): void => {
        if (!dispatched) {
          settle(abortedError(signal));
        }
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      socket.setNoDelay(true);
      socket.setTimeout(this.#options.requestTimeoutMs, () => {
        settle(
          new TtsConnectionError(
            `Timed out connecting or writing to TTS on ${LOOPBACK}:${this.#options.commandPort}.`,
          ),
        );
      });
      socket.once("error", (error) => {
        const suffix =
          (error as NodeJS.ErrnoException).code === "ECONNREFUSED"
            ? " Start Tabletop Simulator and load a game first."
            : "";
        settle(
          new TtsConnectionError(
            `Could not send a command to TTS on ${LOOPBACK}:${this.#options.commandPort}: ${error.message}.${suffix}`,
            { cause: error },
          ),
        );
      });
      socket.once("connect", () => {
        if (signal?.aborted) {
          onAbort();
          return;
        }

        dispatched = true;
        onDispatch();
        socket.end(payload, "utf8", () => settle());
      });
    });
  }

  #acceptInboundSocket(socket: Socket): void {
    this.#inboundSockets.add(socket);
    socket.setEncoding("utf8");
    socket.setTimeout(30_000, () => socket.destroy());

    const decoder = new JsonValueStreamDecoder();
    socket.on("data", (chunk: string) => {
      try {
        const values = decoder.push(chunk);
        if (decoder.bufferedByteLength > MAX_INBOUND_BUFFER_BYTES) {
          throw new TtsProtocolError(`TTS callback exceeded ${MAX_INBOUND_BUFFER_BYTES} bytes.`);
        }
        for (const json of values) {
          if (Buffer.byteLength(json, "utf8") > MAX_INBOUND_BUFFER_BYTES) {
            throw new TtsProtocolError(`TTS callback exceeded ${MAX_INBOUND_BUFFER_BYTES} bytes.`);
          }
          this.#handleJson(json);
        }
      } catch (error) {
        this.#emitProtocolError(error instanceof Error ? error : new Error(String(error)));
        socket.destroy();
      }
    });

    socket.on("end", () => {
      try {
        decoder.finish();
      } catch (error) {
        this.#emitProtocolError(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.on("error", (error) => this.#emitProtocolError(error));
    socket.on("close", () => this.#inboundSockets.delete(socket));
  }

  #handleJson(json: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch (error) {
      this.#emitProtocolError(
        new TtsProtocolError("TTS callback contained invalid JSON.", {
          cause: error instanceof Error ? error : undefined,
        }),
      );
      return;
    }

    if (!isInboundMessage(parsed)) {
      this.#emitProtocolError(new TtsProtocolError("TTS callback had an unknown message shape."));
      return;
    }

    this.emit("message", parsed);
    if (parsed.messageID === 5) {
      this.#handleReturn(parsed.returnValue);
    } else if (parsed.messageID === 3) {
      this.emit("diagnostic", {
        kind: "lua-error",
        message: parsed,
      } satisfies BridgeDiagnostic);
      this.#handleLuaError(parsed);
    }
  }

  #handleLuaError(message: Extract<InboundMessage, { messageID: 3 }>): void {
    if (!this.#activeRequestId) {
      return;
    }

    const activeRequestId = this.#activeRequestId;
    const activePending = this.#pending.get(activeRequestId);
    if (
      !activePending ||
      (message.guid !== undefined && message.guid !== activePending.targetGuid)
    ) {
      return;
    }

    const pending = this.#takePending(activeRequestId);
    if (!pending) return;

    const detail = typeof message.error === "string" ? message.error : "Lua compilation failed.";
    const prefix =
      typeof message.errorMessagePrefix === "string" ? message.errorMessagePrefix : "Lua error: ";
    pending.reject(new TtsLuaError(`${prefix}${detail}`));
  }

  #handleReturn(returnValue: unknown): void {
    let envelopeValue = returnValue;
    if (typeof returnValue === "string") {
      try {
        envelopeValue = JSON.parse(returnValue);
      } catch {
        this.emit("diagnostic", {
          kind: "unmatched-message",
        } satisfies BridgeDiagnostic);
        return;
      }
    }

    const parsedEnvelope = TTS_MCP_ENVELOPE_SCHEMA.safeParse(envelopeValue);
    if (!parsedEnvelope.success) {
      const requestId = getStringProperty(envelopeValue, "request_id");
      const pending = requestId ? this.#takePending(requestId) : undefined;
      if (pending) {
        pending.reject(
          new TtsProtocolError("TTS returned an invalid response envelope.", {
            cause: parsedEnvelope.error,
          }),
        );
      }
      this.emit("diagnostic", {
        kind: "unmatched-message",
      } satisfies BridgeDiagnostic);
      return;
    }
    const envelope = parsedEnvelope.data;

    const pending = this.#takePending(envelope.request_id);
    if (!pending) {
      this.emit("diagnostic", {
        kind: "unmatched-message",
      } satisfies BridgeDiagnostic);
      return;
    }

    if (!envelope.ok) {
      pending.reject(new TtsLuaError(envelope.error ?? "TTS Lua execution failed."));
      return;
    }

    try {
      pending.resolve(pending.parseValue ? pending.parseValue(envelope.value) : envelope.value);
    } catch (error) {
      pending.reject(
        new TtsProtocolError("TTS returned a value that did not match the expected schema.", {
          cause: error instanceof Error ? error : undefined,
        }),
      );
    }
  }

  #takePending(requestId: string): PendingRequest | undefined {
    const pending = this.#pending.get(requestId);
    if (!pending) {
      return undefined;
    }

    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    this.#pending.delete(requestId);
    if (this.#activeRequestId === requestId) {
      this.#activeRequestId = undefined;
    }
    return pending;
  }

  #emitProtocolError(error: Error): void {
    this.emit("diagnostic", {
      error,
      kind: "protocol-error",
    } satisfies BridgeDiagnostic);
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw abortedError(signal);
  }
}

function abortedError(signal: AbortSignal | undefined): TtsRequestAbortedError {
  return new TtsRequestAbortedError("The TTS request was cancelled before it was dispatched.", {
    cause: signal?.reason,
    mayHaveExecuted: false,
    retryable: true,
  });
}

function getStringProperty(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const property = Reflect.get(value, key);
  return typeof property === "string" ? property : undefined;
}
