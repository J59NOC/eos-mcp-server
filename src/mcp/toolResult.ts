import type { AppError } from "../core/errors.js";
import { prettyJson } from "../utils/json.js";

export function buildJsonToolResult<TPayload>(payload: TPayload) {
  return {
    content: [
      {
        type: "text" as const,
        text: prettyJson(payload)
      }
    ],
    structuredContent: payload as unknown as Record<string, unknown>
  };
}

/** A failure of the whole call. `error.details` can hold device data, so only its guidance is passed on. */
export function buildErrorToolResult(error: AppError) {
  const guidance = error.details?.guidance;
  return {
    ...buildJsonToolResult({
      error_code: error.code,
      message: error.message,
      ...(typeof guidance === "string" ? { guidance } : {})
    }),
    isError: true
  };
}
