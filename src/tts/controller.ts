import { setTimeout as delay } from "node:timers/promises";
import * as z from "zod/v4";

import type { AppConfig } from "../config.js";
import { viewToString } from "../config.js";
import {
  buildActionLua,
  buildButtonOwnerLua,
  type ActionAccepted,
  type ButtonOwnerLookup,
  type SafeAction,
} from "./actions.js";
import { TtsProtocolError, TtsRequestAbortedError } from "./errors.js";
import type { BridgeDiagnostic, ExecuteLuaOptions } from "./external-editor-client.js";
import { ExternalEditorClient } from "./external-editor-client.js";
import {
  buildGameStateLua,
  buildGetObjectButtonsLua,
  buildGetObjectLua,
  buildMotionStateLua,
  type GameState,
  type GameStateQuery,
  type MotionState,
  type ObjectButtonsLookup,
  type ObjectLookup,
  type ObjectSummary,
} from "./state.js";

const SETTLE_TIMEOUT_MS = 3_000;
const SETTLE_POLL_MS = 150;
const REQUIRED_STABLE_READS = 2;
const MOVE_POSITION_TOLERANCE = 0.1;
const MOVE_ROTATION_TOLERANCE_DEGREES = 2;

const finiteNumberSchema = z.number().finite();
const vec3Schema = z
  .object({
    x: finiteNumberSchema,
    y: finiteNumberSchema,
    z: finiteNumberSchema,
  })
  .strict();
const playerSummarySchema = z
  .object({
    color: z.string(),
    hand_count: z.number().int().nonnegative(),
    seated: z.boolean(),
  })
  .strict();
const objectSummarySchema = z
  .object({
    description: z.string().optional(),
    face_down: z.boolean(),
    guid: z.string(),
    hand_owner: z.string().optional(),
    held_by: z.string().optional(),
    interactable: z.boolean(),
    locked: z.boolean(),
    name: z.string().optional(),
    position: vec3Schema,
    quantity: z.number().int(),
    redacted: z.enum(["face_down", "tooltip_disabled"]).optional(),
    resting: z.boolean(),
    rotation: vec3Schema,
    rotation_value: z.union([finiteNumberSchema, z.string()]).optional(),
    scale: vec3Schema,
    smooth_moving: z.boolean(),
    state_id: z.number().int().optional(),
    tags: z.array(z.string()).optional(),
    type: z.string(),
    value: z.union([finiteNumberSchema, z.string()]).optional(),
    zone_guids: z.array(z.string()),
  })
  .strict() as z.ZodType<ObjectSummary>;
const gameStateSchema = z
  .object({
    limit: z.number().int().positive(),
    objects: z.array(objectSummarySchema),
    offset: z.number().int().nonnegative(),
    players: z.array(playerSummarySchema),
    schema_version: z.literal(1),
    skipped_objects: z.number().int().nonnegative(),
    total_matched: z.number().int().nonnegative(),
    total_visible: z.number().int().nonnegative(),
    truncated: z.boolean(),
  })
  .strict() as z.ZodType<Omit<GameState, "captured_at" | "view">>;
const objectLookupSchema = z.discriminatedUnion("available", [
  z.object({ available: z.literal(false) }).strict(),
  z.object({ available: z.literal(true), object: objectSummarySchema }).strict(),
]) as z.ZodType<ObjectLookup>;
const objectButtonSummarySchema = z
  .object({
    enabled: z.boolean(),
    index: z.number().int().nonnegative(),
    label: z.string(),
    tooltip: z.string(),
  })
  .strict();
const objectButtonsLookupSchema = z.discriminatedUnion("available", [
  z.object({ available: z.literal(false) }).strict(),
  z
    .object({
      available: z.literal(true),
      buttons: z.array(objectButtonSummarySchema).max(64),
      guid: z.string(),
      name: z.string().optional(),
      redacted: z.literal(true).optional(),
    })
    .strict(),
]) as z.ZodType<ObjectButtonsLookup>;
const motionStateSchema = z
  .object({
    exists: z.boolean(),
    held: z.boolean(),
    resting: z.boolean(),
    smooth_moving: z.boolean(),
  })
  .strict() as z.ZodType<MotionState>;
const actionAcceptedSchema = z
  .object({
    accepted: z.literal(true),
    action: z.enum(["move", "flip", "roll", "shuffle", "deal", "press_button"]),
    guid: z.string(),
  })
  .strict() as z.ZodType<ActionAccepted>;
const buttonOwnerLookupSchema = z
  .object({ button_owner_guid: z.string().min(1).max(64) })
  .strict() as z.ZodType<ButtonOwnerLookup>;
const pingSchema = z.object({ pong: z.literal(true) }).strict();

export interface ConnectionStatus {
  access: "read-only" | "read-write";
  callback_listening: boolean;
  connected: boolean;
  last_error?: string;
  last_successful_rpc_at?: string;
  pending_requests: number;
  receive_endpoint: string;
  send_endpoint: string;
  view: string;
}

export interface ActionResult extends ActionAccepted {
  elapsed_ms: number;
  final_object?: ObjectSummary;
  object_exists: boolean;
  settled: boolean;
  target_reached?: boolean;
  warning?: string;
}

export class TtsController {
  readonly #client: ExternalEditorClient;
  readonly #config: AppConfig;
  #lastError: string | undefined;
  #lastSuccessfulRpcAt: string | undefined;
  #mutationTail: Promise<void> = Promise.resolve();

  public constructor(client: ExternalEditorClient, config: AppConfig) {
    this.#client = client;
    this.#config = config;
    client.on("diagnostic", (diagnostic: BridgeDiagnostic) => {
      if (diagnostic.error) {
        this.#lastError = diagnostic.error.message;
      } else if (diagnostic.message?.messageID === 3) {
        this.#lastError = `${diagnostic.message.errorMessagePrefix ?? "Lua error: "}${diagnostic.message.error}`;
      }
    });
  }

  public async getConnectionStatus(): Promise<ConnectionStatus> {
    let connected = false;
    let pingError: string | undefined;

    try {
      await this.#execute("return { pong = true }", pingSchema);
      connected = true;
    } catch (error) {
      pingError = error instanceof Error ? error.message : String(error);
      this.#lastError = pingError;
    }

    return {
      access: this.#config.allowWrite ? "read-write" : "read-only",
      callback_listening: this.#client.listening,
      connected,
      ...(pingError
        ? { last_error: pingError }
        : this.#lastError
          ? { last_error: this.#lastError }
          : {}),
      ...(this.#lastSuccessfulRpcAt ? { last_successful_rpc_at: this.#lastSuccessfulRpcAt } : {}),
      pending_requests: this.#client.pendingRequestCount,
      receive_endpoint: `127.0.0.1:${this.#config.eventPort}`,
      send_endpoint: `127.0.0.1:${this.#config.commandPort}`,
      view: viewToString(this.#config.view),
    };
  }

  public async getGameState(query: GameStateQuery): Promise<GameState> {
    const state = await this.#execute(buildGameStateLua(query, this.#config.view), gameStateSchema);
    return {
      ...state,
      captured_at: new Date().toISOString(),
      view: viewToString(this.#config.view),
    };
  }

  public getObject(guid: string): Promise<ObjectLookup> {
    return this.#execute(buildGetObjectLua(guid, this.#config.view), objectLookupSchema);
  }

  public getObjectButtons(guid: string): Promise<ObjectButtonsLookup> {
    return this.#execute(
      buildGetObjectButtonsLua(guid, this.#config.view),
      objectButtonsLookupSchema,
    );
  }

  public performAction(action: SafeAction, signal?: AbortSignal): Promise<ActionResult> {
    if (!this.#config.allowWrite) {
      return Promise.reject(
        new Error("Write actions are disabled. Restart the server with --allow-write."),
      );
    }

    const task = this.#mutationTail.then(() => {
      throwIfMutationAborted(signal);
      return this.#performActionNow(action, signal);
    });
    this.#mutationTail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async #performActionNow(
    action: SafeAction,
    signal: AbortSignal | undefined,
  ): Promise<ActionResult> {
    const startedAt = Date.now();
    throwIfMutationAborted(signal);
    const buttonOwner =
      action.kind === "press_button"
        ? await this.#execute(
            buildButtonOwnerLua(action, this.#config.view),
            buttonOwnerLookupSchema,
            signal ? { signal } : {},
          )
        : undefined;
    throwIfMutationAborted(signal);
    const accepted = await this.#execute(
      buildActionLua(action, this.#config.view, buttonOwner?.button_owner_guid),
      actionAcceptedSchema,
      {
        mayMutate: true,
        ...(buttonOwner ? { targetGuid: buttonOwner.button_owner_guid } : {}),
        ...(signal ? { signal } : {}),
      },
    );
    if (accepted.action !== action.kind || accepted.guid !== action.guid) {
      throw new TtsProtocolError("TTS returned an action acknowledgement for a different request.");
    }

    const stable = await this.#waitUntilStable(action.guid);
    const lookup = await this.getObject(action.guid);
    const targetReached =
      action.kind === "move"
        ? lookup.available && lookup.object
          ? moveTargetReached(lookup.object, action)
          : false
        : undefined;

    return {
      ...accepted,
      elapsed_ms: Date.now() - startedAt,
      ...(lookup.available && lookup.object ? { final_object: lookup.object } : {}),
      object_exists: stable.objectExists,
      settled: stable.settled,
      ...(targetReached === undefined ? {} : { target_reached: targetReached }),
      ...(!stable.settled
        ? { warning: "The action was accepted, but the object may still be moving." }
        : targetReached === false
          ? { warning: "The move was accepted, but the requested transform was not observed." }
          : {}),
    };
  }

  async #waitUntilStable(guid: string): Promise<{ objectExists: boolean; settled: boolean }> {
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    let consecutiveStableReads = 0;
    let objectExists = true;

    while (Date.now() < deadline) {
      const motion = await this.#execute(buildMotionStateLua(guid), motionStateSchema);
      objectExists = motion.exists;

      if (!motion.exists) {
        return { objectExists: false, settled: true };
      }

      const stable = motion.resting && !motion.smooth_moving && !motion.held;
      consecutiveStableReads = stable ? consecutiveStableReads + 1 : 0;
      if (consecutiveStableReads >= REQUIRED_STABLE_READS) {
        return { objectExists: true, settled: true };
      }

      await delay(SETTLE_POLL_MS);
    }

    return { objectExists, settled: false };
  }

  async #execute<T>(
    body: string,
    schema: z.ZodType<T>,
    options: Omit<ExecuteLuaOptions<T>, "schema"> = {},
  ): Promise<T> {
    try {
      const result = await this.#client.execute<T>(body, { ...options, schema });
      this.#lastSuccessfulRpcAt = new Date().toISOString();
      this.#lastError = undefined;
      return result;
    } catch (error) {
      this.#lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }
}

function throwIfMutationAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new TtsRequestAbortedError("The TTS mutation was cancelled before it was dispatched.", {
      cause: signal.reason,
      mayHaveExecuted: false,
      retryable: true,
    });
  }
}

function moveTargetReached(
  object: ObjectSummary,
  action: Extract<SafeAction, { kind: "move" }>,
): boolean {
  if (!positionWithinTolerance(object.position, action.position)) {
    return false;
  }

  return action.rotation ? rotationWithinTolerance(object.rotation, action.rotation) : true;
}

function positionWithinTolerance(
  actual: ObjectSummary["position"],
  target: ObjectSummary["position"],
): boolean {
  const dx = actual.x - target.x;
  const dy = actual.y - target.y;
  const dz = actual.z - target.z;
  return dx * dx + dy * dy + dz * dz <= MOVE_POSITION_TOLERANCE * MOVE_POSITION_TOLERANCE;
}

function rotationWithinTolerance(
  actual: ObjectSummary["rotation"],
  target: ObjectSummary["rotation"],
): boolean {
  return (
    angleDifference(actual.x, target.x) <= MOVE_ROTATION_TOLERANCE_DEGREES &&
    angleDifference(actual.y, target.y) <= MOVE_ROTATION_TOLERANCE_DEGREES &&
    angleDifference(actual.z, target.z) <= MOVE_ROTATION_TOLERANCE_DEGREES
  );
}

function angleDifference(actual: number, target: number): number {
  return Math.abs(((((actual - target + 180) % 360) + 360) % 360) - 180);
}
