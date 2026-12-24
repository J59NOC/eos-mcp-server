import fs from "node:fs/promises";
import { isAlias, LineCounter, parseDocument, visit, type Alias, type Document } from "yaml";
import type { InventoryValidationError } from "./types.js";

export interface ParsedInventoryDocumentResult {
  rootValue?: unknown;
  errors: InventoryValidationError[];
}

export async function parseInventoryDocument(inventoryPath: string): Promise<ParsedInventoryDocumentResult> {
  try {
    const text = await fs.readFile(inventoryPath, "utf8");
    const lineCounter = new LineCounter();
    const doc = parseDocument(text, { uniqueKeys: true, merge: true, prettyErrors: false, lineCounter });
    // The parser's own messages quote the inventory, which can hold passwords, so report only the position and the code.
    const yamlError = (offset: number, reason: string): InventoryValidationError => {
      const { line, col } = lineCounter.linePos(offset);
      return { code: "inventory_yaml_invalid", message: `Invalid inventory YAML at line ${line}, column ${col}: ${reason}` };
    };

    if (doc.errors.length > 0) {
      return { errors: doc.errors.map((error) => yamlError(error.pos[0], error.code)) };
    }

    const unresolvedAlias = findUnresolvedAlias(doc);
    if (unresolvedAlias) {
      return { errors: [yamlError(unresolvedAlias.range[0], "alias without an earlier anchor")] };
    }

    return {
      rootValue: doc.toJS(),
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

/** Finds the alias for which `doc.toJS()` would throw an error that quotes it. */
function findUnresolvedAlias(doc: Document.Parsed): Alias.Parsed | undefined {
  const anchors = new Set<string>();
  let unresolved: Alias.Parsed | undefined;
  visit(doc, {
    Node(_key, node) {
      if (isAlias(node)) {
        if (!anchors.has(node.source)) {
          unresolved = node as Alias.Parsed;
          return visit.BREAK;
        }
      } else if (node.anchor !== undefined) {
        anchors.add(node.anchor);
      }
      return undefined;
    }
  });
  return unresolved;
}
