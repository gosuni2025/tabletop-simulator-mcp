export interface GetLuaScriptsMessage {
  messageID: 0;
}

export interface SaveAndPlayMessage {
  messageID: 1;
  scriptStates: Array<{
    guid: string;
    name?: string;
    script?: string;
    ui?: string;
  }>;
}

export interface CustomOutboundMessage {
  messageID: 2;
  customMessage: Record<string, unknown>;
}

export interface ExecuteLuaMessage {
  messageID: 3;
  guid: string;
  returnID: number;
  script: string;
}

export type OutboundMessage =
  GetLuaScriptsMessage | SaveAndPlayMessage | CustomOutboundMessage | ExecuteLuaMessage;

export interface NewObjectMessage {
  messageID: 0;
  scriptStates: unknown[];
}

export interface NewGameMessage {
  messageID: 1;
  scriptStates: unknown[];
  savePath?: string;
}

export interface PrintMessage {
  messageID: 2;
  message: string;
}

export interface ErrorMessage {
  messageID: 3;
  error: string;
  errorMessagePrefix?: string;
  guid?: string;
}

export interface CustomInboundMessage {
  messageID: 4;
  customMessage: unknown;
}

export interface ReturnMessage {
  messageID: 5;
  returnValue?: unknown;
  returnID?: number;
}

export interface GameSavedMessage {
  messageID: 6;
  savePath?: string;
}

export interface ObjectCreatedMessage {
  messageID: 7;
  guid: string;
}

export type InboundMessage =
  | NewObjectMessage
  | NewGameMessage
  | PrintMessage
  | ErrorMessage
  | CustomInboundMessage
  | ReturnMessage
  | GameSavedMessage
  | ObjectCreatedMessage;

export interface TtsMcpEnvelope<T = unknown> {
  error?: string;
  has_value: boolean;
  ok: boolean;
  protocol: "tabletop-simulator-mcp";
  request_id: string;
  value?: T;
  version: 1;
}

export function isInboundMessage(value: unknown): value is InboundMessage {
  if (typeof value !== "object" || value === null || !("messageID" in value)) {
    return false;
  }

  const messageID = (value as { messageID?: unknown }).messageID;
  return Number.isInteger(messageID) && Number(messageID) >= 0 && Number(messageID) <= 7;
}
