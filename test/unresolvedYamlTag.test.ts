import { describe, expect, it } from "vitest";
import { loadServerConfig } from "../src/config/loadConfig.js";
import { resolveEapiConnection } from "../src/connection/resolveConnection.js";
import { collectStartupConnectionValidationErrors } from "../src/connection/validateStartupConnections.js";
import { loadInventoryModel, validateInventory } from "../src/inventory/loadInventory.js";
import { buildConfig, writeTempInventory } from "./helpers.js";

const VAULTED = ["!vault |", "  $ANSIBLE_VAULT;1.1;AES256", "  3338"];

function indent(lines: string[], spaces: number): string[] {
  return lines.map((line) => " ".repeat(spaces) + line);
}

/** One EOS host with working connection variables, then `lines` as further host variables. */
function eosHost(lines: string[], base = ["ansible_user: admin", "ansible_password: secret"]): string[] {
  return ["all:", "  hosts:", "    leaf1:", ...indent(["ansible_network_os: eos", ...base, ...lines], 6)];
}

async function startupErrors(lines: string[]) {
  return collectStartupConnectionValidationErrors(buildConfig(), await loadInventoryModel(await writeTempInventory(lines)));
}

describe("YAML tags the server cannot resolve", () => {
  const password = ["ansible_user: admin"];
  it.each([
    ["ansible_password", "!vault", eosHost([`ansible_password: ${VAULTED[0]}`, ...VAULTED.slice(1)], password)],
    ["ansible_password", "!vault", eosHost([`secret: &secret ${VAULTED[0]}`, ...VAULTED.slice(1), "ansible_password: *secret"], password)],
    ["ansible_password", "!vault", eosHost([`creds: &creds {ansible_password: !vault x}`, "<<: *creds"], password)],
    ["ansible_password", "!vault-encrypted", eosHost(["ansible_password: !vault-encrypted x"], password)],
    ["ansible_password", "!env", eosHost(["ansible_password: !env EOS_PASSWORD"], password)],
    ["ansible_password", "!vault", eosHost(["ansible_password: !vault x", "mcp_password_env: EOS_MCP_PASSWORD"], password)],
    ["ansible_password", "a tag that is a mistyped password", eosHost(["ansible_password: !Secret77"], password)],
    ["ansible_user", "!vault", eosHost(["ansible_user: !vault x"], ["ansible_password: secret"])],
    ["mcp_user", "!vault", eosHost(["mcp_user: !vault x"])],
    ["mcp_password_env", "!vault", eosHost(["mcp_password_env: !vault EOS_MCP_PASSWORD"], password)],
    ["ansible_host", "!vault", eosHost(["ansible_host: !vault x"])],
    ["ansible_httpapi_port", "!vault", eosHost(["ansible_httpapi_port: !vault 443"])]
  ])("rejects %s with %s at startup instead of using the raw text", async (key, _tag, lines) => {
    await expect(startupErrors(lines)).resolves.toStrictEqual([{
      code: "connection_var_tag_unsupported",
      message: `leaf1: ${key} for host leaf1 has a YAML tag that this server cannot resolve, such as !vault`,
      path: "leaf1"
    }]);
  });

  it.each([
    ["a variable the server does not read", eosHost(["bgp_password: !vault x"])],
    ["ansible_user when mcp_user takes precedence", eosHost(["mcp_user: eos-mcp", "ansible_user: !vault x"], ["ansible_password: secret"])],
    ["a password that the host overrides", [
      "all:", "  vars: {ansible_password: !vault x, ansible_user: admin}",
      "  hosts:", "    leaf1: {ansible_network_os: eos, ansible_password: secret}"
    ]],
    ["an EOS host that denies reads", eosHost(["mcp_read_allowed: false", "ansible_password: !vault x"], password)],
    ["a host that is not EOS", [...eosHost([]), "    linux1: {ansible_host: !vault x, ansible_password: !vault x}"]]
  ])("still accepts a tag on %s", async (_place, lines) => {
    await expect(startupErrors(lines)).resolves.toStrictEqual([]);
  });

  it("keeps the text of !unsafe, which only turns off Ansible templating", async () => {
    const model = await loadInventoryModel(await writeTempInventory(eosHost(['ansible_password: !unsafe "p{{x"'], password)));
    const host = model.hostMap.get("leaf1");
    expect(host && resolveEapiConnection(buildConfig(), host).password).toBe("p{{x");
  });

  it.each(["mcp_read_allowed: !vault x", "mcp_platform: !vault arista_eos", "ansible_network_os: !vault eos"])(
    "fails inventory validation for %s, which decides access",
    async (line) => {
      const result = await validateInventory(await writeTempInventory(["hosts:", "  leaf1:", `    ${line}`]));
      expect(result.errors).toStrictEqual([expect.objectContaining({ code: "inventory_var_type_invalid" })]);
    }
  );

  it("rejects a tag in the server config", async () => {
    const configPath = await writeTempInventory(["defaultConnection:", "  ansibleUser: !vault x"]);
    await expect(loadServerConfig({ command: "serve", configPath })).rejects.toMatchObject({
      code: "config_invalid_yaml",
      message: expect.stringContaining("!vault")
    });
  });
});
