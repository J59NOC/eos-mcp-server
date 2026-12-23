# Bugs to report upstream

Found while tightening lint and compiler settings in this fork, and while reviewing that change. Each one exists in `upstream/main` at `ee56203` (0.14.0-beta), and the fork's `main` contains a fix for each.

## How to fix a bug listed here

- **Branch from `upstream/main`**, not from the fork's `main`, which carries changes that do not go upstream. Put one bug in each branch, with only its fix and test.
- **Fix the root cause, not the symptom.** Find why the bad state is possible, and fix it there.
  - Before calling it fixed, try other inputs that share the cause. Item 6 first got separate fixes for IPv6 addresses and for ports. Both left `user@host` sending credentials to another host, because the endpoint itself was never validated.
  - Check that the fix does not make another input worse.
  - If part of the cause has to stay, write down the limit here.
- **Keep the change minimal.** Leave out refactoring the fix does not need.
- **Prove it.** The new test must fail on `upstream/main` and pass with the fix.

Opening a pull request upstream needs a contributor license agreement with Arista. The process was asked about in [#57](https://github.com/aristanetworks/eos-mcp-server/issues/57).

## 1. An eAPI call never settles when the connection drops mid-response

- **Fix branch:** `fix/eapi-dropped-response`
- **Upstream issue:** [#57](https://github.com/aristanetworks/eos-mcp-server/issues/57)
- **Severity:** high. The tool call hangs, `readTimeoutMs` does not end it, and a read keeps its per-device eAPI slot for the life of the process. Only `overallOperationTimeoutMs` (unset by default) or client cancellation ends the call, and neither frees the slot. After `deviceConcurrency` (3) such drops, every later read of that device waits forever, even once the device is healthy. The `probe` command exits with code 0 and no output.
- **Where:** `NodeHttpsEapiTransport.postJson` in `src/eapi/transport.ts`.
- **Cause:** only `data` and `end` are handled on the response. When the peer closes the socket before the body is complete, Node emits `error` (`ECONNRESET`, "aborted") on the response, not on the request, and `end` never fires. When the timeout later aborts the signal, `request.destroy()` acts on an already destroyed request, so its `error` handler does not run either.
- **Reproduce:** serve HTTPS that sends `200`, `Content-Length: 1000` and a few body bytes, then destroys the socket after 100 ms. Call `EapiClient.runShowCommands` with `timeoutMs: 1000`.
- **Observed:** still pending after 6 s. **Expected:** `eapi_transport_error` when the connection drops.
- **Suggested fix:** add `response.on("error", rejectOnce)`. With that line, the same reproduction rejects after about 0.1 s with `eapi_transport_error ... aborted`.
- **Verified:** Node 26.15.0 on Windows, against a local server. Three dropped reads left `read_active_count` at 3 and the next read against a healthy server timed out; with the suggested fix the count was 0 and the next read succeeded.

## 2. `eos_get_facts` reports success for a malformed `show version` payload

- **Fix branch:** `fix/facts-array-payload`
- **Upstream issue:** not filed, [draft](upstream-issues/facts-array-payload.md)
- **Severity:** low.
- **Where:** `extractPrimaryPayload` in `src/facts/getFacts.ts`. `typeof first === "object"` also accepts an array.
- **Reproduce:** a reader that returns `output: []` for `show version`.
- **Observed:** `status: "success"` with only `inventory_hostname` in `facts`. **Expected:** `facts_payload_invalid`.
- **Suggested fix:** use the existing `isObject` helper.
- **Limit of the fix:** arrays only. An object without the expected fields still succeeds with those facts left out. Which fields to require needs evidence from real devices.

## 3. The inventory version error prints `[object Object]`

- **Fix branch:** `fix/inventory-version-message`
- **Upstream issue:** not filed, [draft](upstream-issues/inventory-version-message.md)
- **Severity:** low, message only.
- **Where:** `normalizeSimplifiedInventory` in `src/inventory/normalize.ts`, `String(value.version)`.
- **Reproduce:** `validate-inventory` on a simplified inventory with `version: {a: 1}`.
- **Observed:** `Unsupported simplified inventory version: [object Object]`.
- **Suggested fix:** use `JSON.stringify` except for numbers, because JSON has no NaN or Infinity.

## 4. `packageSmoke.test.ts` cannot run on Windows

- **Fix branch:** `fix/windows-package-smoke`
- **Upstream issue:** not filed, [draft](upstream-issues/windows-package-smoke.md)
- **Severity:** low, tests only.
- **Where:** `runCommand` in `test/packageSmoke.test.ts`.
- **Cause:** it calls `execFile("npm.cmd", ...)` without a shell, which current Node versions refuse with `spawn EINVAL`.
- **Observed:** the test fails on Windows before it packs anything.

## 5. A canonical host listed without vars first and with vars later is rejected

- **Fix branch:** `fix/canonical-host-order`
- **Upstream issue:** [#59](https://github.com/aristanetworks/eos-mcp-server/issues/59)
- **Severity:** medium. A valid Ansible inventory fails to load, depending only on the order of its groups.
- **Where:** `walkCanonicalGroup` in `src/inventory/normalize.ts`.
- **Cause:** the first mention stores `{}`. A later mention with vars is then treated as a second definition, although only one place defines vars.
- **Reproduce:** under `all.children`, group `a` with `hosts: {h1: }` followed by group `b` with `hosts: {h1: {ansible_host: 10.0.0.1}}`.
- **Observed:** `inventory_host_duplicate_definition: Canonical host h1 is defined with vars in multiple locations`. With the groups swapped, the same inventory is valid.
- **Suggested fix:** accept the later vars when the stored vars are empty.

## 6. The eAPI endpoint is never validated, so unusable or misdirected addresses pass

- **Fix branch:** `fix/endpoint-validation`
- **Upstream issue:** [#58](https://github.com/aristanetworks/eos-mcp-server/issues/58)
- **Severity:** medium.
- **Where:** `resolveEapiConnection` in `src/connection/resolveConnection.ts`.
- **Cause:** the URL is built as `https://${endpointHost}:${port}/...` and never checked, although startup validation already calls this function.
- **Observed:** `validate-inventory` accepts all of these.
  - `2001:db8::1` (no brackets), `10.0.0.1:8443`, `fe80::1%eth0`, or a port above 65535 (inventory or `defaultConnection`): every request fails with `Invalid URL`.
  - `user@host`: the URL points to `host`, so the request and its credentials go there. Checked on the built URL; nothing was sent.
- **Fix:** bracket IPv6 literals and reject an invalid endpoint with `connection_endpoint_invalid` where the URL is built.
- **Limit:** `validate-inventory --inventory-only` skips connection checks, so it does not report these.

## 7. Out-of-range read timeouts pass validation

- **Fix branch:** `fix/timer-range`
- **Upstream issue:** not filed, [draft](upstream-issues/read-timeout-range.md)
- **Severity:** low.
- **Timeout:** `readTimeoutMs` above 2147483647 overflows the Node timer to 1 ms, so with 3000000000 a read of a healthy server fails at once as "exceeded timeoutMs 3000000000". Suggested fix: apply the `MAX_TIMER_MS` bound that `src/config/diagnostics.ts` already uses to `readTimeoutMs` and `overallOperationTimeoutMs` in `src/config/schema.ts`. Both settings were reproduced.
