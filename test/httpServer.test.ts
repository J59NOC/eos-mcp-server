import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMcpRuntime } from "../src/mcp/createServer.js";
import type { McpRuntime } from "../src/mcp/createServer.js";
import { readHttpAuthToken, startHttpServer } from "../src/mcp/httpServer.js";
import type { RunningHttpServer } from "../src/mcp/httpServer.js";
import { buildConfig, buildInventoryModel } from "./helpers.js";

const TOKEN = "0123456789abcdef0123456789abcdef";
const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } }
});

async function start(runtime: McpRuntime): Promise<RunningHttpServer> {
  return startHttpServer(runtime, { host: "127.0.0.1", port: 0, authToken: TOKEN });
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ name: "http-test", version: "1" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } });
  await client.connect(transport);
  return client;
}

function post(url: string, headers: Record<string, string>, method = "POST"): Promise<Response> {
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    ...(method === "POST" ? { body: INITIALIZE } : {})
  });
}

describe("streamable HTTP server", () => {
  let http: RunningHttpServer;

  beforeEach(async () => {
    http = await start(createMcpRuntime(buildConfig(), buildInventoryModel()));
  });

  afterEach(async () => {
    await http.close();
  });

  it("serves tools to several clients from one server instance", async () => {
    const clients = await Promise.all([connect(http.url), connect(http.url)]);
    const [tools, ...infos] = await Promise.all([
      clients[0].listTools(),
      ...clients.map((client) => client.callTool({ name: "eos_get_server_info", arguments: {} }))
    ]);
    expect(tools.tools).toHaveLength(10);
    const ids = infos.map((info) => (info.structuredContent as { instance_id: string }).instance_id);
    expect(ids[0]).toStrictEqual(expect.any(String));
    expect(ids[1]).toBe(ids[0]);
    await Promise.all(clients.map((client) => client.close()));
  });

  it.each([
    ["no token", {}],
    ["a wrong token", { Authorization: `Bearer ${TOKEN}x` }],
    ["another scheme", { Authorization: `Basic ${TOKEN}` }]
  ])("rejects %s with 401 on every path", async (_name, headers: Record<string, string>) => {
    const responses = await Promise.all([post(http.url, headers), post(new URL("/other", http.url).href, headers)]);
    expect(responses.map((response) => response.status)).toStrictEqual([401, 401]);
    expect(responses[0].headers.get("www-authenticate")).toBe("Bearer");
  });

  it("rejects browser origins, other paths and methods without a session", async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const responses = await Promise.all([
      post(http.url, { ...auth, Origin: "http://evil.example" }),
      post(new URL("/other", http.url).href, auth),
      post(http.url, auth, "GET"),
      post(http.url, auth, "DELETE"),
      post(http.url, auth)
    ]);
    expect(responses.map((response) => response.status)).toStrictEqual([403, 404, 405, 405, 200]);
    expect(responses[4].headers.get("mcp-session-id")).toBeNull();
  });

  it("reports a port already in use", async () => {
    const runtime = createMcpRuntime(buildConfig(), buildInventoryModel());
    await expect(startHttpServer(runtime, { host: "127.0.0.1", port: Number(new URL(http.url).port), authToken: TOKEN }))
      .rejects.toMatchObject({ code: "http_listen_failed" });
  });
});

describe("streamable HTTP request lifetime", () => {
  function fired(signal: AbortSignal): Promise<string> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve("fired");
      }
      signal.addEventListener("abort", () => resolve("fired"));
    });
  }

  /** A runtime whose only tool runs until aborted. */
  function hangingRuntime() {
    const started = new AbortController();
    const aborted = new AbortController();
    const close = vi.fn<() => void>();
    const createServer = (): McpServer => {
      const server = new McpServer({ name: "hanging", version: "1" });
      server.registerTool("hang", {}, async (extra) => {
        extra.signal.addEventListener("abort", () => {
          aborted.abort();
        });
        started.abort();
        await fired(aborted.signal);
        return { content: [] };
      });
      return server;
    };
    return { runtime: { createServer, close }, started: fired(started.signal), aborted: fired(aborted.signal), close };
  }

  function callHang(url: string, signal?: AbortSignal): Promise<string> {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hang", arguments: {} } }),
      ...(signal !== undefined ? { signal } : {})
    }).then((response) => response.text());
  }

  it("aborts a running tool call when its client disconnects", async () => {
    const { runtime, started, aborted } = hangingRuntime();
    const http = await start(runtime);
    const controller = new AbortController();
    const call = callHang(http.url, controller.signal).catch((error: unknown) => error);
    await started;
    controller.abort();
    await expect(aborted).resolves.toBe("fired");
    await expect(call).resolves.toMatchObject({ name: "AbortError" });
    await http.close();
  });

  it("aborts running calls and releases the runtime on close", async () => {
    const { runtime, started, aborted, close } = hangingRuntime();
    const http = await start(runtime);
    const call = callHang(http.url).catch(() => "disconnected");
    await started;
    await http.close();
    await expect(aborted).resolves.toBe("fired");
    expect(close).toHaveBeenCalledTimes(1);
    await expect(call).resolves.toBe("disconnected");
  });
});

describe("readHttpAuthToken", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([undefined, "", "__MCP_AUTH_TOKEN__", "short", `${TOKEN} with spaces`])("rejects %j", (value) => {
    vi.stubEnv("MCP_AUTH_TOKEN", value);
    expect(() => readHttpAuthToken()).toThrow(expect.objectContaining({ code: "http_auth_token_invalid" }));
  });

  it("accepts a generated token", () => {
    vi.stubEnv("MCP_AUTH_TOKEN", TOKEN);
    expect(readHttpAuthToken()).toBe(TOKEN);
  });
});
