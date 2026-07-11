import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

it("starts over stdio and serves tools when TTS is offline", async () => {
  const eventPort = await findUnusedPort();
  const commandPort = await findUnusedPort();
  const tsxCli = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
  const entrypoint = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const transport = new StdioClientTransport({
    args: [
      tsxCli,
      entrypoint,
      "--event-port",
      String(eventPort),
      "--command-port",
      String(commandPort),
      "--request-timeout-ms",
      "250",
    ],
    command: process.execPath,
    stderr: "pipe",
  });
  const client = new Client({ name: "stdio-e2e", version: "1.0.0" });

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toContain("get_connection_status");

    const status = await client.callTool({ arguments: {}, name: "get_connection_status" });
    expect(status.structuredContent).toMatchObject({
      callback_listening: true,
      connected: false,
    });
  } finally {
    const closeStartedAt = Date.now();
    await client.close();
    expect(Date.now() - closeStartedAt).toBeLessThan(1_000);
  }
});

it("exits promptly and successfully when stdin is already at EOF", async () => {
  const eventPort = await findUnusedPort();
  const commandPort = await findUnusedPort();
  const tsxCli = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
  const entrypoint = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const startedAt = Date.now();
  const child = spawn(
    process.execPath,
    [
      tsxCli,
      entrypoint,
      "--event-port",
      String(eventPort),
      "--command-port",
      String(commandPort),
      "--request-timeout-ms",
      "250",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const result = await Promise.race([
    new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal }));
    }),
    new Promise<never>((_, reject) => {
      setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("Server did not exit after stdin EOF within 1 second."));
      }, 1_000).unref();
    }),
  ]);

  expect(result).toEqual({ code: 0, signal: null });
  expect(Date.now() - startedAt).toBeLessThan(1_000);
});

async function findUnusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not allocate an ephemeral TCP port.");
  }
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
