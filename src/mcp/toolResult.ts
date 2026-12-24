import { AppError } from "../core/errors.js";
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

/** A failure of the whole call. `error.details` can hold device data, so only its guidance is passed on. */
function buildErrorToolResult(error: AppError): JsonToolResult {
  const guidance = error.details?.["guidance"];
  return {
    ...buildJsonToolResult({
      error_code: error.code,
      message: error.message,
      ...(typeof guidance === "string" ? { guidance } : {})
    }),
    isError: true
  };
}

/** Wraps a tool handler. The SDK keeps only the message of a thrown error, so the code has to be put in the result here. */
export function withErrorResult<Args extends unknown[]>(
  handler: (...args: Args) => JsonToolResult | Promise<JsonToolResult>
): (...args: Args) => Promise<JsonToolResult> {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof AppError) {
        return buildErrorToolResult(error);
      }
      throw error;
    }
  };
}
