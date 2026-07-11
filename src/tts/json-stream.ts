import { TtsProtocolError } from "./errors.js";

export interface ExtractedJson {
  rest: string;
  values: string[];
}

/**
 * Incrementally decode root JSON objects/arrays without rescanning bytes from
 * earlier TCP chunks. TTS does not delimit callback messages.
 */
export class JsonValueStreamDecoder {
  #buffer = "";
  #bufferedByteLength = 0;
  #depth = 0;
  #escaped = false;
  #inString = false;
  #scanIndex = 0;
  #start = -1;

  public get bufferedByteLength(): number {
    return this.#bufferedByteLength;
  }

  public get rest(): string {
    return this.#start === -1 ? "" : this.#buffer.slice(this.#start);
  }

  public push(chunk: string): string[] {
    if (chunk === "") {
      return [];
    }

    this.#buffer += chunk;
    this.#bufferedByteLength += Buffer.byteLength(chunk, "utf8");
    const values: string[] = [];
    let index = this.#scanIndex;

    while (index < this.#buffer.length) {
      const character = this.#buffer[index];
      if (character === undefined) {
        index += 1;
        continue;
      }

      if (this.#start === -1) {
        if (/\s/.test(character)) {
          index += 1;
          continue;
        }

        if (character !== "{" && character !== "[") {
          throw new TtsProtocolError(
            `Unexpected data before JSON value at character ${index}: ${JSON.stringify(character)}`,
          );
        }

        if (index > 0) {
          this.#discardPrefix(index);
          index = 0;
        }
        this.#start = index;
        this.#depth = 1;
        index += 1;
        continue;
      }

      if (this.#inString) {
        if (this.#escaped) {
          this.#escaped = false;
        } else if (character === "\\") {
          this.#escaped = true;
        } else if (character === '"') {
          this.#inString = false;
        }
        index += 1;
        continue;
      }

      if (character === '"') {
        this.#inString = true;
      } else if (character === "{" || character === "[") {
        this.#depth += 1;
      } else if (character === "}" || character === "]") {
        this.#depth -= 1;
        if (this.#depth < 0) {
          throw new TtsProtocolError(`Unbalanced JSON value at character ${index}.`);
        }

        if (this.#depth === 0) {
          const end = index + 1;
          values.push(this.#buffer.slice(this.#start, end));
          this.#discardPrefix(end);
          this.#resetValueState();
          index = 0;
          continue;
        }
      }

      index += 1;
    }

    this.#scanIndex = index;
    if (this.#start === -1) {
      this.#buffer = "";
      this.#bufferedByteLength = 0;
      this.#scanIndex = 0;
    }
    return values;
  }

  public finish(): void {
    if (this.rest.trim() !== "") {
      throw new TtsProtocolError("TTS closed a callback with incomplete JSON.");
    }
  }

  #discardPrefix(length: number): void {
    const discarded = this.#buffer.slice(0, length);
    this.#buffer = this.#buffer.slice(length);
    this.#bufferedByteLength -= Buffer.byteLength(discarded, "utf8");
  }

  #resetValueState(): void {
    this.#depth = 0;
    this.#escaped = false;
    this.#inString = false;
    this.#scanIndex = 0;
    this.#start = -1;
  }
}

/**
 * Extract complete root JSON objects/arrays from a TCP stream. The TTS protocol
 * has no delimiter or length prefix, so a network chunk cannot be treated as a
 * message boundary.
 */
export function extractJsonValues(input: string): ExtractedJson {
  const decoder = new JsonValueStreamDecoder();
  const values = decoder.push(input);
  return { rest: decoder.rest, values };
}
