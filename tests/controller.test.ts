import { afterEach, describe, expect, it } from "vitest";

import type { AppConfig } from "../src/config.js";
import type { SafeAction } from "../src/tts/actions.js";
import { TtsController, type ActionResult } from "../src/tts/controller.js";
import { ExternalEditorClient } from "../src/tts/external-editor-client.js";
import type { ObjectSummary } from "../src/tts/state.js";
import { FakeTtsServer } from "./fake-tts.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("TtsController", () => {
  it("resolves a button owner then executes the callback in that script environment", async () => {
    const { controller, fake } = await createHarness();
    const action = {
      altClick: false,
      buttonIndex: 0,
      guid: "64a613",
      kind: "press_button",
      playerColor: "White",
    } satisfies SafeAction;

    const resultPromise = controller.performAction(action);
    const ownerRequest = await fake.nextRequest();
    expect(ownerRequest).toMatchObject({ guid: "-1", messageID: 3 });
    await fake.respondToExecute(ownerRequest, { button_owner_guid: "64a613" });

    const actionRequest = await fake.nextRequest();
    expect(actionRequest).toMatchObject({ guid: "64a613", messageID: 3 });
    expect(actionRequest).toHaveProperty("script", expect.stringContaining("_G[click_function]"));
    await fake.respondToExecute(actionRequest, {
      accepted: true,
      action: "press_button",
      guid: "64a613",
    });

    for (let index = 0; index < 2; index += 1) {
      const motionRequest = await fake.nextRequest();
      await fake.respondToExecute(motionRequest, {
        exists: true,
        held: false,
        resting: true,
        smooth_moving: false,
      });
    }

    const lookupRequest = await fake.nextRequest();
    await fake.respondToExecute(lookupRequest, {
      available: true,
      object: objectSummary({
        position: { x: 0, y: 1, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
      }),
    });

    await expect(resultPromise).resolves.toMatchObject({
      accepted: true,
      action: "press_button",
      guid: "64a613",
    });
  });

  it("reports move target_reached independently from settled", async () => {
    const { controller, fake } = await createHarness();
    const baseAction = {
      guid: "abc123",
      kind: "move",
      position: { x: 10, y: 2, z: -4 },
      rotation: { x: 359, y: 0, z: 0 },
      smooth: true,
    } satisfies SafeAction;

    const reachedPromise = controller.performAction(baseAction);
    const reached = await finishMove(fake, reachedPromise, {
      position: { x: 10.05, y: 2, z: -4 },
      rotation: { x: 1, y: 0, z: 0 },
    });
    expect(reached).toMatchObject({ settled: true, target_reached: true });

    const missedPositionPromise = controller.performAction(baseAction);
    const missedPosition = await finishMove(fake, missedPositionPromise, {
      position: { x: 10.11, y: 2, z: -4 },
      rotation: { x: 359, y: 0, z: 0 },
    });
    expect(missedPosition).toMatchObject({ settled: true, target_reached: false });

    const missedRotationPromise = controller.performAction(baseAction);
    const missedRotation = await finishMove(fake, missedRotationPromise, {
      position: { x: 10, y: 2, z: -4 },
      rotation: { x: 3, y: 0, z: 0 },
    });
    expect(missedRotation).toMatchObject({ settled: true, target_reached: false });
  });
});

async function createHarness(): Promise<{
  controller: TtsController;
  fake: FakeTtsServer;
}> {
  const fake = await FakeTtsServer.start();
  const config: AppConfig = {
    allowWrite: true,
    commandPort: fake.commandPort,
    eventPort: 0,
    requestTimeoutMs: 1_000,
    view: { kind: "omniscient" },
  };
  const client = new ExternalEditorClient(config);
  await client.start();
  const callbackPort = client.callbackPort;
  if (callbackPort === undefined) {
    throw new Error("Client did not bind a callback port.");
  }
  fake.callbackPort = callbackPort;
  resources.push(client, fake);
  return { controller: new TtsController(client, config), fake };
}

async function finishMove(
  fake: FakeTtsServer,
  resultPromise: Promise<ActionResult>,
  finalTransform: Pick<ObjectSummary, "position" | "rotation">,
): Promise<ActionResult> {
  const actionRequest = await fake.nextRequest();
  await fake.respondToExecute(actionRequest, {
    accepted: true,
    action: "move",
    guid: "abc123",
  });

  for (let index = 0; index < 2; index += 1) {
    const motionRequest = await fake.nextRequest();
    await fake.respondToExecute(motionRequest, {
      exists: true,
      held: false,
      resting: true,
      smooth_moving: false,
    });
  }

  const lookupRequest = await fake.nextRequest();
  await fake.respondToExecute(lookupRequest, {
    available: true,
    object: objectSummary(finalTransform),
  });
  return resultPromise;
}

function objectSummary(transform: Pick<ObjectSummary, "position" | "rotation">): ObjectSummary {
  return {
    face_down: false,
    guid: "abc123",
    interactable: true,
    locked: false,
    position: transform.position,
    quantity: 1,
    resting: true,
    rotation: transform.rotation,
    scale: { x: 1, y: 1, z: 1 },
    smooth_moving: false,
    type: "Generic",
    zone_guids: [],
  };
}
