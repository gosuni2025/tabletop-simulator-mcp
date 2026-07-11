import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import type { AppConfig } from "../src/config.js";
import { createMcpServer } from "../src/mcp/server.js";
import { TtsController } from "../src/tts/controller.js";
import { ExternalEditorClient } from "../src/tts/external-editor-client.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
});

describe("MCP tool surface", () => {
  it("is read-only by default", async () => {
    const { client } = await createConnectedMcp(false);
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
      "get_connection_status",
      "get_game_state",
      "get_object",
      "get_object_buttons",
    ]);
    for (const tool of listed.tools) {
      expect(tool.annotations).toMatchObject({
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      });
    }
  });

  it("registers bounded action tools only with explicit write access", async () => {
    const { client } = await createConnectedMcp(true);
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
      "deal_cards",
      "flip_object",
      "get_connection_status",
      "get_game_state",
      "get_object",
      "get_object_buttons",
      "move_object",
      "press_object_button",
      "roll_object",
      "shuffle_object",
    ]);
    for (const name of [
      "move_object",
      "flip_object",
      "press_object_button",
      "roll_object",
      "shuffle_object",
      "deal_cards",
    ] as const) {
      expect(listed.tools.find((tool) => tool.name === name)?.annotations).toMatchObject({
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
        readOnlyHint: false,
      });
    }
  });

  it("returns a useful disconnected status instead of failing the tool", async () => {
    const { client } = await createConnectedMcp(false);
    const result = await client.callTool({
      arguments: {},
      name: "get_connection_status",
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      access: "read-only",
      callback_listening: false,
      connected: false,
      view: "public",
    });
  });

  it("accepts named object IDs used by scripted saves", async () => {
    const { client } = await createConnectedMcp(false);
    const result = await client.callTool({
      arguments: { guid: "ucache_damage" },
      name: "get_object",
    });

    expect(result.isError).toBe(true);
    expect(result.content).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining("-32602") }),
      ]),
    );
  });
});

async function createConnectedMcp(allowWrite: boolean): Promise<{ client: Client }> {
  const config: AppConfig = {
    allowWrite,
    commandPort: 39_999,
    eventPort: 39_998,
    requestTimeoutMs: 50,
    view: { kind: "public" },
  };
  const bridge = new ExternalEditorClient(config);
  const controller = new TtsController(bridge, config);
  const server = createMcpServer(controller, config);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  cleanup.push(async () => {
    await client.close();
    await server.close();
    await bridge.close();
  });
  return { client };
}
