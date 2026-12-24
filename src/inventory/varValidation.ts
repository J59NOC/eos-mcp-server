import { UnresolvedYamlTag } from "../utils/value.js";
import type { InventoryVars, NormalizedInventory, ValidationContext } from "./internalTypes.js";
import type { InventorySchemaKind } from "./types.js";

const BOOLEAN_VAR_KEYS = new Set([
  "mcp_read_allowed",
  "mcp_diagnostics_allowed",
  "mcp_packet_capture_allowed",
  "mcp_validate_certs",
  "ansible_httpapi_validate_certs"
]);

const NON_EMPTY_STRING_VAR_KEYS = new Set([
  "ansible_host",
  "ansible_user",
  "mcp_user",
  "ansible_network_os",
  "mcp_platform",
  "mcp_password_env",
  "ansible_password"
]);

/** Variables that decide access. Everything else here is needed only to connect to a host. */
const ACCESS_VAR_KEYS = new Set([...BOOLEAN_VAR_KEYS, "ansible_network_os", "mcp_platform"]);

/** Errors end up in logs, so they must not show the value of these. */
const SECRET_VAR_KEYS = new Set(["ansible_password"]);

const POSITIVE_INTEGER_VAR_KEYS = new Set(["ansible_httpapi_port"]);

export function validateKnownInventoryVarTypes(inventory: NormalizedInventory, context: ValidationContext): void {
  validateVarSet(inventory.globalVars, "vars", context, inventory.schemaKind);

  for (const group of inventory.groups.values()) {
    validateVarSet(group.vars, `groups.${group.name}.vars`, context, inventory.schemaKind);
  }

  for (const [hostName, hostVars] of inventory.hosts.entries()) {
    validateVarSet(hostVars, `hosts.${hostName}`, context, inventory.schemaKind);
  }
}

function validateVarSet(
  vars: InventoryVars,
  pathLabel: string,
  context: ValidationContext,
  schemaKind: InventorySchemaKind
): void {
  for (const [key, value] of Object.entries(vars)) {
    const valuePath = `${pathLabel}.${key}`;

    if (key === "mcp_user" && schemaKind === "simplified-yaml") {
      context.errors.push({
        code: "inventory_var_unsupported",
        message: `${valuePath} is supported only in canonical Ansible-style inventories`,
        path: valuePath
      });
      continue;
    }

    // resolveEapiConnection rejects these, and only for hosts and variables the server uses.
    if (value instanceof UnresolvedYamlTag && !ACCESS_VAR_KEYS.has(key)) {
      continue;
    }

    if (BOOLEAN_VAR_KEYS.has(key) && typeof value !== "boolean") {
      addTypeError(context, valuePath, key, value, "a boolean");
      continue;
    }

    if (NON_EMPTY_STRING_VAR_KEYS.has(key) && !isNonEmptyString(value)) {
      addTypeError(context, valuePath, key, value, "a non-empty string");
      continue;
    }

    if (POSITIVE_INTEGER_VAR_KEYS.has(key) && !isPositiveIntegerLike(value)) {
      addTypeError(context, valuePath, key, value, "a positive integer or positive integer string");
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPositiveIntegerLike(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0;
  }

  if (typeof value === "string" && value.length > 0) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0;
  }

  return false;
}

function addTypeError(context: ValidationContext, path: string, key: string, value: unknown, expected: string): void {
  const isHidden = SECRET_VAR_KEYS.has(key) && value !== null && value !== "";
  const shownValue = isHidden ? `<hidden ${typeof value}>` : JSON.stringify(value);
  context.errors.push({
    code: "inventory_var_type_invalid",
    message: `${path} must be ${expected}; got ${key}=${shownValue}`,
    path
  });
}
