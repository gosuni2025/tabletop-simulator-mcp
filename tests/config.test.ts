import { describe, expect, it } from "vitest";

import { loadConfig, parseView } from "../src/config.js";

describe("configuration", () => {
  it("uses safe defaults", () => {
    const config = loadConfig([], {});
    expect(config).toMatchObject({
      allowWrite: false,
      commandPort: 39_999,
      eventPort: 39_998,
      requestTimeoutMs: 5_000,
      view: { kind: "public" },
    });
  });

  it("parses player view and explicit write access", () => {
    const config = loadConfig(["--view", "player:Blue", "--allow-write"], {});
    expect(config.allowWrite).toBe(true);
    expect(config.view).toEqual({ kind: "player", color: "Blue" });
  });

  it("rejects an invalid player color", () => {
    expect(() => parseView("player:Invisible")).toThrow(/Invalid view/);
  });
});
