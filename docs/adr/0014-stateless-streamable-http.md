# Serve Streamable HTTP without sessions, from one process

**Status: accepted.** Adds a second transport beside stdio so that a gateway can reach the server over the network.

## Decision

An `http` section in the server config (`host`, default `127.0.0.1`, and `port`) makes `serve` listen for Streamable HTTP at `/mcp` instead of using stdio.

- **No sessions.** Every POST gets its own SDK server and transport, closed with the response. No tool keeps state between calls, so a session would only add something to expire, limit and lose on restart. `GET` and `DELETE` return 405.
- **One runtime per process.** All requests share the eAPI slots and the diagnostic executor, so the per-device limits of [ADR 0009](0009-shared-per-device-eapi-slots.md) hold across clients. A stdio-to-HTTP bridge that starts one process per client would multiply them.
- **A bearer token is mandatory**, even on loopback. It comes only from the `MCP_AUTH_TOKEN` environment variable, must have at least 32 characters, and is checked before anything else. Startup fails without it. It identifies the gateway, not a user: deciding who may call which tool is the gateway's job.
- **Requests with an `Origin` header are rejected**, because no browser is a legitimate client.
- **A disconnect cancels the call.** Without sessions the result cannot be fetched later, and a `notifications/cancelled` arriving in another POST cannot reach the call. Diagnostics already running on a device keep their slot as described in [ADR 0006](0006-in-memory-timed-diagnostic-capacity.md).
- **No TLS.** The listener is plain HTTP, meant for a trusted segment behind a gateway and a host firewall.

## Consequences

- Clients keep working across a server restart, since there is no session to lose.
- A client that cancels without closing its request does not stop the call; the operation timeouts still bound it.
- The token and tool results cross the network in cleartext between the gateway and the server.
