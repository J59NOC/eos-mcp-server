import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { rootCertificates } from "node:tls";
import { describe, expect, it } from "vitest";
import { collectStartupConnectionValidationErrors, validateStartupConnections } from "../src/connection/validateStartupConnections.js";
import type { InventoryHostModel } from "../src/inventory/types.js";
import { buildConfig, buildInventoryModel } from "./helpers.js";

describe("validateStartupConnections", () => {
  it("rejects EOS-eligible hosts without complete credentials", () => {
    expect(() => validateStartupConnections(buildConfig(), buildInventoryModel())).toThrow(/leaf1.*username/i);
  });

  it("ignores non-EOS hosts during startup credential validation", () => {
    expect(() =>
      validateStartupConnections(
        buildConfig(),
        buildInventoryModel({
          eligible: false,
          readAllowed: false,
          ineligibilityReasons: ["host is not explicitly marked as EOS eligible"]
        })
      )
    ).not.toThrow();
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

  function caErrors(caFile: string, host: Partial<InventoryHostModel> = {}) {
    return collectStartupConnectionValidationErrors(buildConfig({ caFile }), buildInventoryModel({ effectiveVars: credentials, ...host }));
  }

  it("rejects a missing file and a directory, even when certificates are not validated", async () => {
    const caFile = await writeCaFile(certificate);
    const withoutValidation = { effectiveVars: { ...credentials, mcp_validate_certs: false } };
    for (const [unreadable, reason] of [[`${caFile}.missing`, "ENOENT"], [path.dirname(caFile), "EISDIR"]] as const) {
      const expected = [{ code: "connection_ca_file_invalid", message: expect.stringContaining(reason), path: "caFile" }];
      expect(caErrors(unreadable)).toEqual(expected);
      expect(caErrors(unreadable, withoutValidation)).toEqual(expected);
    }
  });

  it.each([
    ["is empty", ""],
    ["is not PEM", "not a certificate"],
    ["holds only a broken certificate", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n"]
  ])("rejects a file that %s when a host validates certificates", async (_label, content) => {
    const caFile = await writeCaFile(content);
    expect(caErrors(caFile)).toEqual([{
      code: "connection_ca_file_invalid", message: `caFile ${caFile} has no readable PEM certificate`, path: "caFile"
    }]);
    expect(caErrors(caFile, { effectiveVars: { ...credentials, mcp_validate_certs: false } })).toEqual([]);
  });

  it.each([
    ["one certificate", certificate],
    ["a bundle with comments", `# my bundle\n${rootCertificates.slice(0, 3).join("\n# next\n")}\n`]
  ])("accepts %s", async (_label, content) => {
    expect(caErrors(await writeCaFile(content))).toEqual([]);
  });

  it("ignores the file when no host can be contacted", async () => {
    expect(caErrors("/no/such/ca.pem", { readAllowed: false })).toEqual([]);
    expect(caErrors("/no/such/ca.pem", { eligible: false, readAllowed: false })).toEqual([]);
  });
});
