import { prettyJson } from "../utils/json.js";

export interface JsonToolResult {
  // The SDK's CallToolResult is an open object, so this one must be too.
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
}

export function buildJsonToolResult(payload: object): JsonToolResult {
  return {
    content: [{ type: "text", text: prettyJson(payload) }],
    structuredContent: { ...payload }
  };
}
