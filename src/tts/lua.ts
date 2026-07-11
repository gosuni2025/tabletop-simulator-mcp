export function wrapLuaRequest(body: string, requestId: string): string {
  const encodedRequestId = luaString(requestId);

  return `
local __tts_mcp_request_id = ${encodedRequestId}
local __tts_mcp_ok, __tts_mcp_value = pcall(function()
${indent(body.trim(), 2)}
end)

local __tts_mcp_envelope = {
  protocol = "tabletop-simulator-mcp",
  version = 1,
  request_id = __tts_mcp_request_id,
  ok = __tts_mcp_ok,
  has_value = __tts_mcp_value ~= nil
}

if __tts_mcp_ok then
  __tts_mcp_envelope.value = __tts_mcp_value
else
  __tts_mcp_envelope.error = tostring(__tts_mcp_value)
end

local __tts_mcp_encoded_ok, __tts_mcp_encoded = pcall(function()
  return JSON.encode(__tts_mcp_envelope)
end)

if __tts_mcp_encoded_ok then
  return __tts_mcp_encoded
end

return JSON.encode({
  protocol = "tabletop-simulator-mcp",
  version = 1,
  request_id = __tts_mcp_request_id,
  ok = false,
  has_value = false,
  error = "Could not JSON encode Lua result: " .. tostring(__tts_mcp_encoded)
})
`.trim();
}

export function luaString(value: string): string {
  let result = '"';

  for (const character of value) {
    const code = character.charCodeAt(0);
    if (character === "\\") {
      result += "\\\\";
    } else if (character === '"') {
      result += '\\"';
    } else if (character === "\n") {
      result += "\\n";
    } else if (character === "\r") {
      result += "\\r";
    } else if (character === "\t") {
      result += "\\t";
    } else if (code < 32 || code === 127) {
      result += `\\${code.toString(10).padStart(3, "0")}`;
    } else {
      result += character;
    }
  }

  return `${result}"`;
}

export function luaBoolean(value: boolean): string {
  return value ? "true" : "false";
}

export function luaNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Cannot encode non-finite number ${String(value)} as Lua.`);
  }
  return String(value);
}

export function luaJson(value: unknown): string {
  return `JSON.decode(${luaLongString(JSON.stringify(value))})`;
}

export function luaLongString(value: string): string {
  let equals = "";
  while (value.includes(`]${equals}]`)) {
    equals += "=";
  }
  return `[${equals}[${value}]${equals}]`;
}

function indent(value: string, spaces: number): string {
  const prefix = " ".repeat(spaces);
  return value
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}
