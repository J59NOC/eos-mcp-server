import fs from "node:fs/promises";
import { isAlias, LineCounter, parseDocument, visit } from "yaml";
import type { Document, Scalar } from "yaml";
import { UnresolvedYamlTag } from "../utils/value.js";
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

    const unresolvedAliases = findUnresolvedAliases(doc);
    if (unresolvedAliases.length > 0) {
      return { errors: unresolvedAliases.map((offset) => yamlError(offset, "alias without an earlier anchor")) };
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

function isTagResolved(doc: Document.Parsed, node: Scalar): boolean {
  // `!` asks for a plain string. `!unsafe` turns off Ansible templating, which this server never does.
  return node.tag === "!" || node.tag === "!unsafe" || doc.schema.tags.some(({ tag }) => tag === node.tag);
}

/** Offsets of the aliases for which `doc.toJS()` would throw an error that quotes them. */
function findUnresolvedAliases(doc: Document.Parsed): number[] {
  const anchors = new Set<string>();
  const offsets: number[] = [];
  visit(doc, {
    Node(_key, node) {
      if (!isAlias(node)) {
        if (node.anchor !== undefined) {
          anchors.add(node.anchor);
        }
      } else if (!anchors.has(node.source)) {
        offsets.push(node.range?.[0] ?? 0);
      }
    }
  });
  return offsets;
}
