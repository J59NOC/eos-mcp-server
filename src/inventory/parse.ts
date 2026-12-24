import fs from "node:fs/promises";
import { parseDocument } from "yaml";
import type { InventoryValidationError } from "./types.js";

/**
 * The parser stops at 100 uses of one anchor by default, which a real inventory can exceed with one alias per host.
 * This still stops nested aliases that expand exponentially.
 */
const MAX_ALIAS_COUNT = 1_000_000;

export interface ParsedInventoryDocumentResult {
  rootValue?: unknown;
  errors: InventoryValidationError[];
}

export async function parseInventoryDocument(inventoryPath: string): Promise<ParsedInventoryDocumentResult> {
  try {
    const text = await fs.readFile(inventoryPath, "utf8");
    const doc = parseDocument(text, { uniqueKeys: true, merge: true, prettyErrors: true });

    if (doc.errors.length > 0) {
      return {
        errors: doc.errors.map((error) => ({
          code: "inventory_yaml_invalid",
          message: `Invalid inventory YAML: ${error.message}`
        }))
      };
    }

    return {
      rootValue: doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT }),
      errors: []
    };
  } catch (error) {
    return {
      errors: [
        {
          code: "inventory_validation_failed",
          message: error instanceof Error ? error.message : String(error)
        }
      ]
    };
  }
}
