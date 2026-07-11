import type { ViewMode } from "../config.js";
import { luaJson } from "./lua.js";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PlayerSummary {
  color: string;
  hand_count: number;
  seated: boolean;
}

export interface ObjectSummary {
  description?: string;
  face_down: boolean;
  guid: string;
  hand_owner?: string;
  held_by?: string;
  interactable: boolean;
  locked: boolean;
  name?: string;
  position: Vec3;
  quantity: number;
  redacted?: "face_down" | "tooltip_disabled";
  resting: boolean;
  rotation: Vec3;
  rotation_value?: number | string;
  scale: Vec3;
  smooth_moving: boolean;
  state_id?: number;
  tags?: string[];
  type: string;
  value?: number | string;
  zone_guids: string[];
}

export interface GameState {
  captured_at: string;
  limit: number;
  objects: ObjectSummary[];
  offset: number;
  players: PlayerSummary[];
  schema_version: 1;
  skipped_objects: number;
  total_matched: number;
  total_visible: number;
  truncated: boolean;
  view: string;
}

export interface GameStateQuery {
  limit: number;
  nameContains?: string;
  offset: number;
  tags?: string[];
  types?: string[];
}

export interface ObjectLookup {
  available: boolean;
  object?: ObjectSummary;
}

export interface ObjectButtonSummary {
  enabled: boolean;
  index: number;
  label: string;
  tooltip: string;
}

export interface ObjectButtonsLookup {
  available: boolean;
  buttons?: ObjectButtonSummary[];
  guid?: string;
  name?: string;
  redacted?: boolean;
}

export interface MotionState {
  exists: boolean;
  held: boolean;
  resting: boolean;
  smooth_moving: boolean;
}

export function buildGameStateLua(query: GameStateQuery, view: ViewMode): string {
  const args = {
    limit: query.limit,
    mode: "state",
    detail: false,
    name_contains: query.nameContains ?? "",
    offset: query.offset,
    tags: query.tags ?? [],
    types: query.types ?? [],
    ...viewArgs(view),
  };

  return `${COMMON_INSPECTION_LUA}\nlocal __args = ${luaJson(args)}\nreturn __tts_mcp_get_state(__args)`;
}

export function buildGetObjectLua(guid: string, view: ViewMode): string {
  const args = {
    guid,
    mode: "object",
    detail: true,
    ...viewArgs(view),
  };

  return `${COMMON_INSPECTION_LUA}\nlocal __args = ${luaJson(args)}\nreturn __tts_mcp_get_object(__args)`;
}

export function buildGetObjectButtonsLua(guid: string, view: ViewMode): string {
  const args = {
    guid,
    mode: "buttons",
    detail: false,
    ...viewArgs(view),
  };

  return `${COMMON_INSPECTION_LUA}\nlocal __args = ${luaJson(args)}\nreturn __tts_mcp_get_object_buttons(__args)`;
}

export function buildMotionStateLua(guid: string): string {
  return `
local __args = ${luaJson({ guid })}
local __object = getObjectFromGUID(__args.guid)
if not __object or __object.isDestroyed() then
  return { exists = false, resting = true, smooth_moving = false, held = false }
end

return {
  exists = true,
  resting = __object.resting == true,
  smooth_moving = __object.isSmoothMoving(),
  held = __object.held_by_color ~= nil and __object.held_by_color ~= ""
}
`.trim();
}

function viewArgs(view: ViewMode): Record<string, string> {
  if (view.kind === "player") {
    return { view_kind: "player", viewer_color: view.color };
  }
  return { view_kind: view.kind, viewer_color: "" };
}

const COMMON_INSPECTION_LUA = `
local function __tts_mcp_vec3(value)
  return { x = value.x, y = value.y, z = value.z }
end

local function __tts_mcp_truncate(value, maximum)
  value = tostring(value or "")
  if string.len(value) <= maximum then
    return value
  end

  -- TTS strings are UTF-8, while Lua's string.sub works in bytes. Avoid
  -- cutting through the final multibyte code point before JSON encoding.
  local truncated = string.sub(value, 1, maximum)
  local sequence_start = string.len(truncated)
  while sequence_start > 0 do
    local byte = string.byte(truncated, sequence_start)
    if byte < 128 or byte >= 192 then
      break
    end
    sequence_start = sequence_start - 1
  end

  if sequence_start > 0 then
    local leading_byte = string.byte(truncated, sequence_start)
    local expected_bytes = 1
    if leading_byte >= 240 then
      expected_bytes = 4
    elseif leading_byte >= 224 then
      expected_bytes = 3
    elseif leading_byte >= 192 then
      expected_bytes = 2
    end

    local available_bytes = string.len(truncated) - sequence_start + 1
    if available_bytes < expected_bytes then
      truncated = string.sub(truncated, 1, sequence_start - 1)
    end
  end

  return truncated .. "…"
end

local function __tts_mcp_string_list(values, maximum_count, maximum_length)
  local result = {}
  for _, value in ipairs(values or {}) do
    if #result >= maximum_count then
      break
    end
    table.insert(result, __tts_mcp_truncate(value, maximum_length))
  end
  table.sort(result)
  return result
end

local function __tts_mcp_player_context(args)
  local hand_owner_by_guid = {}
  local hand_count_by_color = {}
  local players = {}

  for _, color in ipairs(Player.getColors()) do
    -- Grey is the spectator color and is listed by getColors(), but it has no
    -- Player userdata and cannot be indexed through Player["Grey"].
    if color ~= "Grey" then
      local player = Player[color]
      local object_count = 0
      for hand_index = 1, player.getHandCount() do
        local hand_objects = player.getHandObjects(hand_index)
        object_count = object_count + #hand_objects
        for _, object in ipairs(hand_objects) do
          hand_owner_by_guid[object.getGUID()] = color
        end
      end
      hand_count_by_color[color] = object_count
    end
  end

  for _, player in ipairs(Player.getPlayers()) do
    table.insert(players, {
      color = player.color,
      seated = player.seated == true,
      hand_count = hand_count_by_color[player.color] or 0
    })
  end

  table.sort(players, function(left, right) return left.color < right.color end)
  return hand_owner_by_guid, players
end

local function __tts_mcp_zone_context(object)
  local zone_guids = {}
  local in_secret_zone = false

  for _, zone in ipairs(object.getZones()) do
    if #zone_guids < 32 then
      table.insert(zone_guids, zone.getGUID())
    end
    local zone_type = tostring(zone.type or "")
    if zone_type == "Hidden" or zone_type == "Fog" or zone_type == "FogOfWar" then
      in_secret_zone = true
    end
  end

  table.sort(zone_guids)
  return zone_guids, in_secret_zone
end

local function __tts_mcp_can_see_hand(args, hand_owner)
  if not hand_owner then
    return true
  end
  if args.view_kind == "omniscient" then
    return true
  end
  if args.view_kind ~= "player" then
    return false
  end

  local hiding = Hands.hiding or 1
  if hiding == 3 then
    return true
  end
  if hiding == 2 then
    return args.viewer_color ~= hand_owner
  end
  return args.viewer_color == hand_owner
end

local function __tts_mcp_inspect_object(object, args, hand_owner_by_guid)
  local guid = object.getGUID()
  local hand_owner = hand_owner_by_guid[guid]
  if not __tts_mcp_can_see_hand(args, hand_owner) then
    return nil, "private"
  end

  local zone_guids, in_secret_zone = __tts_mcp_zone_context(object)
  if in_secret_zone and args.view_kind ~= "omniscient" then
    return nil, "private"
  end

  local object_type = tostring(object.type or "Unknown")
  local face_down = object.is_face_down == true
  local visible_hand = hand_owner ~= nil
  local hide_when_face_down = object.hide_when_face_down == true
  local tooltip_disabled = object.tooltip == false
  local redact_identity =
    args.view_kind ~= "omniscient" and
    not visible_hand and
    ((face_down and hide_when_face_down) or tooltip_disabled)

  local redaction_reason = nil
  if redact_identity then
    if face_down and hide_when_face_down then
      redaction_reason = "face_down"
    else
      redaction_reason = "tooltip_disabled"
    end
  end

  local summary = {
    guid = guid,
    type = object_type,
    position = __tts_mcp_vec3(object.getPosition()),
    rotation = __tts_mcp_vec3(object.getRotation()),
    scale = __tts_mcp_vec3(object.getScale()),
    face_down = face_down,
    locked = object.getLock(),
    resting = object.resting == true,
    smooth_moving = object.isSmoothMoving(),
    interactable = object.interactable == true,
    quantity = object.getQuantity(),
    zone_guids = zone_guids
  }

  if hand_owner then
    summary.hand_owner = hand_owner
  end
  if object.held_by_color and object.held_by_color ~= "" then
    summary.held_by = object.held_by_color
  end

  if redact_identity then
    summary.redacted = redaction_reason
  else
    summary.name = __tts_mcp_truncate(object.getName(), 200)
    summary.state_id = object.getStateId()
    summary.tags = __tts_mcp_string_list(object.getTags(), 20, 64)

    if args.detail then
      summary.description = __tts_mcp_truncate(object.getDescription(), 1000)
      local value = object.getValue()
      if type(value) == "number" then
        summary.value = value
      elseif type(value) == "string" then
        summary.value = __tts_mcp_truncate(value, 200)
      end
    end

    -- Some TTS object types throw a native NullReferenceException instead of
    -- returning nil from getRotationValue(). Dice and Coin are the safe,
    -- gameplay-relevant types for this generic bridge.
    if object_type == "Dice" or object_type == "Coin" then
      local rotation_value = object.getRotationValue()
      if type(rotation_value) == "number" then
        summary.rotation_value = rotation_value
      elseif type(rotation_value) == "string" and string.sub(rotation_value, 1, 1) ~= "#" then
        summary.rotation_value = __tts_mcp_truncate(rotation_value, 100)
      end
    end
  end

  return summary, nil
end

local function __tts_mcp_contains(values, expected)
  if #values == 0 then
    return true
  end
  for _, value in ipairs(values) do
    if string.lower(tostring(value)) == string.lower(tostring(expected)) then
      return true
    end
  end
  return false
end

local function __tts_mcp_has_all_tags(actual, expected)
  if #expected == 0 then
    return true
  end
  local present = {}
  for _, tag in ipairs(actual or {}) do
    present[string.lower(tag)] = true
  end
  for _, tag in ipairs(expected) do
    if not present[string.lower(tag)] then
      return false
    end
  end
  return true
end

local function __tts_mcp_matches(summary, args)
  if not __tts_mcp_contains(args.types, summary.type) then
    return false
  end
  if not __tts_mcp_has_all_tags(summary.tags, args.tags) then
    return false
  end
  if args.name_contains ~= "" then
    if not summary.name then
      return false
    end
    if not string.find(string.lower(summary.name), string.lower(args.name_contains), 1, true) then
      return false
    end
  end
  return true
end

local function __tts_mcp_get_state(args)
  local hand_owner_by_guid, players = __tts_mcp_player_context(args)
  local visible = {}
  local skipped = 0

  for _, object in ipairs(getObjects()) do
    local ok, summary, reason = pcall(__tts_mcp_inspect_object, object, args, hand_owner_by_guid)
    if not ok then
      skipped = skipped + 1
    elseif not summary then
      if reason ~= "private" then
        skipped = skipped + 1
      end
    else
      table.insert(visible, summary)
    end
  end

  table.sort(visible, function(left, right) return left.guid < right.guid end)

  local matched = {}
  for _, summary in ipairs(visible) do
    if __tts_mcp_matches(summary, args) then
      table.insert(matched, summary)
    end
  end

  local page = {}
  local first = args.offset + 1
  local last = math.min(#matched, args.offset + args.limit)
  for index = first, last do
    table.insert(page, matched[index])
  end

  return {
    schema_version = 1,
    players = players,
    objects = page,
    total_visible = #visible,
    total_matched = #matched,
    skipped_objects = skipped,
    offset = args.offset,
    limit = args.limit,
    truncated = last < #matched
  }
end

local function __tts_mcp_get_object(args)
  local object = getObjectFromGUID(args.guid)
  if not object or object.isDestroyed() then
    return { available = false }
  end

  local hand_owner_by_guid = __tts_mcp_player_context(args)
  local ok, summary = pcall(__tts_mcp_inspect_object, object, args, hand_owner_by_guid)
  if not ok or not summary then
    return { available = false }
  end

  return { available = true, object = summary }
end

local function __tts_mcp_get_object_buttons(args)
  local object = getObjectFromGUID(args.guid)
  if not object or object.isDestroyed() then
    return { available = false }
  end

  local hand_owner_by_guid = __tts_mcp_player_context(args)
  local ok, summary = pcall(__tts_mcp_inspect_object, object, args, hand_owner_by_guid)
  if not ok or not summary then
    return { available = false }
  end

  local result = {
    available = true,
    guid = args.guid,
    buttons = {}
  }
  if summary.name then
    result.name = summary.name
  end
  if summary.redacted then
    result.redacted = true
    return result
  end

  for _, button in ipairs(object.getButtons() or {}) do
    if #result.buttons >= 64 then
      break
    end
    local click_function = tostring(button.click_function or "")
    table.insert(result.buttons, {
      index = button.index,
      label = __tts_mcp_truncate(button.label, 200),
      tooltip = __tts_mcp_truncate(button.tooltip, 500),
      enabled = click_function ~= "" and click_function ~= "none"
    })
  end

  table.sort(result.buttons, function(left, right) return left.index < right.index end)
  return result
end
`.trim();
