import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AppError, toErrorMessage } from "../core/errors.js";
import type { McpRuntime } from "./createServer.js";

const MCP_PATH = "/mcp";
const AUTH_TOKEN_ENV = "MCP_AUTH_TOKEN";
// RFC 6750 token characters; the minimum length rejects placeholders and guessable values.
const AUTH_TOKEN_PATTERN = /^[\w.~+/-]{32,}=*$/;

export interface HttpServerOptions {
  host: string;
  port: number;
  authToken: string;
}

export interface RunningHttpServer {
  url: string;
  close: () => Promise<void>;
}

export function readHttpAuthToken(): string {
  // oxlint-disable-next-line node/no-process-env -- The bearer token is supplied only through the environment.
  const token = process.env[AUTH_TOKEN_ENV];
  if (!token || !AUTH_TOKEN_PATTERN.test(token)) {
    throw new AppError(
      "http_auth_token_invalid",
      `HTTP mode requires ${AUTH_TOKEN_ENV} to hold a bearer token of at least 32 characters (for example from: openssl rand -hex 32)`
    );
  }
  return token;
}

/** Stateless Streamable HTTP: each POST gets its own MCP server, and all of them share `runtime` (ADR 0014). */
export async function startHttpServer(runtime: McpRuntime, options: HttpServerOptions): Promise<RunningHttpServer> {
  const expectedToken = sha256(options.authToken);
  const httpServer = createServer((request, response) => {
    void handleRequest(runtime, expectedToken, request, response);
  });

  try {
    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(options.port, options.host, () => {
        httpServer.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    runtime.close();
    throw new AppError("http_listen_failed", `Cannot listen on ${options.host}:${options.port}: ${toErrorMessage(error)}`);
  }

  const address = httpServer.address();
  const port = address !== null && typeof address === "object" ? address.port : options.port;
  return {
    url: `http://${isIPv6(options.host) ? `[${options.host}]` : options.host}:${port}${MCP_PATH}`,
    close: async () => {
      const closed = new Promise<void>((resolve) => {
        httpServer.close(() => {
          resolve();
        });
      });
      httpServer.closeAllConnections();
      runtime.close();
      await closed;
    }
  };
}

async function handleRequest(
  runtime: McpRuntime,
  expectedToken: Buffer,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  if (!isAuthorized(request, expectedToken)) {
    sendError(response, 401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
    return;
  }
  // Only browsers send Origin, and none is a legitimate client (MCP requires rejecting unexpected origins).
  if (request.headers.origin !== undefined) {
    sendError(response, 403, "Forbidden: browser requests are not accepted");
    return;
  }
  if (request.url?.split("?", 1)[0] !== MCP_PATH) {
    sendError(response, 404, "Not Found");
    return;
  }
  // Without sessions there is no server-initiated stream to GET and no session to DELETE.
  if (request.method !== "POST") {
    sendError(response, 405, "Method Not Allowed", { Allow: "POST" });
    return;
  }

  const server = runtime.createServer();
  // Also fires when the client disconnects: nobody can receive the result, so closing aborts the device requests.
  response.once("close", () => {
    void closeServer(server);
  });
  try {
    const transport = new StreamableHTTPServerTransport();
    await server.connect(transport);
    await transport.handleRequest(request, response);
  } catch (error) {
    console.error(toErrorMessage(error));
    if (response.headersSent) {
      response.destroy();
    } else {
      sendError(response, 500, "Internal Server Error");
    }
  }
}

async function closeServer(server: McpServer): Promise<void> {
  try {
    await server.close();
  } catch (error) {
    console.error(toErrorMessage(error));
  }
}

function isAuthorized(request: IncomingMessage, expectedToken: Buffer): boolean {
  const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
  // Equal-length digests let the comparison run in constant time.
  return token !== undefined && timingSafeEqual(sha256(token), expectedToken);
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function sendError(response: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  response.writeHead(status, { ...headers, "Content-Type": "application/json" });
  response.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32_000, message }, id: null }));
}
