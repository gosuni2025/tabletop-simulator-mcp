import {
  TtsConnectionError,
  TtsLuaError,
  TtsProtocolError,
  TtsRequestAbortedError,
  TtsRequestTimeoutError,
} from "../tts/errors.js";

export function toolSuccess<T extends object>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data as Record<string, unknown>,
  };
}

export function toolFailure(error: unknown) {
  const normalized = normalizeToolError(error);
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: normalized }, null, 2) }],
    isError: true,
  };
}

interface NormalizedToolError {
  code: string;
  may_have_executed?: boolean;
  message: string;
  retryable?: boolean;
}

function normalizeToolError(error: unknown): NormalizedToolError {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof TtsConnectionError) {
    return { code: "TTS_UNAVAILABLE", message };
  }
  if (error instanceof TtsRequestTimeoutError) {
    return {
      code: "TTS_TIMEOUT",
      may_have_executed: error.mayHaveExecuted,
      message,
      retryable: error.retryable,
    };
  }
  if (error instanceof TtsRequestAbortedError) {
    return {
      code: "REQUEST_CANCELLED",
      may_have_executed: error.mayHaveExecuted,
      message,
      retryable: error.retryable,
    };
  }
  if (error instanceof TtsProtocolError) {
    return { code: "TTS_PROTOCOL_ERROR", message };
  }
  if (error instanceof TtsLuaError) {
    return {
      code: message.includes("ACTION_REJECTED:") ? "ACTION_REJECTED" : "TTS_LUA_ERROR",
      message,
    };
  }
  if (message.includes("--allow-write")) {
    return { code: "WRITE_DISABLED", message };
  }

  return { code: "INTERNAL_ERROR", message };
}
