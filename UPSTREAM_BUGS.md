# Bugs to report upstream

Found while tightening lint and compiler settings in this fork, and while reviewing that change. Each one exists in `upstream/main` at `ee56203` (0.14.0-beta). Only items 2 and 3 are fixed in this fork's lint branch. Each upstream fix goes in its own branch from `upstream/main`.

## 1. An eAPI call never settles when the connection drops mid-response

- **Severity:** high. The tool call hangs, `readTimeoutMs` does not end it, and a read keeps its per-device eAPI slot for the life of the process. Only `overallOperationTimeoutMs` (unset by default) or client cancellation ends the call, and neither frees the slot. After `deviceConcurrency` (3) such drops, every later read of that device waits forever, even once the device is healthy. The `probe` command exits with code 0 and no output.
- **Where:** `NodeHttpsEapiTransport.postJson` in `src/eapi/transport.ts`.
- **Cause:** only `data` and `end` are handled on the response. When the peer closes the socket before the body is complete, Node emits `error` (`ECONNRESET`, "aborted") on the response, not on the request, and `end` never fires. When the timeout later aborts the signal, `request.destroy()` acts on an already destroyed request, so its `error` handler does not run either.
- **Reproduce:** serve HTTPS that sends `200`, `Content-Length: 1000` and a few body bytes, then destroys the socket after 100 ms. Call `EapiClient.runShowCommands` with `timeoutMs: 1000`.
- **Observed:** still pending after 6 s. **Expected:** `eapi_transport_error` when the connection drops.
- **Suggested fix:** add `response.on("error", rejectOnce)`. With that line, the same reproduction rejects after about 0.1 s with `eapi_transport_error ... aborted`.
- **Verified:** Node 26.15.0 on Windows, against a local server. Three dropped reads left `read_active_count` at 3 and the next read against a healthy server timed out; with the suggested fix the count was 0 and the next read succeeded.

## 2. `eos_get_facts` reports success for a malformed `show version` payload

- **Severity:** low.
- **Where:** `extractPrimaryPayload` in `src/facts/getFacts.ts`. `typeof first === "object"` also accepts an array.
- **Reproduce:** a reader that returns `output: []` for `show version`.
- **Observed:** `status: "success"` with only `inventory_hostname` in `facts`. **Expected:** `facts_payload_invalid`.
- **Suggested fix:** use the existing `isObject` helper. The fork's lint branch already does.

## 3. The inventory version error prints `[object Object]`

- **Severity:** low, message only.
- **Where:** `normalizeSimplifiedInventory` in `src/inventory/normalize.ts`, `String(value.version)`.
- **Reproduce:** `validate-inventory` on a simplified inventory with `version: {a: 1}`.
- **Observed:** `Unsupported simplified inventory version: [object Object]`.
- **Suggested fix:** use `JSON.stringify`. The fork's lint branch already does.

## 4. `packageSmoke.test.ts` cannot run on Windows

- **Severity:** low, tests only.
- **Where:** `runCommand` in `test/packageSmoke.test.ts`.
- **Cause:** it calls `execFile("npm.cmd", ...)` without a shell, which current Node versions refuse with `spawn EINVAL`.
- **Observed:** the test fails on Windows before it packs anything.

## 5. A canonical host listed without vars first and with vars later is rejected

- **Severity:** medium. A valid Ansible inventory fails to load, depending only on the order of its groups.
- **Where:** `walkCanonicalGroup` in `src/inventory/normalize.ts`.
- **Cause:** the first mention stores `{}`. A later mention with vars is then treated as a second definition, although only one place defines vars.
- **Reproduce:** under `all.children`, group `a` with `hosts: {h1: }` followed by group `b` with `hosts: {h1: {ansible_host: 10.0.0.1}}`.
- **Observed:** `inventory_host_duplicate_definition: Canonical host h1 is defined with vars in multiple locations`. With the groups swapped, the same inventory is valid.
- **Suggested fix:** accept the later vars when the stored vars are empty.

## 6. An IPv6 literal in `ansible_host` validates but can never connect

- **Severity:** medium.
- **Where:** `resolveEapiConnection` in `src/connection/resolveConnection.ts` builds `https://${endpointHost}:${port}/...` without brackets.
- **Reproduce:** `ansible_host: "2001:db8::1"`. `validate-inventory` reports the inventory as valid; `probe` fails with `eapi_transport_error ... Invalid URL`.
- **Workaround:** write the address as `"[2001:db8::1]"`.
- **Suggested fix:** add brackets when `isIP(endpointHost) === 6`.

## 7. Out-of-range ports and timeouts pass validation

- **Severity:** low.
- **Port:** `ansible_httpapi_port: 70000` validates, then every call fails with `Invalid URL`. Suggested fix: limit it to 65535 in `src/inventory/varValidation.ts`.
- **Timeout:** `readTimeoutMs` above 2147483647 overflows the Node timer to 1 ms, so with 3000000000 a read of a healthy server fails at once as "exceeded timeoutMs 3000000000". Suggested fix: apply the `MAX_TIMER_MS` bound that `src/config/diagnostics.ts` already uses to `readTimeoutMs` and `overallOperationTimeoutMs` in `src/config/schema.ts`. The second setting was not tested.
