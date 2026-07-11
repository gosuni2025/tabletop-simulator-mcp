import { describe, expect, it } from "vitest";

import { TtsProtocolError } from "../src/tts/errors.js";
import { extractJsonValues, JsonValueStreamDecoder } from "../src/tts/json-stream.js";

describe("extractJsonValues", () => {
  it("extracts fragmented JSON only when complete", () => {
    expect(extractJsonValues('{"messageID":5')).toEqual({
      rest: '{"messageID":5',
      values: [],
    });

    expect(extractJsonValues('{"messageID":5}')).toEqual({
      rest: "",
      values: ['{"messageID":5}'],
    });
  });

  it("extracts concatenated values and ignores braces in strings", () => {
    const input = '{"value":"{} [x] \\"quoted\\""}{"messageID":7,"guid":"abc123"}';
    const result = extractJsonValues(input);
    expect(result.rest).toBe("");
    expect(result.values).toHaveLength(2);
    expect(JSON.parse(result.values[0] ?? "")).toEqual({ value: '{} [x] "quoted"' });
  });

  it("rejects non-JSON prefixes", () => {
    expect(() => extractJsonValues("oops{}")).toThrowError(TtsProtocolError);
  });

  it("keeps scanner state across one-character chunks", () => {
    const decoder = new JsonValueStreamDecoder();
    const payload = '{"value":"한글 \\u007b } \\\"quoted\\\""}{"messageID":7,"guid":"abc123"}';
    const values = [...payload].flatMap((character) => decoder.push(character));

    expect(values).toHaveLength(2);
    expect(JSON.parse(values[0] ?? "")).toEqual({ value: '한글 { } "quoted"' });
    expect(JSON.parse(values[1] ?? "")).toEqual({ messageID: 7, guid: "abc123" });
    expect(decoder.bufferedByteLength).toBe(0);
    expect(() => decoder.finish()).not.toThrow();
  });

  it("reports incomplete JSON at stream end", () => {
    const decoder = new JsonValueStreamDecoder();
    decoder.push('{"messageID":5');
    expect(() => decoder.finish()).toThrowError(/incomplete JSON/);
  });
});
