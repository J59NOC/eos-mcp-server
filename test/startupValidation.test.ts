import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { rootCertificates } from "node:tls";
import { describe, expect, it } from "vitest";
import { collectStartupConnectionValidationErrors, validateStartupConnections } from "../src/connection/validateStartupConnections.js";
import type { InventoryHostModel } from "../src/inventory/types.js";
import { buildConfig, buildInventoryModel } from "./helpers.js";

describe("validateStartupConnections", () => {
  it("rejects EOS-eligible hosts without complete credentials", async () => {
    await expect(validateStartupConnections(buildConfig(), buildInventoryModel())).rejects.toThrow(/leaf1.*username/i);
  });

  it("ignores non-EOS hosts during startup credential validation", async () => {
    await expect(
      validateStartupConnections(
        buildConfig(),
        buildInventoryModel({
          eligible: false,
          readAllowed: false,
          ineligibilityReasons: ["host is not explicitly marked as EOS eligible"]
        })
      )
    ).resolves.toBeUndefined();
  });
});

describe("caFile startup validation", () => {
  const credentials = { ansible_user: "admin", ansible_password: "secret" };
  const certificate = rootCertificates[0] ?? "";

  async function writeCaFile(content: string): Promise<string> {
    const caFile = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "eos-mcp-ca-test-")), "ca.pem");
    await fs.writeFile(caFile, content);
    return caFile;
  }

  async function caErrors(caFile: string, host: Partial<InventoryHostModel> = {}) {
    return collectStartupConnectionValidationErrors(buildConfig({ caFile }), buildInventoryModel({ effectiveVars: credentials, ...host }));
  }

  it.each([
    ["does not exist", "ENOENT", (caFile: string) => `${caFile}.missing`],
    ["is a directory", "EISDIR", (caFile: string) => path.dirname(caFile)]
  ])("rejects a path that %s, even when certificates are not validated", async (_label, reason, toUnreadable) => {
    const unreadable = toUnreadable(await writeCaFile(certificate));
    const expected = [{ code: "connection_ca_file_invalid", message: expect.stringContaining(reason), path: "caFile" }];
    await expect(caErrors(unreadable)).resolves.toStrictEqual(expected);
    await expect(caErrors(unreadable, { effectiveVars: { ...credentials, mcp_validate_certs: false } })).resolves.toStrictEqual(expected);
  });

  it.each([
    ["is empty", ""],
    ["is not PEM", "not a certificate"],
    ["holds only a broken certificate", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n"]
  ])("rejects a file that %s when a host validates certificates", async (_label, content) => {
    const caFile = await writeCaFile(content);
    await expect(caErrors(caFile)).resolves.toStrictEqual([{
      code: "connection_ca_file_invalid", message: `caFile ${caFile} has no readable PEM certificate`, path: "caFile"
    }]);
    await expect(caErrors(caFile, { effectiveVars: { ...credentials, mcp_validate_certs: false } })).resolves.toStrictEqual([]);
  });

  it.each([
    ["one certificate", certificate],
    ["a bundle with comments", `# my bundle\n${rootCertificates.slice(0, 3).join("\n# next\n")}\n`]
  ])("accepts %s", async (_label, content) => {
    await expect(caErrors(await writeCaFile(content))).resolves.toStrictEqual([]);
  });

  it("ignores the file when no host can be contacted", async () => {
    await expect(caErrors("/no/such/ca.pem", { readAllowed: false })).resolves.toStrictEqual([]);
    await expect(caErrors("/no/such/ca.pem", { eligible: false, readAllowed: false })).resolves.toStrictEqual([]);
  });
});
