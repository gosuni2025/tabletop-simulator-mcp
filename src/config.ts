import { parseArgs } from "node:util";

export const PLAYER_COLORS = [
  "White",
  "Brown",
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Teal",
  "Blue",
  "Purple",
  "Pink",
  "Grey",
  "Black",
] as const;

export type PlayerColor = (typeof PLAYER_COLORS)[number];

export type ViewMode =
  { kind: "public" } | { kind: "player"; color: PlayerColor } | { kind: "omniscient" };

export interface AppConfig {
  allowWrite: boolean;
  commandPort: number;
  eventPort: number;
  requestTimeoutMs: number;
  view: ViewMode;
}

const DEFAULT_COMMAND_PORT = 39_999;
const DEFAULT_EVENT_PORT = 39_998;
const DEFAULT_TIMEOUT_MS = 5_000;

export function loadConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): AppConfig {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    strict: true,
    options: {
      "allow-write": { type: "boolean" },
      "command-port": { type: "string" },
      "event-port": { type: "string" },
      "request-timeout-ms": { type: "string" },
      view: { type: "string" },
    },
  });

  return {
    allowWrite: values["allow-write"] ?? parseBoolean(env.TTS_ALLOW_WRITE, false),
    commandPort: parsePort(
      values["command-port"] ?? env.TTS_COMMAND_PORT,
      DEFAULT_COMMAND_PORT,
      "command port",
    ),
    eventPort: parsePort(
      values["event-port"] ?? env.TTS_EVENT_PORT,
      DEFAULT_EVENT_PORT,
      "event port",
    ),
    requestTimeoutMs: parseInteger(
      values["request-timeout-ms"] ?? env.TTS_REQUEST_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      250,
      60_000,
      "request timeout",
    ),
    view: parseView(values.view ?? env.TTS_VIEW ?? "public"),
  };
}

export function parseView(value: string): ViewMode {
  if (value === "public") {
    return { kind: "public" };
  }

  if (value === "omniscient") {
    return { kind: "omniscient" };
  }

  if (value.startsWith("player:")) {
    const color = value.slice("player:".length);
    if (isPlayerColor(color)) {
      return { kind: "player", color };
    }
  }

  throw new Error(
    `Invalid view "${value}". Use public, omniscient, or player:<Color> (for example player:White).`,
  );
}

export function viewToString(view: ViewMode): string {
  return view.kind === "player" ? `player:${view.color}` : view.kind;
}

export function isPlayerColor(value: string): value is PlayerColor {
  return (PLAYER_COLORS as readonly string[]).includes(value);
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") {
    return fallback;
  }

  if (["1", "true", "yes", "on"].includes(value.toLowerCase())) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(value.toLowerCase())) {
    return false;
  }

  throw new Error(`Invalid boolean value "${value}".`);
}

function parsePort(value: string | undefined, fallback: number, label: string): number {
  return parseInteger(value, fallback, 1, 65_535, label);
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  if (value === undefined || value === "") {
    return fallback;
  }

  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid ${label} "${value}"; expected an integer.`);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`Invalid ${label} "${value}"; expected ${minimum}..${maximum}.`);
  }

  return parsed;
}
