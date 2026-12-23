import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { writeTempInventory } from "./helpers.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

/** Starts the CLI with stdin closed, as in a container, and resolves with its first stderr output. */
async function serve(port: number, token: string): Promise<{ child: ChildProcess; stderr: string }> {
  const inventory = await writeTempInventory([
    "all:", "  vars:", "    ansible_user: admin", "    ansible_password: secret",
    "  hosts:", "    leaf1:", "      ansible_host: 10.0.0.11", "      ansible_network_os: eos"
  ]);
  const config = await writeTempInventory([`inventory: ${JSON.stringify(inventory)}`, "http:", `  port: ${port}`]);
  const child = spawn(process.execPath, ["--import", "tsx", path.resolve("src/index.ts"), "serve", "--config", config], {
    env: { ...process.env, MCP_AUTH_TOKEN: token },
    stdio: ["ignore", "ignore", "pipe"]
  });
  const [chunk] = await once(child.stderr, "data");
  return { child, stderr: String(chunk) };
}

describe("HTTP MCP smoke test", () => {
  it("launches the server from its config file and answers over HTTP", async () => {
    const port = await freePort();
    const { child, stderr } = await serve(port, TOKEN);
    const client = new Client({ name: "http-smoke", version: "1" }, { capabilities: {} });
    try {
      expect(stderr).toContain(`listening on http://127.0.0.1:${port}/mcp`);
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } }
      }));
      expect((await client.listTools()).tools).toHaveLength(10);
    } finally {
      await client.close();
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }, 20_000);

  it("refuses to start without a usable token", async () => {
    const { child, stderr } = await serve(await freePort(), "__MCP_AUTH_TOKEN__");
    if (child.exitCode === null) {
      await once(child, "exit");
    }
    expect(stderr).toContain("MCP_AUTH_TOKEN");
    expect(child.exitCode).toBe(1);
  }, 20_000);
});
