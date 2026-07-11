import type { PlayerColor, ViewMode } from "../config.js";
import { luaJson } from "./lua.js";
import type { Vec3 } from "./state.js";

export type SafeAction =
  | { kind: "move"; guid: string; position: Vec3; rotation?: Vec3; smooth: boolean }
  | { kind: "flip"; guid: string }
  | { kind: "roll"; guid: string }
  | { kind: "shuffle"; guid: string }
  | {
      kind: "deal";
      guid: string;
      count: number;
      playerColor: PlayerColor;
      handIndex: number;
    };

export interface ActionAccepted {
  accepted: true;
  action: SafeAction["kind"];
  guid: string;
}

export function buildActionLua(action: SafeAction, view: ViewMode): string {
  const args = { ...actionToJson(action), ...viewToJson(view) };

  return `
local __args = ${luaJson(args)}
local __object = getObjectFromGUID(__args.guid)

local function __tts_mcp_hand_owner(object)
  local colors = {
    "White", "Brown", "Red", "Orange", "Yellow", "Green",
    "Teal", "Blue", "Purple", "Pink", "Grey", "Black"
  }
  local guid = object.getGUID()
  for _, color in ipairs(colors) do
    local player = Player[color]
    for hand_index = 1, player.getHandCount() do
      for _, hand_object in ipairs(player.getHandObjects(hand_index)) do
        if hand_object.getGUID() == guid then
          return color
        end
      end
    end
  end
  return nil
end

local function __tts_mcp_action_visible(object)
  if __args.view_kind == "omniscient" then
    return true
  end

  local hand_owner = __tts_mcp_hand_owner(object)
  if hand_owner then
    if __args.view_kind ~= "player" then
      return false
    end
    local hiding = Hands.hiding or 1
    if hiding == 3 then
      return true
    elseif hiding == 2 then
      return __args.viewer_color ~= hand_owner
    end
    return __args.viewer_color == hand_owner
  end

  for _, zone in ipairs(object.getZones()) do
    local zone_type = tostring(zone.type or "")
    if zone_type == "Hidden" or zone_type == "Fog" or zone_type == "FogOfWar" then
      return false
    end
  end
  return true
end

if not __object or __object.isDestroyed() or not __tts_mcp_action_visible(__object) then
  error("ACTION_REJECTED: object is not available", 0)
end
if __object.getLock() then
  error("ACTION_REJECTED: object is locked", 0)
end
if __object.held_by_color and __object.held_by_color ~= "" then
  error("ACTION_REJECTED: object is currently held", 0)
end
if __object.interactable ~= true then
  error("ACTION_REJECTED: object is not interactable", 0)
end

if __args.kind == "move" then
  if __args.smooth then
    __object.setPositionSmooth(__args.position, true, false)
    if __args.rotation then
      __object.setRotationSmooth(__args.rotation, true, false)
    end
  else
    __object.setPosition(__args.position)
    if __args.rotation then
      __object.setRotation(__args.rotation)
    end
  end
elseif __args.kind == "flip" then
  __object.flip()
elseif __args.kind == "roll" then
  local object_type = tostring(__object.type or "")
  if object_type ~= "Dice" and object_type ~= "Coin" then
    error("ACTION_REJECTED: roll requires a Dice or Coin", 0)
  end
  __object.roll()
elseif __args.kind == "shuffle" then
  local object_type = tostring(__object.type or "")
  if object_type ~= "Deck" and object_type ~= "Bag" then
    error("ACTION_REJECTED: shuffle requires a Deck or Bag", 0)
  end
  __object.shuffle()
elseif __args.kind == "deal" then
  local object_type = tostring(__object.type or "")
  if object_type ~= "Deck" and object_type ~= "Bag" and object_type ~= "Card" then
    error("ACTION_REJECTED: deal requires a Deck, Bag, or Card", 0)
  end
  local quantity = __object.getQuantity()
  if object_type == "Card" and __args.count ~= 1 then
    error("ACTION_REJECTED: an individual Card can only deal count 1", 0)
  end
  if quantity >= 0 and __args.count > quantity then
    error("ACTION_REJECTED: deal count exceeds available quantity", 0)
  end
  local player = Player[__args.player_color]
  if not player or player.seated ~= true then
    error("ACTION_REJECTED: target player is not seated", 0)
  end
  if __args.hand_index > player.getHandCount() then
    error("ACTION_REJECTED: target hand index does not exist", 0)
  end
  __object.deal(__args.count, __args.player_color, __args.hand_index)
else
  error("ACTION_REJECTED: unknown action", 0)
end

return { accepted = true, action = __args.kind, guid = __args.guid }
`.trim();
}

function actionToJson(action: SafeAction): Record<string, unknown> {
  if (action.kind === "deal") {
    return {
      count: action.count,
      guid: action.guid,
      hand_index: action.handIndex,
      kind: action.kind,
      player_color: action.playerColor,
    };
  }

  return { ...action };
}

function viewToJson(view: ViewMode): Record<string, string> {
  if (view.kind === "player") {
    return { view_kind: "player", viewer_color: view.color };
  }
  return { view_kind: view.kind, viewer_color: "" };
}
