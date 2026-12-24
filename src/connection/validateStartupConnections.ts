import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import { AppError, getErrorCode, toErrorMessage } from "../core/errors.js";
import type { ResolvedServerConfig } from "../config/schema.js";
import type { EapiConnectionConfig } from "../eapi/types.js";
import type { InventoryModel, InventoryValidationError } from "../inventory/types.js";
import { resolveEapiConnection } from "./resolveConnection.js";

export function collectStartupConnectionValidationErrors(
  config: ResolvedServerConfig,
  model: InventoryModel
): InventoryValidationError[] {
  const errors: InventoryValidationError[] = [];
  const usedConnections: EapiConnectionConfig[] = [];

  for (const host of model.hosts) {
    if (!host.eligible) {
      continue;
    }

    try {
      const connection = resolveEapiConnection(config, host);
      if (host.readAllowed) {
        usedConnections.push(connection);
      }
    } catch (error) {
      errors.push({
        code: getErrorCode(error) ?? "startup_connection_invalid",
        message: `${host.inventoryHostname}: ${toErrorMessage(error)}`,
        path: host.inventoryHostname
      });
    }
  }

  if (config.caFile !== undefined && usedConnections.length > 0) {
    const problem = findCaFileProblem(config.caFile, usedConnections.some((connection) => connection.validateCerts));
    if (problem !== undefined) {
      errors.push({ code: "connection_ca_file_invalid", message: problem, path: "caFile" });
    }
  }

  return errors;
}

/** Every request reads the CA file, but only certificate validation needs a certificate in it. */
function findCaFileProblem(caFile: string, certificateNeeded: boolean): string | undefined {
  let pem: string;
  try {
    pem = fs.readFileSync(caFile, "utf8");
  } catch (error) {
    return `caFile cannot be read: ${toErrorMessage(error)}`;
  }

  return certificateNeeded && !startsWithCertificate(pem) ? `caFile ${caFile} has no readable PEM certificate` : undefined;
}

/** Like TLS, reads the first certificate and ignores text before it. */
function startsWithCertificate(pem: string): boolean {
  try {
    return new X509Certificate(pem).raw.length > 0;
  } catch {
    return false;
  }
}

export function validateStartupConnections(config: ResolvedServerConfig, model: InventoryModel): void {
  const errors = collectStartupConnectionValidationErrors(config, model);

  if (errors.length > 0) {
    throw new AppError(
      "startup_connection_validation_failed",
      `Startup connection validation failed: ${errors.map((error) => error.message).join("; ")}`,
      { errors }
    );
  }
}
