#!/usr/bin/env node

import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const projectRoot = fileURLToPath(new URL("../../..", import.meta.url));
const serverPath = fileURLToPath(new URL("../../../dist/index.js", import.meta.url));

const options = parseArguments(process.argv.slice(2));
await assertFile(serverPath, "Build the project first with `npm run build`.");
const plan = await readPlan(options.plan);
validatePlan(plan);

const serverArgs = [serverPath, "--view", options.view, "--request-timeout-ms", "15000"];
if (options.allowWrite) serverArgs.push("--allow-write");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: serverArgs,
  cwd: projectRoot,
  stderr: "pipe",
});
const client = new Client({ name: "play-tabletop-simulator-skill", version: "1.0.0" });
const startedAt = Date.now();
const results = [];

try {
  await client.connect(transport);
  for (const call of plan.calls) {
    const callStartedAt = Date.now();
    const result = await client.callTool({
      name: call.tool,
      arguments: call.arguments ?? {},
    });
    const entry = {
      id: call.id,
      tool: call.tool,
      elapsed_ms: Date.now() - callStartedAt,
      is_error: result.isError === true,
      output: result.structuredContent ?? compactContent(result.content),
    };
    results.push(entry);
    if (entry.is_error && plan.stop_on_error !== false) break;
  }
} finally {
  await client.close();
}

const output = {
  ok: results.every((result) => !result.is_error),
  view: options.view,
  write_enabled: options.allowWrite,
  elapsed_ms: Date.now() - startedAt,
  results,
};
console.log(JSON.stringify(output, null, options.pretty ? 2 : 0));

function parseArguments(args) {
  const parsed = { allowWrite: false, plan: undefined, pretty: false, view: "public" };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--allow-write") {
      parsed.allowWrite = true;
    } else if (argument === "--pretty") {
      parsed.pretty = true;
    } else if (argument === "--view") {
      parsed.view = requireValue(args, ++index, "--view");
    } else if (argument === "--plan") {
      parsed.plan = requireValue(args, ++index, "--plan");
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (!parsed.plan) throw new Error("Pass a JSON object or JSON file with --plan.");
  if (!/^(public|omniscient|player:[A-Za-z]+)$/.test(parsed.view)) {
    throw new Error(`Invalid view: ${parsed.view}`);
  }
  return parsed;
}

function requireValue(args, index, option) {
  const value = args[index];
  if (!value) throw new Error(`${option} requires a value.`);
  return value;
}

async function readPlan(input) {
  const trimmed = input.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  return JSON.parse(await readFile(input, "utf8"));
}

function validatePlan(plan) {
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.calls)) {
    throw new Error("Plan must be an object with a calls array.");
  }
  if (plan.calls.length < 1 || plan.calls.length > 100) {
    throw new Error("Plan must contain 1 to 100 calls.");
  }
  const ids = new Set();
  for (const call of plan.calls) {
    if (!call || typeof call !== "object") throw new Error("Every call must be an object.");
    if (typeof call.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(call.id)) {
      throw new Error("Every call needs a unique id using letters, digits, underscore, or hyphen.");
    }
    if (ids.has(call.id)) throw new Error(`Duplicate call id: ${call.id}`);
    ids.add(call.id);
    if (typeof call.tool !== "string" || !/^[a-z0-9_]{1,80}$/.test(call.tool)) {
      throw new Error(`Invalid tool name for call ${call.id}.`);
    }
    if (
      call.arguments !== undefined &&
      (typeof call.arguments !== "object" ||
        call.arguments === null ||
        Array.isArray(call.arguments))
    ) {
      throw new Error(`arguments for call ${call.id} must be an object.`);
    }
  }
}

function compactContent(content) {
  return (content ?? []).map((item) => {
    if (item.type === "text") return { type: "text", text: item.text };
    return { type: item.type };
  });
}

async function assertFile(path, hint) {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile()) throw new Error();
  } catch {
    throw new Error(`Missing ${path}. ${hint}`);
  }
}
