import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveEapiConnection } from "../src/connection/resolveConnection.js";
import { collectStartupConnectionValidationErrors } from "../src/connection/validateStartupConnections.js";
import { EapiClient, EVENT_MONITOR_NOT_RUNNING_HINT } from "../src/eapi/client.js";
import { FetchEapiTransport } from "../src/eapi/transport.js";
import type { FetchLike } from "../src/eapi/transport.js";
import { buildConfig, buildConnection, buildHost, buildInventoryModel, setTestPasswordEnv, echoRpcTransport } from "./helpers.js";

describe("resolveEapiConnection", () => {
  it("uses server default username and password env when host does not override them", () => {
    setTestPasswordEnv("topsecret");

    const connection = resolveEapiConnection(
      buildConfig({
        defaultConnection: {
          ansibleUser: "admin",
          ansibleHttpapiPort: 8443,
          mcpValidateCerts: true,
          mcpPasswordEnv: "EOS_MCP_PASSWORD"
        }
      }),
      buildHost({
        inventoryHostname: "leaf1",
        resolvedEndpoint: "10.0.0.11",
        effectiveVars: {}
      })
    );

    expect(connection.baseUrl).toBe("https://10.0.0.11:8443/command-api");
    expect(connection.username).toBe("admin");
    expect(connection.password).toBe("topsecret");
    expect(connection.validateCerts).toBe(true);
  });

  it.each([
    { endpoint: "2001:db8::1", baseUrl: "https://[2001:db8::1]:443/command-api" },
    { endpoint: "[2001:db8::1]", baseUrl: "https://[2001:db8::1]:443/command-api" },
    { endpoint: "10.0.0.11", baseUrl: "https://10.0.0.11:443/command-api" },
    { endpoint: "leaf1.example.com", baseUrl: "https://leaf1.example.com:443/command-api" }
  ])("builds a valid eAPI URL for endpoint $endpoint", ({ endpoint, baseUrl }) => {
    const connection = resolveEapiConnection(
      buildConfig(),
      buildHost({ resolvedEndpoint: endpoint, effectiveVars: { ansible_user: "admin", ansible_password: "secret" } })
    );

    expect(connection.baseUrl).toBe(baseUrl);
    expect(URL.canParse(connection.baseUrl)).toBe(true);
  });

  it.each([
    { reason: "a port in the address", endpoint: "10.0.0.11:8443" },
    { reason: "a scoped IPv6 address", endpoint: "fe80::1%eth0" },
    { reason: "a space", endpoint: "bad host" },
    { reason: "user information, which would send the credentials to another host", endpoint: "leaf1@other.example.com" },
    { reason: "a password and another host", endpoint: ":x@other.example.com" },
    { reason: "a path", endpoint: "leaf1/x" },
    { reason: "the eAPI path and a query", endpoint: "leaf1/command-api?x" },
    { reason: "a backslash", endpoint: String.raw`leaf1\x` },
    { reason: "a query", endpoint: "leaf1?x" },
    { reason: "a fragment", endpoint: "leaf1#x" },
    { reason: "a scheme", endpoint: "https://leaf1" },
    { reason: "an inventory port above 65535", endpoint: "leaf1", port: 65_536 },
    { reason: "a default port above 65535", endpoint: "leaf1", defaultPort: 65_536 }
  ])("reports an eligible host at startup when its endpoint has $reason", async ({ endpoint, port, defaultPort }) => {
    const model = buildInventoryModel({
      resolvedEndpoint: endpoint,
      effectiveVars: { ansible_user: "admin", ansible_password: "secret", ...(port === undefined ? {} : { ansible_httpapi_port: port }) }
    });
    const config = buildConfig({ defaultConnection: defaultPort === undefined ? {} : { ansibleHttpapiPort: defaultPort } });

    await expect(collectStartupConnectionValidationErrors(config, model)).resolves.toStrictEqual([
      { code: "connection_endpoint_invalid", message: expect.stringContaining(`address ${endpoint}, port `), path: "leaf1" }
    ]);
  });

  it("allows host-specific username override", () => {
    setTestPasswordEnv("topsecret");

    const connection = resolveEapiConnection(
      buildConfig({
        defaultConnection: {
          ansibleUser: "admin",
          mcpPasswordEnv: "EOS_MCP_PASSWORD"
        }
      }),
      buildHost({
        effectiveVars: {
          ansible_user: "operator"
        }
      })
    );

    expect(connection.username).toBe("operator");
  });

  it("carries the configured eAPI output version", () => {
    setTestPasswordEnv("topsecret");

    const connection = resolveEapiConnection(
      buildConfig({
        eapiVersion: 1,
        defaultConnection: {
          ansibleUser: "admin",
          mcpPasswordEnv: "EOS_MCP_PASSWORD"
        }
      }),
      buildHost()
    );

    expect(connection.eapiVersion).toBe(1);
  });

  it("allows host-specific password source to override the server default password env", () => {
    setTestPasswordEnv("topsecret");

    const connection = resolveEapiConnection(
      buildConfig({
        defaultConnection: {
          ansibleUser: "admin",
          mcpPasswordEnv: "EOS_MCP_PASSWORD"
        }
      }),
      buildHost({
        effectiveVars: {
          ansible_password: "literal-secret"
        }
      })
    );

    expect(connection.password).toBe("literal-secret");
  });

  it("rejects multiple host-specific password sources", () => {
    setTestPasswordEnv("topsecret");

    expect(() =>
      resolveEapiConnection(
        buildConfig({
          defaultConnection: {
            ansibleUser: "admin"
          }
        }),
        buildHost({
          effectiveVars: {
            mcp_password_env: "EOS_MCP_PASSWORD",
            ansible_password: "literal-secret"
          }
        })
      )
    ).toThrow(/password/i);
  });

  it("respects ansible_httpapi_validate_certs when mcp_validate_certs is absent", () => {
    setTestPasswordEnv("topsecret");

    const connection = resolveEapiConnection(
      buildConfig({
        defaultConnection: {
          ansibleUser: "admin",
          mcpPasswordEnv: "EOS_MCP_PASSWORD"
        }
      }),
      buildHost({
        effectiveVars: {
          ansible_httpapi_validate_certs: false
        }
      })
    );

    expect(connection.validateCerts).toBe(false);
  });

  it("prefers mcp_validate_certs over ansible_httpapi_validate_certs", () => {
    setTestPasswordEnv("topsecret");

    const connection = resolveEapiConnection(
      buildConfig({
        defaultConnection: {
          ansibleUser: "admin",
          mcpPasswordEnv: "EOS_MCP_PASSWORD"
        }
      }),
      buildHost({
        effectiveVars: {
          mcp_validate_certs: true,
          ansible_httpapi_validate_certs: false
        }
      })
    );

    expect(connection.validateCerts).toBe(true);
  });

  it("rejects disallowed password env prefixes", () => {
    process.env["BAD_PASSWORD"] = "secret";

    expect(() =>
      resolveEapiConnection(
        buildConfig({
          secretEnvPrefixes: ["EOS_MCP_"],
          defaultConnection: {
            ansibleUser: "admin",
            mcpPasswordEnv: "BAD_PASSWORD"
          }
        }),
        buildHost()
      )
    ).toThrow(/prefix/i);
  });
});

describe("EapiClient", () => {
  it("sends runCmds requests to the command-api endpoint", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: [{ version: "4.32.1F" }] }),
      text: async () => JSON.stringify({ result: [{ version: "4.32.1F" }] })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    await client.runShowCommands(connection, ["show version"], "json");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://10.0.0.11:443/command-api");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      "Content-Type": "application/json"
    });
    expect(new Headers(init?.headers).get("Authorization")).toMatch(/^Basic /);

    const body = JSON.parse(String(init?.body));
    expect(body.method).toBe("runCmds");
    expect(body.params.cmds).toStrictEqual(["show version"]);
    expect(body.params.format).toBe("json");
  });

  it("requests the connection's eAPI output version", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: [{ version: "4.32.1F" }] }),
      text: async () => JSON.stringify({ result: [{ version: "4.32.1F" }] })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));

    await client.runShowCommands(buildConnection({ eapiVersion: "latest" }), ["show version"], "json");

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.params.version).toBe("latest");
  });

  it("throws when EOS returns a JSON-RPC error payload", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ error: { code: 1002, message: "CLI command failed", data: ["bad command"] } }),
      text: async () => JSON.stringify({ error: { code: 1002, message: "CLI command failed" } })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    await expect(client.runShowCommands(connection, ["show version"], "json")).rejects.toThrow(/JSON-RPC error 1002/);
  });

  it("prepends enable command when enable option is true", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: [{}, { output: "! running-config\n" }] }),
      text: async () => JSON.stringify({ result: [{}, { output: "! running-config\n" }] })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    await client.runShowCommands(connection, ["show running-config"], "text", { enable: true });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.params.cmds).toStrictEqual(["enable", "show running-config"]);
  });

  it("strips enable result entry from response when enable is true", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: [{}, { output: "! running-config\n" }] }),
      text: async () => JSON.stringify({ result: [{}, { output: "! running-config\n" }] })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    const result = await client.runShowCommands(connection, ["show running-config"], "text", { enable: true });
    expect(result).toStrictEqual([
      {
        command: "show running-config",
        output_format: "text",
        output: "! running-config\n"
      }
    ]);
  });

  it("attaches raw entries when requested", async () => {
    const rawEntry = { version: "4.32.1F" };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: [rawEntry] }),
      text: async () => JSON.stringify({ result: [rawEntry] })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    const result = await client.runShowCommands(connection, ["show version"], "json", { includeRawEntries: true });
    expect(result).toStrictEqual([
      {
        command: "show version",
        output_format: "json",
        output: rawEntry,
        raw_entry: rawEntry
      }
    ]);
  });

  it("auto mode falls back from JSON to text when structured output is unavailable", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ error: { code: 1002, message: "Cannot convert to JSON" } }),
        text: async () => JSON.stringify({ error: { code: 1002, message: "Cannot convert to JSON" } })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: [{ output: "text output" }] }),
        text: async () => JSON.stringify({ result: [{ output: "text output" }] })
      });

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    const result = await client.runShowCommands(connection, ["show version"], "auto");

    expect(result).toStrictEqual([
      {
        command: "show version",
        output_format: "text",
        output: "text output"
      }
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("recognizes EOS code 1003 unconverted-command errors for read-only auto fallback", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ error: {
        code: 1003, message: "CLI command failed: unconverted command",
        data: [{ errors: ["Command cannot be used over the API at this time. To see ASCII output, set format='text' in your request"] }]
      } }), text: async () => "" })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ result: [{ output: "bounded log output" }] }), text: async () => "" });
    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const result = await client.runShowCommands(buildConnection(), ["show logging threshold warnings 10"], "auto");
    expect(result[0]).toMatchObject({ output_format: "text", output: "bounded log output" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  describe("event monitor not running classification", () => {
    const startHint = "event-monitor not running. It can be started by running 'event-monitor' command in config mode";

    async function runWithJsonRpcError(jsonRpcError: unknown, format: "json" | "text" = "text"): Promise<unknown> {
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ error: jsonRpcError }),
        text: async () => ""
      }));
      const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
      return client.runShowCommands(buildConnection(), ["show event-monitor route limit 5"], format).catch((error: unknown) => error);
    }

    it.each([
      ["route", [startHint]],
      ["sqlite", ["event-monitor not running", startHint]]
    ])("classifies the stopped %s event monitor error", async (commandKind, commandErrors) => {
      const jsonRpcError = {
        code: 1000,
        message: `CLI command 2 of 2 'show event-monitor ${commandKind} limit 5' failed: could not run command`,
        data: [{ output: "" }, { output: `% ${startHint}\n`, errors: commandErrors }]
      };
      const caught = await runWithJsonRpcError(jsonRpcError);
      expect(caught).toMatchObject({
        code: "event_monitor_not_running",
        details: { jsonRpcCode: 1000, data: jsonRpcError.data }
      });
      expect((caught as Error).message.startsWith(`${EVENT_MONITOR_NOT_RUNNING_HINT} EOS eAPI JSON-RPC error 1000:`)).toBe(true);
    });

    it("keeps other 1000 errors as generic JSON-RPC errors", async () => {
      const caught = await runWithJsonRpcError({
        code: 1000,
        message: "CLI command 2 of 2 'show event-monitor route limit 5' failed: could not run command",
        data: [{ output: "" }, { output: "% Invalid input\n", errors: ["Invalid input"] }]
      });
      expect(caught).toMatchObject({ code: "eapi_json_rpc_error" });
      expect((caught as Error).message.startsWith("EOS eAPI JSON-RPC error 1000:")).toBe(true);
    });

    it("does not classify the event-monitor signature under a different JSON-RPC code", async () => {
      const caught = await runWithJsonRpcError({
        code: 1002,
        message: "CLI command 2 of 2 'show event-monitor route limit 5' failed: invalid command",
        data: [{ output: "" }, { output: `% ${startHint}\n`, errors: [startHint] }]
      });
      expect(caught).toMatchObject({ code: "eapi_json_rpc_error" });
      expect((caught as Error).message.startsWith("EOS eAPI JSON-RPC error 1002:")).toBe(true);
    });

    it("keeps 1003 unconverted-command errors as json_output_unavailable", async () => {
      const caught = await runWithJsonRpcError({
        code: 1003,
        message: "CLI command 2 of 2 'show event-monitor route limit 5' failed: unconverted command",
        data: [{ output: "" }, { errors: [startHint] }]
      }, "json");
      expect(caught).toMatchObject({ code: "json_output_unavailable" });
    });
  });

  describe("json_output_unavailable classification", () => {
    async function runAuto(command: string, code: number, message: string) {
      const fetchMock = vi.fn(async () => ({
        ok: true, status: 200, text: async () => "",
        json: async () => ({ error: { code, message, data: [{ errors: ["Invalid input"] }] } })
      }));
      const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
      const error = await client.runShowCommands(buildConnection(), [command], "auto").catch((error_: unknown) => error_);
      return { error, requests: fetchMock.mock.calls.length };
    }

    it.each([
      "show ip route vrf JSON",
      "show event-monitor sqlite SELECT 'a' failed: json' FROM route"
    ])("does not take the word from the command that EOS repeats (%s)", async (command) => {
      const { error, requests } = await runAuto(command, 1002, `CLI command 1 of 1 '${command}' failed: invalid command`);
      expect(error).toMatchObject({ code: "eapi_json_rpc_error", message: expect.stringContaining(`'${command}' failed: invalid command`) });
      expect(requests).toBe(1);
    });

    it.each([
      [1003, "unconverted command"],
      [1002, "cannot convert to JSON"]
    ])("still retries as text when the reason says so (%i %s)", async (code, reason) => {
      const { error, requests } = await runAuto("show json", code, `CLI command 1 of 1 'show json' failed: ${reason}`);
      expect(error).toMatchObject({ code: "json_output_unavailable" });
      expect(requests).toBe(2);
    });
  });

  it("rejects unexpected text output payloads", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: [{ entries: [] }] }),
      text: async () => JSON.stringify({ result: [{ entries: [] }] })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    await expect(client.runShowCommands(connection, ["show logging"], "text")).rejects.toMatchObject({
      code: "eapi_text_output_invalid"
    });
  });

  it("does not prepend enable when enable option is omitted", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: [{ version: "4.32.1F" }] }),
      text: async () => JSON.stringify({ result: [{ version: "4.32.1F" }] })
    }));

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection();

    await client.runShowCommands(connection, ["show version"], "json");

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.params.cmds).toStrictEqual(["show version"]);
  });

  it("maps per-request timeouts to a machine-readable AppError code", async () => {
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        })
    );

    const client = new EapiClient(echoRpcTransport(new FetchEapiTransport(fetchMock)));
    const connection = buildConnection({ timeoutMs: 1 });

    await expect(client.runShowCommands(connection, ["show version"], "json")).rejects.toMatchObject({
      code: "eapi_request_timeout"
    });
  });

  it("uses Node HTTPS options for TLS validation and caches custom CA contents", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "eos-mcp-ca-"));
    const caFile = path.join(dir, "ca.pem");
    await fs.writeFile(caFile, "test-ca");

    const readFileSpy = vi.spyOn(fs, "readFile");
    let capturedOptions: https.RequestOptions | undefined;
    const requestSpy = vi.spyOn(https, "request").mockImplementation((_url, options, callback) => {
      capturedOptions = options;
      const request = new EventEmitter() as EventEmitter & {
        write: ReturnType<typeof vi.fn>;
        end: () => void;
        destroy: ReturnType<typeof vi.fn>;
      };
      let requestId: unknown;
      request.write = vi.fn((body: string) => { requestId = JSON.parse(body).id; });
      request.destroy = vi.fn();
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & { statusCode: number };
        response.statusCode = 200;
        callback?.(response as unknown as IncomingMessage);
        response.emit("data", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: requestId, result: [{ version: "4.32.1F" }] })));
        response.emit("end");
      };
      return request as unknown as ReturnType<typeof https.request>;
    });

    try {
      const client = new EapiClient();
      const connection = buildConnection({ validateCerts: false, caFile });

      await client.runShowCommands(connection, ["show version"], "json");
      await client.runShowCommands(connection, ["show hostname"], "json");

      expect(capturedOptions?.rejectUnauthorized).toBe(false);
      expect(capturedOptions?.ca).toBe("test-ca");
      expect(readFileSpy).toHaveBeenCalledTimes(1);
      expect(readFileSpy).toHaveBeenCalledWith(caFile, "utf8");
    } finally {
      readFileSpy.mockRestore();
      requestSpy.mockRestore();
    }
  });

  it.each([
    { ending: "drops the connection", drop: true, code: "eapi_transport_error" },
    { ending: "stalls", drop: false, code: "eapi_request_timeout" }
  ])("rejects when the device $ending after sending part of a response", async ({ drop, code }) => {
    // A real server, because only a real socket shows which stream reports the failure.
    const server = http.createServer((request, response) => {
      request.resume();
      response.writeHead(200, { "Content-Length": "1000" });
      response.write("{", () => {
        if (drop) {
          setTimeout(() => {
            response.socket?.destroy();
          }, 20);
        }
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a TCP address");
    }
    const requestSpy = vi.spyOn(https, "request").mockImplementation(((_url: URL, options: http.RequestOptions, callback: (response: IncomingMessage) => void) =>
      http.request(`http://127.0.0.1:${address.port}/command-api`, options, callback)) as typeof https.request);

    try {
      await expect(new EapiClient().runShowCommands(buildConnection({ timeoutMs: 500 }), ["show version"], "json"))
        .rejects.toMatchObject({ code });
    } finally {
      requestSpy.mockRestore();
      server.closeAllConnections();
      server.close();
    }
  }, 3000);

  it("rejects a Node HTTPS response before buffering beyond the response size limit", async () => {
    const requestSpy = vi.spyOn(https, "request").mockImplementation((_url, _options, callback) => {
      const request = new EventEmitter() as EventEmitter & {
        write: ReturnType<typeof vi.fn>;
        end: () => void;
        destroy: ReturnType<typeof vi.fn>;
      };
      request.write = vi.fn();
      request.destroy = vi.fn((error?: Error) => {
        request.emit("error", error ?? new Error("destroyed"));
        return request;
      });
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & { statusCode: number };
        response.statusCode = 200;
        callback?.(response as unknown as IncomingMessage);
        response.emit("data", Buffer.from('{"result":['));
        response.emit("data", Buffer.from(`{"output":"${"x".repeat(100)}"}`));
      };
      return request as unknown as ReturnType<typeof https.request>;
    });

    try {
      const client = new EapiClient();
      const connection = buildConnection({ maxResponseSizeBytes: 32 });

      await expect(client.runShowCommands(connection, ["show version"], "json")).rejects.toMatchObject({
        code: "response_size_exceeded"
      });
    } finally {
      requestSpy.mockRestore();
    }
  });
});
