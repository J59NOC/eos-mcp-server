import path from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { writeTempInventory } from "./helpers.js";

describe("stdio MCP smoke test", () => {
  it(
    "launches the server, lists tools, and calls read-only tools over stdio",
    async () => {
      const inventoryPath = await writeTempInventory([
        "all:",
        "  vars:",
        "    mcp_user: eos-mcp",
        "    ansible_password: secret",
        "  hosts:",
        "    leaf1:",
        "      ansible_host: 10.0.0.11",
        "      ansible_network_os: eos",
        "      mcp_diagnostics_allowed: false",
        "      mcp_packet_capture_allowed: false"
      ]);

      const client = new Client(
        { name: "eos-mcp-smoke-test", version: "0.1.0" },
        { capabilities: {} }
      );

      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve("node_modules/tsx/dist/cli.mjs"), "src/index.ts", "serve", "--inventory", inventoryPath],
        cwd: process.cwd(),
        stderr: "pipe"
      });

      let stderrOutput = "";
      transport.stderr?.on("data", (chunk) => {
        stderrOutput += chunk.toString();
      });

      try {
        await client.connect(transport);

        const tools = await client.listTools();
        const toolNames = tools.tools.map((tool) => tool.name).toSorted();

        expect(toolNames).toStrictEqual([
          "eos_get_facts",
          "eos_get_running_config",
          "eos_get_server_info",
          "eos_list_inventory",
          "eos_packet_capture",
          "eos_ping",
          "eos_probe_devices",
          "eos_run_show",
          "eos_show_logging",
          "eos_traceroute"
        ]);

        // Regression: every tool that takes arguments must advertise a non-empty
        // input schema. A bare `.refine()` / `.superRefine()` on the schema turns
        // the ZodObject into a ZodEffects, which the MCP SDK silently strips down
        // to `{ type: "object", properties: {} }` — leaving callers unable to pass
        // any arguments.
        const toolsWithArgs = [
          "eos_get_facts",
          "eos_get_running_config",
          "eos_packet_capture",
          "eos_ping",
          "eos_probe_devices",
          "eos_run_show",
          "eos_show_logging",
          "eos_traceroute"
        ];
        for (const name of toolsWithArgs) {
          const tool = tools.tools.find((entry) => entry.name === name);
          expect(tool, `${name} should be advertised`).toBeDefined();
          const properties = (tool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties;
          expect(properties, `${name} inputSchema.properties must be defined`).toBeDefined();
          expect(
            Object.keys(properties ?? {}),
            `${name} inputSchema.properties must include at least "target"`
          ).toContain("target");
        }

        // Clients such as Claude Code and Codex only run independent calls
        // concurrently when the tool advertises readOnlyHint (ADR 0008).
        const annotationsByTool = Object.fromEntries(tools.tools.map((tool) => [tool.name, tool.annotations]));
        for (const name of toolNames) {
          expect(annotationsByTool[name]?.readOnlyHint, `${name} must advertise readOnlyHint`).toBe(true);
          expect(annotationsByTool[name]?.openWorldHint, `${name} openWorldHint`).toBe(name === "eos_ping" || name === "eos_traceroute");
        }

        const deniedPing = await client.callTool({
          name: "eos_ping",
          arguments: { target: "leaf1", destinations: ["127.0.0.1"] }
        });
        expect(deniedPing.isError).toBe(true);
        expect(JSON.stringify(deniedPing.content)).toContain("Diagnostic permission denied");

        const deniedCapture = await client.callTool({
          name: "eos_packet_capture",
          arguments: { target: "leaf1", interface: "Ethernet1" }
        });
        expect(deniedCapture.isError).toBe(true);
        expect(JSON.stringify(deniedCapture.content)).toContain("Packet capture permission denied");

        const serverInfo = CallToolResultSchema.parse(await client.callTool({
          name: "eos_get_server_info",
          arguments: {}
        }));

        expect(serverInfo.content[0]?.type).toBe("text");
        expect(serverInfo.content[0] && "text" in serverInfo.content[0] ? serverInfo.content[0].text : "").toContain(
          '"runtime_mode": "read-only"'
        );

        const listInventory = (await client.callTool({
          name: "eos_list_inventory",
          arguments: {}
        })) as { structuredContent?: { hosts?: { inventory_hostname: string }[] } };

        expect(listInventory.structuredContent?.hosts?.map((host) => host.inventory_hostname)).toStrictEqual(["leaf1"]);
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : String(error)}\nSTDERR:\n${stderrOutput}`, { cause: error });
      } finally {
        await client.close();
      }
    },
    20_000
  );

  it("gives the client the error code and guidance of a request-level failure", async () => {
    const inventoryPath = await writeTempInventory([
      "hosts:",
      "  leaf1:",
      "    ansible_host: 127.0.0.1",
      "    ansible_httpapi_port: 1",
      "    ansible_network_os: eos",
      "    ansible_user: admin",
      "    ansible_password: secret"
    ]);
    const configPath = await writeTempInventory([`inventory: ${JSON.stringify(inventoryPath)}`, "maxResponseSizeBytes: 1"]);
    const client = new Client({ name: "eos-mcp-error-test", version: "0.1.0" }, { capabilities: {} });

    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve("node_modules/tsx/dist/cli.mjs"), "src/index.ts", "serve", "--config", configPath],
        cwd: process.cwd(),
        stderr: "ignore"
      }));

      const callFailing = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
        const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
        expect(result.isError).toBe(true);
        const [block] = result.content;
        // Clients that read only the text get the same fields.
        expect(JSON.parse(block?.type === "text" ? block.text : "")).toStrictEqual(result.structuredContent);
        return result.structuredContent;
      };

      const requiredArguments: Record<string, Record<string, unknown>> = {
        eos_get_facts: {},
        eos_get_running_config: {},
        eos_packet_capture: { interface: "Ethernet1" },
        eos_ping: { destinations: ["10.0.0.1"] },
        eos_probe_devices: {},
        eos_run_show: { command: "show version" },
        eos_show_logging: {},
        eos_traceroute: { destinations: ["10.0.0.1"] }
      };
      const { tools } = await client.listTools();
      const targetTools = tools.filter((tool) => Object.hasOwn(tool.inputSchema.properties ?? {}, "target")).map((tool) => tool.name);
      expect(targetTools.toSorted()).toStrictEqual(Object.keys(requiredArguments));

      const unknownTarget = { error_code: "target_not_found", message: "Unknown inventory target ghost" };
      await Promise.all(targetTools.map(async (name) => {
        await expect(callFailing(name, { ...requiredArguments[name], target: "ghost" })).resolves.toStrictEqual(unknownTarget);
      }));
      await expect(callFailing("eos_run_show", { target: "leaf1", command: "show version" })).resolves.toStrictEqual({
        error_code: "response_size_exceeded",
        message: expect.stringContaining("maxResponseSizeBytes 1"),
        guidance: expect.any(String)
      });
    } finally {
      await client.close();
    }
  }, 20_000);
});
