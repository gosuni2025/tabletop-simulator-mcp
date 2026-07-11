#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig, viewToString } from "./config.js";
import { createMcpServer } from "./mcp/server.js";
import { ExternalEditorClient, type BridgeDiagnostic } from "./tts/external-editor-client.js";
import { TtsController } from "./tts/controller.js";
import { VERSION } from "./version.js";

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write(helpText());
    return;
  }
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const config = loadConfig();
  const client = new ExternalEditorClient({
    commandPort: config.commandPort,
    eventPort: config.eventPort,
    requestTimeoutMs: config.requestTimeoutMs,
  });
  client.on("diagnostic", (diagnostic: BridgeDiagnostic) => {
    if (diagnostic.kind === "protocol-error" && diagnostic.error) {
      process.stderr.write(`[tabletop-simulator-mcp] ${diagnostic.error.message}\n`);
    } else if (diagnostic.kind === "lua-error" && diagnostic.message?.messageID === 3) {
      process.stderr.write(
        `[tabletop-simulator-mcp] ${diagnostic.message.errorMessagePrefix ?? "Lua error: "}${diagnostic.message.error}\n`,
      );
    }
  });

  const controller = new TtsController(client, config);
  const server = createMcpServer(controller, config);

  let initializationComplete = false;
  let shutdownRequested = false;
  let shutdownPromise: Promise<void> | undefined;
  const shutdown = async (): Promise<void> => {
    if (!shutdownPromise) {
      shutdownPromise = (async () => {
        try {
          await server.close();
        } finally {
          await client.close();
        }
      })();
    }
    await shutdownPromise;
  };
  const requestShutdown = (): void => {
    shutdownRequested = true;
    if (!initializationComplete) {
      return;
    }

    void shutdown().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[tabletop-simulator-mcp] shutdown failed: ${message}\n`);
      process.exitCode = 1;
    });
  };

  process.once("SIGINT", requestShutdown);
  process.once("SIGTERM", requestShutdown);
  process.stdin.once("end", requestShutdown);
  process.stdin.once("close", requestShutdown);

  try {
    if (process.stdin.readableEnded || process.stdin.destroyed) {
      shutdownRequested = true;
      initializationComplete = true;
      await shutdown();
      return;
    }

    await client.start();
    if (shutdownRequested || process.stdin.readableEnded || process.stdin.destroyed) {
      initializationComplete = true;
      await shutdown();
      return;
    }

    await server.connect(new StdioServerTransport());
    initializationComplete = true;
    if (shutdownRequested || process.stdin.readableEnded || process.stdin.destroyed) {
      await shutdown();
      return;
    }

    process.stderr.write(
      `[tabletop-simulator-mcp] ready; view=${viewToString(config.view)} access=${config.allowWrite ? "read-write" : "read-only"} callbacks=127.0.0.1:${config.eventPort}\n`,
    );
  } catch (error) {
    initializationComplete = true;
    await shutdown();
    if (shutdownRequested) {
      return;
    }
    throw error;
  }
}

function helpText(): string {
  return `tabletop-simulator-mcp ${VERSION}

Usage:
  tabletop-simulator-mcp [options]

Options:
  --view <mode>                 public (default), player:<Color>, or omniscient
  --allow-write                 Register move/flip/roll/shuffle/deal tools
  --command-port <port>         TTS receive port (default: 39999)
  --event-port <port>           MCP callback port (default: 39998)
  --request-timeout-ms <ms>     RPC timeout, 250..60000 (default: 5000)
  -h, --help                    Show this help
  -v, --version                 Show the version

Environment equivalents:
  TTS_VIEW, TTS_ALLOW_WRITE, TTS_COMMAND_PORT, TTS_EVENT_PORT,
  TTS_REQUEST_TIMEOUT_MS
`;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`[tabletop-simulator-mcp] fatal: ${message}\n`);
  process.exitCode = 1;
});
