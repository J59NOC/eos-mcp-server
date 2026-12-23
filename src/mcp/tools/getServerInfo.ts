import { z } from "zod";
import { buildServerInfo } from "../../serverInfo/buildServerInfo.js";
import type { DiagnosticCapacitySnapshot } from "../../operations/eapiSlots.js";
import type { ServerRuntimeContext } from "../../serverInfo/types.js";
import { buildJsonToolResult } from "../toolResult.js";
import type { JsonToolResult } from "../toolResult.js";

export const getServerInfoInputSchema = z.object({}).strict();

export function buildGetServerInfoToolResult(runtimeContext: ServerRuntimeContext, diagnosticCapacity?: DiagnosticCapacitySnapshot): JsonToolResult {
  const info = buildServerInfo(runtimeContext, diagnosticCapacity);

  return buildJsonToolResult(info);
}
