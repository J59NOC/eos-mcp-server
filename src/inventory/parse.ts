import fs from "node:fs/promises";
import { parseDocument, visit } from "yaml";
import type { Document, Scalar } from "yaml";
import { UnresolvedYamlTag } from "../utils/value.js";
import type { InventoryValidationError } from "./types.js";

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

    // The parser only warns about a tag it does not know and keeps the raw text, which is not the value.
    visit(doc, {
      Scalar(key, node) {
        if (key !== "key" && node.tag !== undefined && !isTagResolved(doc, node)) {
          node.value = new UnresolvedYamlTag(node.tag);
        }
      }
    });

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

function isTagResolved(doc: Document.Parsed, node: Scalar): boolean {
  // `!` asks for a plain string. `!unsafe` turns off Ansible templating, which this server never does.
  return node.tag === "!" || node.tag === "!unsafe" || doc.schema.tags.some(({ tag }) => tag === node.tag);
}
