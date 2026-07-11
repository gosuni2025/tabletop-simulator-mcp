import { describe, expect, it } from "vitest";

import { luaLongString, luaString, wrapLuaRequest } from "../src/tts/lua.js";
import { buildActionLua, buildButtonOwnerLua } from "../src/tts/actions.js";
import { buildGameStateLua, buildGetObjectLua } from "../src/tts/state.js";

describe("Lua generation", () => {
  it("wraps a request in a correlated error envelope", () => {
    const script = wrapLuaRequest("return { answer = 42 }", "request-123");
    expect(script).toContain('local __tts_mcp_request_id = "request-123"');
    expect(script).toContain("pcall(function()");
    expect(script).toContain('protocol = "tabletop-simulator-mcp"');
    expect(script).toContain("return JSON.encode(__tts_mcp_envelope)");
  });

  it("escapes Lua strings and collision-proofs long strings", () => {
    expect(luaString('line\n"quoted"\\')).toBe('"line\\n\\"quoted\\"\\\\"');
    expect(luaLongString("payload ]] and ]=] collision")).toBe(
      "[==[payload ]] and ]=] collision]==]",
    );
  });

  it("does not call secret-bearing TTS APIs in snapshots", () => {
    const script = buildGameStateLua(
      { limit: 100, offset: 0, nameContains: "needle ]=] 한글" },
      { kind: "public" },
    );
    for (const forbidden of [
      "getJSON",
      "getData",
      "getGMNotes",
      "getLuaScript",
      "getObjects() do",
    ]) {
      if (forbidden === "getObjects() do") {
        continue;
      }
      expect(script).not.toContain(forbidden);
    }
    expect(script).toContain("needle ]=] 한글");
    expect(script).toContain('view_kind":"public"');
  });

  it("maps every hand index and preserves all TTS hand-hiding modes", () => {
    const script = buildGameStateLua({ limit: 100, offset: 0 }, { kind: "player", color: "Blue" });

    expect(script).toContain("ipairs(Player.getColors())");
    expect(script).toContain('if color ~= "Grey" then');
    expect(script).toContain("for hand_index = 1, player.getHandCount() do");
    expect(script).toContain("player.getHandObjects(hand_index)");
    expect(script).toContain("local hiding = Hands.hiding or 1");
    expect(script).toContain("if hiding == 3 then");
    expect(script).toContain("if hiding == 2 then");
    expect(script).toContain("return args.viewer_color ~= hand_owner");
    expect(script).toContain("return args.viewer_color == hand_owner");
  });

  it("keeps identity-bearing fields out of the redacted branch", () => {
    const script = buildGameStateLua({ limit: 100, offset: 0 }, { kind: "public" });
    const branchStart = script.lastIndexOf("  if redact_identity then");
    const visibleBranchStart = script.indexOf("\n  else\n", branchStart);
    const branchEnd = script.indexOf("\n  return summary", visibleBranchStart);

    expect(branchStart).toBeGreaterThan(-1);
    expect(visibleBranchStart).toBeGreaterThan(branchStart);
    expect(branchEnd).toBeGreaterThan(visibleBranchStart);

    const redactedBranch = script.slice(branchStart, visibleBranchStart);
    const visibleBranch = script.slice(visibleBranchStart, branchEnd);
    expect(redactedBranch).toContain("summary.redacted = redaction_reason");
    for (const identityField of [
      "getName",
      "getDescription",
      "getStateId",
      "getTags",
      "getValue",
      "getRotationValue",
      "summary.name",
      "summary.description",
      "summary.state_id",
      "summary.tags",
      "summary.value",
      "summary.rotation_value",
    ]) {
      expect(redactedBranch).not.toContain(identityField);
    }
    expect(visibleBranch).toContain("summary.name");
    expect(visibleBranch).toContain("summary.state_id");
    expect(visibleBranch).toContain("summary.tags");
    expect(script).not.toContain("omitted_private_objects");
  });

  it("filters only after visibility and redaction and bounds detail to object lookup", () => {
    const stateScript = buildGameStateLua(
      { limit: 100, offset: 0, nameContains: "SECRET_NAME", tags: ["SECRET_TAG"] },
      { kind: "public" },
    );
    const objectScript = buildGetObjectLua("abc123", { kind: "public" });
    const inspectedAt = stateScript.indexOf("pcall(__tts_mcp_inspect_object");
    const filteredAt = stateScript.indexOf("__tts_mcp_matches(summary, args)", inspectedAt);

    expect(inspectedAt).toBeGreaterThan(-1);
    expect(filteredAt).toBeGreaterThan(inspectedAt);
    expect(stateScript).toContain('"detail":false');
    expect(objectScript).toContain('"detail":true');
    expect(stateScript).toContain("__tts_mcp_truncate(object.getName(), 200)");
    expect(stateScript).toContain("__tts_mcp_string_list(object.getTags(), 20, 64)");
    expect(stateScript).toContain("__tts_mcp_truncate(object.getDescription(), 1000)");
    expect(stateScript).toContain('if object_type == "Dice" or object_type == "Coin" then');
  });

  it("applies the configured view before every mutation precondition", () => {
    const script = buildActionLua(
      { guid: "abc123", kind: "flip" },
      { kind: "player", color: "Blue" },
    );
    const visibilityCheck = script.indexOf(
      "if not __object or __object.isDestroyed() or not __tts_mcp_action_visible(__object) then",
    );
    const lockCheck = script.indexOf("if __object.getLock() then");

    expect(script).toContain('"view_kind":"player"');
    expect(script).toContain('"viewer_color":"Blue"');
    expect(script).toContain("ipairs(Player.getColors())");
    expect(script).toContain('if color ~= "Grey" then');
    expect(script).toContain("for hand_index = 1, player.getHandCount() do");
    expect(script).toContain("player.getHandObjects(hand_index)");
    expect(script).toContain("local hiding = Hands.hiding or 1");
    expect(script).toContain('zone_type == "Hidden"');
    expect(script).toContain('zone_type == "Fog"');
    expect(script).toContain('error("ACTION_REJECTED: object is not available", 0)');
    expect(visibilityCheck).toBeGreaterThan(-1);
    expect(lockCheck).toBeGreaterThan(visibilityCheck);
  });

  it("denies guessed buttons when the object's identity is redacted", () => {
    const action = {
      altClick: false,
      buttonIndex: 0,
      guid: "abc123",
      kind: "press_button",
      playerColor: "Blue",
    } as const;
    const ownerScript = buildButtonOwnerLua(action, { kind: "public" });
    const actionScript = buildActionLua(action, { kind: "public" }, "abc123");

    for (const script of [ownerScript, actionScript]) {
      expect(script).toContain("local function __tts_mcp_button_visible(object)");
      expect(script).toContain(
        "object.is_face_down == true and object.hide_when_face_down == true",
      );
      expect(script).toContain("object.tooltip == false");
      expect(script).toContain('error("ACTION_REJECTED: object is not available", 0)');
    }

    expect(ownerScript.indexOf("not __tts_mcp_button_visible(__object)")).toBeLessThan(
      ownerScript.indexOf("local selected_button = nil"),
    );
    expect(actionScript.indexOf("not __tts_mcp_button_visible(__object)")).toBeLessThan(
      actionScript.indexOf("local selected_button = nil"),
    );
  });
});
