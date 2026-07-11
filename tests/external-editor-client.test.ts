import { createServer, type AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod/v4";

import { toolFailure } from "../src/mcp/results.js";
import { type BridgeDiagnostic, ExternalEditorClient } from "../src/tts/external-editor-client.js";
import {
  TtsConnectionError,
  TtsLuaError,
  TtsProtocolError,
  TtsRequestAbortedError,
  TtsRequestTimeoutError,
} from "../src/tts/errors.js";
import { FakeTtsServer } from "./fake-tts.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("ExternalEditorClient", () => {
  it("round-trips a fragmented, self-correlated Lua return", async () => {
    const { client, fake } = await createHarness();

    const resultPromise = client.execute<{ answer: number }>("return { answer = 42 }");
    const request = await fake.nextRequest();
    expect(request).toMatchObject({ messageID: 3, returnID: 1 });
    await fake.respondToExecute(request, { answer: 42 }, { chunkSizes: [1, 2, 3, 5, 8] });

    await expect(resultPromise).resolves.toEqual({ answer: 42 });
    expect(client.pendingRequestCount).toBe(0);
  });

  it("targets an object script when requested", async () => {
    const { client, fake } = await createHarness();

    const resultPromise = client.execute<boolean>("return true", { targetGuid: "64a613" });
    const request = await fake.nextRequest();
    expect(request).toMatchObject({ guid: "64a613", messageID: 3, returnID: 1 });
    await fake.respondToExecute(request, true);

    await expect(resultPromise).resolves.toBe(true);
  });

  it("ignores unrelated protocol messages while waiting", async () => {
    const { client, fake } = await createHarness();

    const resultPromise = client.execute<{ ok: boolean }>("return { ok = true }");
    const request = await fake.nextRequest();
    await fake.respond({ messageID: 4, customMessage: { unrelated: true } }, [4, 2]);
    await fake.respondToExecute(request, { ok: true });

    await expect(resultPromise).resolves.toEqual({ ok: true });
  });

  it("serializes calls so an uncorrelated compile error cannot cross requests", async () => {
    const { client, fake } = await createHarness();

    const firstPromise = client.execute<number>("return 1");
    const secondPromise = client.execute<number>("return 2");
    const firstRequest = await fake.nextRequest();
    await expect(fake.nextRequest(40)).rejects.toThrow(/Timed out/);

    await fake.respondToExecute(firstRequest, 1);
    await expect(firstPromise).resolves.toBe(1);

    const secondRequest = await fake.nextRequest();
    expect(secondRequest).toMatchObject({ messageID: 3, returnID: 2 });
    await fake.respondToExecute(secondRequest, 2);
    await expect(secondPromise).resolves.toBe(2);
  });

  it("surfaces a correlated Lua runtime failure", async () => {
    const { client, fake } = await createHarness();

    const resultPromise = client.execute("error('boom')");
    const request = await fake.nextRequest();
    await fake.respondToExecute(request, undefined, {
      error: "ACTION_REJECTED: object is locked",
      ok: false,
    });

    await expect(resultPromise).rejects.toThrow(TtsLuaError);
    await expect(resultPromise).rejects.toThrow(/object is locked/);
  });

  it("rejects an uncorrelated compile error immediately and advances the serialized queue", async () => {
    const { client, fake } = await createHarness(1_000);

    const firstPromise = client.execute("this is not valid lua");
    const secondPromise = client.execute<number>("return 2");
    const firstOutcome = firstPromise.catch((error: unknown) => error);
    const secondOutcome = secondPromise.catch((error: unknown) => error);
    await fake.nextRequest();
    await fake.respond({
      error: "chunk_0:(1,1-4): unexpected symbol near 'this'",
      errorMessagePrefix: "Error in Global Script: ",
      guid: "-1",
      messageID: 3,
    });

    const firstError = await firstOutcome;
    expect(firstError).toBeInstanceOf(TtsLuaError);
    expect((firstError as Error).message).toMatch(/unexpected symbol/);

    const secondRequest = await fake.nextRequest(250);
    await fake.respondToExecute(secondRequest, 2);
    await expect(secondOutcome).resolves.toBe(2);
  });

  it("surfaces a compile error from an object-targeted request", async () => {
    const { client, fake } = await createHarness(1_000);

    const resultPromise = client.execute("this is not valid lua", { targetGuid: "64a613" });
    await fake.nextRequest();
    await fake.respond({
      error: "chunk_0:(1,1-4): unexpected symbol near 'this'",
      errorMessagePrefix: "Error in Object Script: ",
      guid: "64a613",
      messageID: 3,
    });

    await expect(resultPromise).rejects.toThrow(TtsLuaError);
    await expect(resultPromise).rejects.toThrow(/unexpected symbol/);
  });

  it("times out when TTS never calls back", async () => {
    const { client, fake } = await createHarness(80);

    const resultPromise = client.execute("return true");
    await fake.nextRequest();
    await expect(resultPromise).rejects.toThrow(TtsRequestTimeoutError);
  });

  it("marks a dispatched mutation timeout as unsafe to retry", async () => {
    const { client, fake } = await createHarness(50);

    const resultPromise = client.execute("return { accepted = true }", { mayMutate: true });
    await fake.nextRequest();
    const error = await resultPromise.catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(TtsRequestTimeoutError);
    expect(error).toMatchObject({ mayHaveExecuted: true, retryable: false });
    expect(toolFailure(error).content[0]?.text).toContain('"may_have_executed": true');
    expect(toolFailure(error).content[0]?.text).toContain('"retryable": false');
  });

  it("rejects a schema-invalid Lua return as a protocol error", async () => {
    const { client, fake } = await createHarness();

    const resultPromise = client.execute("return { answer = 42 }", {
      schema: z.object({ answer: z.number() }).strict(),
    });
    const request = await fake.nextRequest();
    await fake.respondToExecute(request, { answer: "forty-two" });
    const error = await resultPromise.catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(TtsProtocolError);
    expect(toolFailure(error).content[0]?.text).toContain('"code": "TTS_PROTOCOL_ERROR"');
  });

  it("never dispatches a queued request cancelled with AbortSignal", async () => {
    const { client, fake } = await createHarness();

    const firstPromise = client.execute<number>("return 1");
    const firstRequest = await fake.nextRequest();
    const abortController = new AbortController();
    const secondPromise = client.execute<number>("return 2", {
      signal: abortController.signal,
    });
    const secondOutcome = secondPromise.catch((reason: unknown) => reason);
    abortController.abort();

    await fake.respondToExecute(firstRequest, 1);
    await expect(firstPromise).resolves.toBe(1);
    expect(await secondOutcome).toBeInstanceOf(TtsRequestAbortedError);
    await expect(fake.nextRequest(100)).rejects.toThrow(/Timed out/);
  });

  it("explains callback-port conflicts", async () => {
    const occupied = createServer();
    await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", () => resolve()));
    const port = (occupied.address() as AddressInfo).port;

    const client = new ExternalEditorClient({
      commandPort: 39_999,
      eventPort: port,
      requestTimeoutMs: 100,
    });
    await expect(client.start()).rejects.toThrow(TtsConnectionError);
    await expect(client.start()).rejects.toThrow(/Atom\/VS Code editor/);
    occupied.close();
  });

  it("reports an incomplete callback when the peer reaches EOF", async () => {
    const { client, fake } = await createHarness();
    const diagnosticPromise = new Promise<BridgeDiagnostic>((resolve) => {
      client.once("diagnostic", resolve);
    });

    await fake.respondRaw('{"messageID":5,"returnValue":');

    const diagnostic = await diagnosticPromise;
    expect(diagnostic.kind).toBe("protocol-error");
    expect(diagnostic.error?.message).toMatch(/incomplete JSON/);
  });
});

async function createHarness(requestTimeoutMs = 1_000): Promise<{
  client: ExternalEditorClient;
  fake: FakeTtsServer;
}> {
  const fake = await FakeTtsServer.start();
  const client = new ExternalEditorClient({
    commandPort: fake.commandPort,
    eventPort: 0,
    requestTimeoutMs,
  });
  await client.start();
  const callbackPort = client.callbackPort;
  if (callbackPort === undefined) {
    throw new Error("Client did not bind a callback port.");
  }
  fake.callbackPort = callbackPort;
  resources.push(client, fake);
  return { client, fake };
}
