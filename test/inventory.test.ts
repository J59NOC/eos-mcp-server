import { describe, expect, it } from "vitest";
import { loadInventoryModel, loadInventorySummary, validateInventory } from "../src/inventory/loadInventory.js";
import { writeTempInventory } from "./helpers.js";

describe("inventory validation", () => {
  it("computes eligibility and read-policy counts from simplified inventory inheritance", async () => {
    const filePath = await writeTempInventory([
      "vars:",
      "  ansible_user: admin",
      "  ansible_network_os: eos",
      "groups:",
      "  leafs:",
      "    hosts: [leaf1]",
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11"
    ]);

    const summary = await loadInventorySummary(filePath);
    expect(summary.schemaKind).toBe("simplified-yaml");
    expect(summary.totalHostCount).toBe(1);
    expect(summary.totalGroupCount).toBe(2);
    expect(summary.eosEligibleHostCount).toBe(1);
    expect(summary.readAllowedHostCount).toBe(1);
  });

  it("rejects simplified inventory group cycles", async () => {
    const filePath = await writeTempInventory([
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11",
      "    ansible_network_os: eos",
      "groups:",
      "  dc1:",
      "    children: [leafs]",
      "  leafs:",
      "    children: [dc1]",
      "    hosts: [leaf1]"
    ]);

    const result = await validateInventory(filePath);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.message.includes("cycle"))).toBe(true);
  });

  it.each([
    ["a reserved first character", ["ansible_password: @Secret77"], "line 3, column 23: BAD_SCALAR_START"],
    ["an unquoted colon", ["ansible_password: Sec: ret77"], "line 3, column 23: BLOCK_AS_IMPLICIT_KEY"],
    ["a missing closing quote", ['ansible_password: "Secret77'], "line 3, column 32: MISSING_CHAR"],
    ["text after a block indicator", ["ansible_password: |Secret77"], "line 3, column 24: UNEXPECTED_TOKEN"],
    ["an unknown tag prefix", ["ansible_password: !Sec!ret77"], "line 3, column 23: TAG_RESOLVE_FAILED"],
    ["an unresolved alias", ["ansible_password: *Secret77"], "line 3, column 23: alias without an earlier anchor"],
    ["a duplicate key below the password", ["ansible_password: Secret77", "ansible_password: x"], "line 4, column 5: DUPLICATE_KEY"],
    ["a line below the password that is indented too far", ["ansible_password: Secret77", " ansible_user: x"], "line 3, column 23: BLOCK_AS_IMPLICIT_KEY"]
  ])("gives the position but not the text of a YAML error: %s", async (_label, lines, expected) => {
    const result = await validateInventory(await writeTempInventory(["hosts:", "  leaf1:", ...lines.map((line) => `    ${line}`)]));
    expect(result.errors[0]).toStrictEqual({ code: "inventory_yaml_invalid", message: `Invalid inventory YAML at ${expected}` });
    expect(JSON.stringify(result)).not.toMatch(/Secret77|ret77/);
  });

  it("accepts an alias to an anchor that is defined earlier", async () => {
    const model = await loadInventoryModel(await writeTempInventory([
      "vars: &defaults", "  ansible_user: &user admin",
      "hosts:", "  leaf1:", "    <<: *defaults", "    mcp_platform: arista_eos", "  leaf2:", "    ansible_user: *user"
    ]));
    expect(model.hosts.map((host) => host.effectiveVars["ansible_user"])).toStrictEqual(["admin", "admin"]);
  });

  it("rejects unknown group host references in simplified inventory", async () => {
    const filePath = await writeTempInventory([
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11",
      "    ansible_network_os: eos",
      "groups:",
      "  leafs:",
      "    hosts: [leaf1, leaf2]"
    ]);

    const result = await validateInventory(filePath);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.message.includes("leaf2"))).toBe(true);
  });

  it("rejects non-boolean read policy values instead of defaulting open", async () => {
    const filePath = await writeTempInventory([
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11",
      "    ansible_network_os: eos",
      "    mcp_read_allowed: \"false\""
    ]);

    const result = await validateInventory(filePath);
    expect(result.ok).toBe(false);
    expect(result.errors).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "inventory_var_type_invalid",
          path: "hosts.leaf1.mcp_read_allowed"
        })
      ])
    );
  });

  it("rejects invalid known connection and platform variable types", async () => {
    const filePath = await writeTempInventory([
      "vars:",
      "  ansible_network_os: true",
      "  mcp_validate_certs: \"false\"",
      "groups:",
      "  leafs:",
      "    vars:",
      "      ansible_httpapi_validate_certs: \"false\"",
      "    hosts: [leaf1]",
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11",
      "    ansible_httpapi_port: bad-port",
      "    mcp_password_env: \"\""
    ]);

    const result = await validateInventory(filePath);
    expect(result.ok).toBe(false);
    expect(result.errors).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "inventory_var_type_invalid", path: "vars.ansible_network_os" }),
        expect.objectContaining({ code: "inventory_var_type_invalid", path: "vars.mcp_validate_certs" }),
        expect.objectContaining({ code: "inventory_var_type_invalid", path: "groups.leafs.vars.ansible_httpapi_validate_certs" }),
        expect.objectContaining({ code: "inventory_var_type_invalid", path: "hosts.leaf1.ansible_httpapi_port" }),
        expect.objectContaining({ code: "inventory_var_type_invalid", path: "hosts.leaf1.mcp_password_env" })
      ])
    );
  });

  it.each([
    { version: "{major: 2}", shown: '{"major":2}' },
    { version: "[2]", shown: "[2]" },
    { version: "'1'", shown: '"1"' },
    { version: ".nan", shown: "NaN" }
  ])("shows the unsupported inventory version $version", async ({ version, shown }) => {
    const filePath = await writeTempInventory([`version: ${version}`, "hosts:", "  leaf1:", "    ansible_network_os: eos"]);

    const result = await validateInventory(filePath);
    expect(result.errors).toContainEqual({
      code: "inventory_version_invalid",
      message: `Unsupported simplified inventory version: ${shown}`,
      path: "version"
    });
  });

  it.each([
    ["12345678", "number"],
    ["1234.5678", "number"],
    ["true", "boolean"],
    ["[Secret77]", "object"],
    ["{Secret77: 1}", "object"]
  ])("does not print an ansible_password of the wrong type (%s)", async (value, type) => {
    const scopes = [["vars:"], ["hosts:", "  leaf1:"], ["groups:", "  leafs:", "    vars:"]];
    const results = await Promise.all(scopes.map(async (scope) =>
      validateInventory(await writeTempInventory([...scope, `${" ".repeat(scope.length * 2)}ansible_password: ${value}`]))));
    for (const result of results) {
      expect(result.errors).toStrictEqual([expect.objectContaining({
        code: "inventory_var_type_invalid",
        message: expect.stringMatching(new RegExp(`must be a non-empty string; got ansible_password=<hidden ${type}>$`))
      })]);
    }
  });

  it.each([["", "null"], ['""', '""']])("still says when ansible_password is empty (%s)", async (value, shown) => {
    const result = await validateInventory(await writeTempInventory(["vars:", `  ansible_password: ${value}`]));
    expect(result.errors[0]?.message).toBe(`vars.ansible_password must be a non-empty string; got ansible_password=${shown}`);
  });

  it("rejects unknown structural keys in simplified groups", async () => {
    const filePath = await writeTempInventory([
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11",
      "    ansible_network_os: eos",
      "groups:",
      "  leafs:",
      "    badkey: true",
      "    hosts: [leaf1]"
    ]);

    const result = await validateInventory(filePath);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.message.includes("badkey"))).toBe(true);
  });

  const bareMention = ["    BARE:", "      hosts:", "        leaf1:"];
  const definitionWithVars = (group: string, address: string) => [`    ${group}:`, "      hosts:", "        leaf1:", `          ansible_host: ${address}`];

  it.each([
    { order: "before", groups: [...bareMention, ...definitionWithVars("DEFINED", "10.0.0.1")] },
    { order: "after", groups: [...definitionWithVars("DEFINED", "10.0.0.1"), ...bareMention] }
  ])("accepts a canonical host listed without vars $order its definition", async ({ groups }) => {
    const filePath = await writeTempInventory(["all:", "  vars:", "    ansible_network_os: eos", "  children:", ...groups]);

    const model = await loadInventoryModel(filePath);
    expect(model.hostMap.get("leaf1")?.resolvedEndpoint).toBe("10.0.0.1");
    expect(model.hostMap.get("leaf1")?.groupMemberships).toStrictEqual(["BARE", "DEFINED"]);
  });

  it("rejects a canonical host defined with vars in two groups, even after a mention without vars", async () => {
    const filePath = await writeTempInventory([
      "all:", "  vars:", "    ansible_network_os: eos", "  children:",
      ...bareMention, ...definitionWithVars("FIRST", "10.0.0.1"), ...definitionWithVars("SECOND", "10.0.0.2")
    ]);

    const result = await validateInventory(filePath);
    expect(result.errors.map(({ code, path }) => ({ code, path }))).toStrictEqual([
      { code: "inventory_host_duplicate_definition", path: "SECOND.hosts.leaf1" }
    ]);
  });

  it("preserves hosts when a canonical group is referenced under multiple parents with null body", async () => {
    process.env["EOS_MCP_PASSWORD"] = "secret";
    const filePath = await writeTempInventory([
      "all:",
      "  vars:",
      "    ansible_user: admin",
      "    ansible_network_os: eos",
      "    mcp_password_env: EOS_MCP_PASSWORD",
      "  children:",
      "    FABRIC:",
      "      children:",
      "        DC1:",
      "          children:",
      "            DC1_LEAFS:",
      "              hosts:",
      "                leaf1:",
      "                  ansible_host: 10.0.0.1",
      "                leaf2:",
      "                  ansible_host: 10.0.0.2",
      "    NETWORK_SERVICES:",
      "      children:",
      "        DC1_LEAFS:"
    ]);

    const model = await loadInventoryModel(filePath);
    const leafGroup = model.groupMap.get("DC1_LEAFS");
    expect(leafGroup).toBeDefined();
    expect(leafGroup!.hosts).toContain("leaf1");
    expect(leafGroup!.hosts).toContain("leaf2");
    expect(leafGroup!.resolvedHosts).toContain("leaf1");
    expect(leafGroup!.resolvedHosts).toContain("leaf2");
    expect(leafGroup!.eligibleHostCount).toBe(2);

    const networkServicesGroup = model.groupMap.get("NETWORK_SERVICES");
    expect(networkServicesGroup).toBeDefined();
    expect(networkServicesGroup!.children).toContain("DC1_LEAFS");
    expect(networkServicesGroup!.resolvedHosts).toContain("leaf1");
    expect(networkServicesGroup!.resolvedHosts).toContain("leaf2");

    const leaf1 = model.hostMap.get("leaf1");
    expect(leaf1).toBeDefined();
    expect(leaf1!.eligible).toBe(true);
    expect(leaf1!.groupMemberships).toContain("DC1_LEAFS");
    expect(leaf1!.groupMemberships).toContain("DC1");
    expect(leaf1!.groupMemberships).toContain("FABRIC");
    expect(leaf1!.groupMemberships).toContain("NETWORK_SERVICES");
    delete process.env["EOS_MCP_PASSWORD"];
  });

  it.each([
    ["hosts", ["all:", "  hosts:", "  children:", "    leafs:", "      hosts:", "        leaf1:"]],
    ["vars", ["all:", "  vars:", "  children:", "    leafs:", "      vars:", "      hosts:", "        leaf1:"]],
    ["children", ["all:", "  children:", "    leafs:", "      children:", "      hosts:", "        leaf1:"]],
    ["hosts of a child group", ["all:", "  hosts:", "    leaf1:", "  children:", "    leafs:", "      hosts:"]]
  ])("reads an empty canonical %s section as empty, as Ansible does", async (_section, lines) => {
    const model = await loadInventoryModel(await writeTempInventory(lines));
    expect(model.hosts.map((host) => host.inventoryHostname)).toStrictEqual(["leaf1"]);
    expect(model.groups.map((group) => group.name)).toStrictEqual(["all", "leafs"]);
  });

  it("reads an empty all group the same way as all: {}", async () => {
    const [empty, mapping] = await Promise.all(["all:", "all: {}"].map(async (line) => validateInventory(await writeTempInventory([line]))));
    expect(empty?.errors).toStrictEqual([]);
    expect(empty?.hosts).toStrictEqual(mapping?.hosts);
  });

  it.each([
    ["vars", "[a]", "inventory_vars_invalid"],
    ["vars", '""', "inventory_vars_invalid"],
    ["hosts", "[leaf1]", "inventory_hosts_invalid"],
    ["hosts", "false", "inventory_hosts_invalid"],
    ["children", "0", "inventory_children_invalid"]
  ])("still rejects a canonical %s section that is %s", async (section, value, code) => {
    const result = await validateInventory(await writeTempInventory(["all:", "  children:", "    leafs:", `      ${section}: ${value}`]));
    expect(result.errors).toStrictEqual([expect.objectContaining({ code })]);
  });

  it("accepts canonical hosts with null bodies as empty host vars", async () => {
    process.env["EOS_MCP_PASSWORD"] = "secret";
    const filePath = await writeTempInventory([
      "all:",
      "  vars:",
      "    ansible_user: admin",
      "    ansible_network_os: eos",
      "    mcp_password_env: EOS_MCP_PASSWORD",
      "  children:",
      "    leafs:",
      "      hosts:",
      "        leaf1:",
      "        leaf2:"
    ]);

    const model = await loadInventoryModel(filePath);
    expect(model.hosts.map((host) => host.inventoryHostname)).toStrictEqual(["leaf1", "leaf2"]);
    expect(model.hostMap.get("leaf1")?.effectiveVars["ansible_user"]).toBe("admin");
    expect(model.groupMap.get("leafs")?.resolvedHosts).toStrictEqual(["leaf1", "leaf2"]);
    delete process.env["EOS_MCP_PASSWORD"];
  });

  it("rejects unknown top-level keys in canonical inventory", async () => {
    const filePath = await writeTempInventory([
      "all:",
      "  vars:",
      "    ansible_network_os: eos",
      "unexpected:",
      "  hosts: {}"
    ]);

    const result = await validateInventory(filePath);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.message.includes("unexpected"))).toBe(true);
  });

  it("merges hosts when a canonical group is defined in two places with hosts", async () => {
    process.env["EOS_MCP_PASSWORD"] = "secret";
    const filePath = await writeTempInventory([
      "all:",
      "  vars:",
      "    ansible_user: admin",
      "    ansible_network_os: eos",
      "    mcp_password_env: EOS_MCP_PASSWORD",
      "  children:",
      "    PARENT_A:",
      "      children:",
      "        SHARED_GROUP:",
      "          hosts:",
      "            host1:",
      "              ansible_host: 10.0.0.1",
      "    PARENT_B:",
      "      children:",
      "        SHARED_GROUP:",
      "          hosts:",
      "            host2:",
      "              ansible_host: 10.0.0.2"
    ]);

    const model = await loadInventoryModel(filePath);
    const sharedGroup = model.groupMap.get("SHARED_GROUP");
    expect(sharedGroup).toBeDefined();
    expect(sharedGroup!.hosts.toSorted()).toStrictEqual(["host1", "host2"]);
    expect(sharedGroup!.resolvedHosts.toSorted()).toStrictEqual(["host1", "host2"]);
    delete process.env["EOS_MCP_PASSWORD"];
  });

  it("merges vars when a canonical group appears multiple times", async () => {
    process.env["EOS_MCP_PASSWORD"] = "secret";
    const filePath = await writeTempInventory([
      "all:",
      "  vars:",
      "    ansible_user: admin",
      "    ansible_network_os: eos",
      "    mcp_password_env: EOS_MCP_PASSWORD",
      "  children:",
      "    PARENT_A:",
      "      children:",
      "        SHARED_GROUP:",
      "          vars:",
      "            custom_var: from_a",
      "            shared_var: original",
      "          hosts:",
      "            host1:",
      "              ansible_host: 10.0.0.1",
      "    PARENT_B:",
      "      children:",
      "        SHARED_GROUP:",
      "          vars:",
      "            shared_var: overridden",
      "            another_var: from_b"
    ]);

    const model = await loadInventoryModel(filePath);
    const host1 = model.hostMap.get("host1");
    expect(host1).toBeDefined();
    expect(host1!.effectiveVars["custom_var"]).toBe("from_a");
    expect(host1!.effectiveVars["shared_var"]).toBe("overridden");
    expect(host1!.effectiveVars["another_var"]).toBe("from_b");
    delete process.env["EOS_MCP_PASSWORD"];
  });

  it.each([
    ["simplified", ["hosts:", "  all: {}", "  leaf1: {}"]],
    ["canonical", ["all:", "  hosts:", "    all: {}", "    leaf1: {}"]]
  ])("rejects a host named all in a %s inventory instead of shadowing the implicit group", async (_schema, lines) => {
    const result = await validateInventory(await writeTempInventory(lines));
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.code)).toStrictEqual(["inventory_name_collision"]);
  });

  it.each([
    ["under the root", ["all:", "  children:", "    all:", "      vars: {mcp_read_allowed: false}", "      hosts: {leaf1: {ansible_network_os: eos}}"]],
    ["without a body", ["all:", "  children:", "    all:"]],
    ["in a deeper group", ["all:", "  children:", "    leafs:", "      children:", "        all: {vars: {mcp_read_allowed: false}}"]]
  ])("rejects a canonical child group named all %s instead of dropping its vars", async (_place, lines) => {
    const result = await validateInventory(await writeTempInventory(lines));
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.code)).toStrictEqual(["inventory_group_reserved"]);
  });

  it("rejects conflicting platform declarations", async () => {
    const filePath = await writeTempInventory([
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11",
      "    ansible_network_os: eos",
      "    mcp_platform: cisco_ios"
    ]);

    const result = await validateInventory(filePath);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.code === "inventory_platform_conflict")).toBe(true);
  });

  it.each([
    ["a value", "ansible_user: *user"],
    ["a merged mapping", "<<: *credentials"]
  ])("accepts an inventory where every host refers to %s by alias", async (_label, line) => {
    const hostCount = 500;
    const model = await loadInventoryModel(await writeTempInventory([
      "vars: &credentials", "  ansible_user: &user admin",
      "hosts:", ...Array.from({ length: hostCount }, (_, index) => `  leaf${index}: {ansible_network_os: eos, ${line}}`)
    ]));
    expect(model.hosts).toHaveLength(hostCount);
    expect(model.hosts.every((host) => host.effectiveVars["ansible_user"] === "admin")).toBe(true);
  });

  it("still rejects aliases that expand exponentially", async () => {
    const levels = Array.from({ length: 8 }, (_, level) => `  a${level + 1}: &a${level + 1} [${Array.from({ length: 10 }, () => `*a${level}`).join(", ")}]`);
    const result = await validateInventory(await writeTempInventory(["vars:", "  a0: &a0 [x]", ...levels, "hosts: {}"]));
    expect(result.errors).toStrictEqual([expect.objectContaining({ message: expect.stringContaining("Excessive alias count") })]);
  });
});

describe("packet capture permission", () => {
  async function captureModel(hostVars: string[]) {
    return loadInventoryModel(await writeTempInventory([
      "vars:", "  ansible_network_os: eos",
      "groups:", "  capture_ok:", "    hosts: [leaf1, leaf2]", "    vars:",
      "      mcp_diagnostics_allowed: true", "      mcp_packet_capture_allowed: true",
      "hosts:", "  leaf1: {}", "  leaf2:", ...(hostVars.length > 0 ? hostVars.map((line) => `    ${line}`) : ["    ansible_host: leaf2"])
    ]));
  }

  it("makes group members capture-allowed when inherited with read and diagnostic permission", async () => {
    const model = await captureModel([]);
    expect(model.hostMap.get("leaf1")?.packetCaptureAllowed).toBe(true);
    expect(model.hostMap.get("leaf2")?.packetCaptureAllowed).toBe(true);
  });

  it("denies capture to a host without diagnostic permission", async () => {
    const model = await captureModel(["mcp_diagnostics_allowed: false"]);
    expect(model.hostMap.get("leaf2")?.packetCaptureAllowed).toBe(false);
  });

  it("denies capture to a read-denied host even with diagnostic and capture opt-ins", async () => {
    const model = await captureModel(["mcp_read_allowed: false"]);
    expect(model.hostMap.get("leaf2")?.packetCaptureAllowed).toBe(false);
  });

  it("allows diagnostics and capture by default on a read-allowed host", async () => {
    const model = await loadInventoryModel(await writeTempInventory([
      "hosts:", "  leaf1:", "    ansible_network_os: eos"
    ]));
    expect(model.hostMap.get("leaf1")?.diagnosticsAllowed).toBe(true);
    expect(model.hostMap.get("leaf1")?.packetCaptureAllowed).toBe(true);
  });

  it("lets a host opt out of capture while keeping diagnostics", async () => {
    const model = await loadInventoryModel(await writeTempInventory([
      "hosts:", "  leaf1:", "    ansible_network_os: eos", "    mcp_packet_capture_allowed: false"
    ]));
    expect(model.hostMap.get("leaf1")?.diagnosticsAllowed).toBe(true);
    expect(model.hostMap.get("leaf1")?.packetCaptureAllowed).toBe(false);
  });

  it("strictly validates the capture opt-in instead of accepting truthy strings", async () => {
    const result = await validateInventory(await writeTempInventory([
      "hosts:", "  leaf1:", "    ansible_network_os: eos", '    mcp_packet_capture_allowed: "true"'
    ]));
    expect(result.ok).toBe(false);
    expect(result.errors).toStrictEqual(expect.arrayContaining([expect.objectContaining({
      code: "inventory_var_type_invalid", path: "hosts.leaf1.mcp_packet_capture_allowed"
    })]));
  });
});
