import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadServerConfig } from "../src/config/loadConfig.js";
import type { AppError } from "../src/core/errors.js";

async function writeTempConfig(lines: string[]): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "eos-mcp-config-test-"));
  const filePath = path.join(dir, "config.yml");
  await fs.writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
  return filePath;
}

describe("loadServerConfig", () => {
  it("uses read-operation defaults", async () => {
    const config = await loadServerConfig({ command: "serve" });

    expect(config.readTimeoutMs).toBe(10_000);
    expect(config.maxLoggingMessagesPerRequest).toBe(1000);
  });

  it("serves over stdio unless http is configured, then on loopback by default", async () => {
    const configPath = await writeTempConfig(["http:", "  port: 8003"]);

    expect((await loadServerConfig({ command: "serve" })).http).toBeUndefined();
    expect((await loadServerConfig({ command: "serve", configPath })).http).toStrictEqual({ host: "127.0.0.1", port: 8003 });
  });

  it.each(["{}", "{ port: 0 }", "{ port: 65536 }", "{ port: 8003, token: secret }"])("rejects http settings %s", async (http) => {
    const configPath = await writeTempConfig([`http: ${http}`]);

    await expect(loadServerConfig({ command: "serve", configPath })).rejects.toMatchObject({ code: "config_schema_invalid" });
  });

  it("requests the latest eAPI output version by default", async () => {
    const config = await loadServerConfig({ command: "serve" });

    expect(config.eapiVersion).toBe("latest");
  });

  it("allows pinning the eAPI output version to 1", async () => {
    const configPath = await writeTempConfig(["eapiVersion: 1"]);

    const config = await loadServerConfig({ command: "serve", configPath });

    expect(config.eapiVersion).toBe(1);
  });

  it.each(["eapiVersion: 2", 'eapiVersion: "1"'])("rejects unsupported eAPI output version (%s)", async (configLine) => {
    const configPath = await writeTempConfig([configLine]);

    await expect(loadServerConfig({ command: "serve", configPath })).rejects.toMatchObject({
      code: "config_schema_invalid"
    } satisfies Partial<AppError>);
  });

  it("loads the logging message-count limit from config", async () => {
    const configPath = await writeTempConfig(["maxLoggingMessagesPerRequest: 250"]);

    const config = await loadServerConfig({ command: "serve", configPath });

    expect(config.maxLoggingMessagesPerRequest).toBe(250);
  });

  it("rejects logging message-count limits beyond EOS command bounds", async () => {
    const configPath = await writeTempConfig(["maxLoggingMessagesPerRequest: 10000"]);

    await expect(loadServerConfig({ command: "serve", configPath })).rejects.toMatchObject({
      code: "config_schema_invalid"
    } satisfies Partial<AppError>);
  });

  it.each(["readTimeoutMs", "overallOperationTimeoutMs"])("rejects %s beyond the longest Node timer", async (setting) => {
    const accepted = await writeTempConfig([`${setting}: 2147483647`]);
    const rejected = await writeTempConfig([`${setting}: 2147483648`]);

    await expect(loadServerConfig({ command: "serve", configPath: accepted })).resolves.toMatchObject({ [setting]: 2_147_483_647 });
    await expect(loadServerConfig({ command: "serve", configPath: rejected })).rejects.toMatchObject({ code: "config_schema_invalid" });
  });

  it("defaults privileged show commands to the built-in list", async () => {
    const configPath = await writeTempConfig(["readTimeoutMs: 5000"]);

    const config = await loadServerConfig({ command: "serve", configPath });

    expect(config.privilegedShowCommands).toStrictEqual(["show event-monitor"]);
  });

  it("preserves an explicit empty privileged show command list", async () => {
    const configPath = await writeTempConfig(["privilegedShowCommands: []"]);

    const config = await loadServerConfig({ command: "serve", configPath });

    expect(config.privilegedShowCommands).toStrictEqual([]);
  });

  it("accepts a built-in privileged show command", async () => {
    const configPath = await writeTempConfig(["privilegedShowCommands:", "  - show event-monitor"]);

    const config = await loadServerConfig({ command: "serve", configPath });

    expect(config.privilegedShowCommands).toStrictEqual(["show event-monitor"]);
  });

  it.each([
    ["a command outside the built-in list", ["privilegedShowCommands:", "  - show running-config"]],
    ["duplicate entries", ["privilegedShowCommands:", "  - show event-monitor", "  - show event-monitor"]]
  ])("rejects privileged show commands with %s", async (_label, configLines) => {
    const configPath = await writeTempConfig(configLines);

    await expect(loadServerConfig({ command: "serve", configPath })).rejects.toMatchObject({
      code: "config_schema_invalid"
    } satisfies Partial<AppError>);
  });

  it("rejects unknown config keys", async () => {
    const configPath = await writeTempConfig(["unknownKey: true"]);

    await expect(loadServerConfig({ command: "serve", configPath })).rejects.toMatchObject({
      code: "config_schema_invalid"
    } satisfies Partial<AppError>);
  });

  it.each(["ansible_user: admin", "mcpValidateCert: true", "port: 8443"])("rejects an unknown defaultConnection key (%s)", async (line) => {
    const configPath = await writeTempConfig(["defaultConnection:", "  ansibleUser: admin", `  ${line}`]);

    await expect(loadServerConfig({ command: "serve", configPath })).rejects.toMatchObject({
      code: "config_schema_invalid",
      message: `Invalid server config: defaultConnection: Unrecognized key: "${line.split(":")[0]}"`
    } satisfies Partial<AppError>);
  });

  it("accepts every documented defaultConnection key", async () => {
    const configPath = await writeTempConfig([
      "defaultConnection:", "  ansibleUser: admin", "  ansibleHttpapiPort: 8443", "  mcpValidateCerts: false", "  mcpPasswordEnv: EOS_MCP_PASSWORD"
    ]);

    const config = await loadServerConfig({ command: "serve", configPath });

    expect(config.defaultConnection).toStrictEqual({
      ansibleUser: "admin", ansibleHttpapiPort: 8443, mcpValidateCerts: false, mcpPasswordEnv: "EOS_MCP_PASSWORD"
    });
  });
});
