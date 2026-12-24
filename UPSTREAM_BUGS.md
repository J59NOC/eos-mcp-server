# Bugs to report upstream

Found while tightening lint and compiler settings in this fork, and while reviewing that change. Each one exists in `upstream/main` at `ee56203` (0.14.0-beta). The fork's `main` contains a fix for all of them.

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
- **Verified:** Node 26.15.0 on Windows, against a local server. Three dropped reads left `read_active_count` at 3 and the next read against a healthy server timed out; with the suggested fix the count was 0 and the next read succeeded. Also on cEOS 4.37.0F, by killing its web server in the middle of a `show vlan` response: still pending after 16 s, with `read_active_count` at 1. With the fix, the call failed after about 2 s.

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
- **Verified:** an IPv6 address with cEOS 4.37.0F. It fails with `Invalid URL` before the fix and works after it. The other values were not tried with a device.
- **Limit:** `validate-inventory --inventory-only` skips connection checks, so it does not report these.

## 7. Out-of-range read timeouts pass validation

- **Fix branch:** `fix/timer-range`
- **Upstream issue:** not filed, [draft](upstream-issues/read-timeout-range.md)
- **Severity:** low.
- **Timeout:** `readTimeoutMs` above 2147483647 overflows the Node timer to 1 ms, so with 3000000000 a read of a healthy server fails at once as "exceeded timeoutMs 3000000000". Suggested fix: apply the `MAX_TIMER_MS` bound that `src/config/diagnostics.ts` already uses to `readTimeoutMs` and `overallOperationTimeoutMs` in `src/config/schema.ts`. Both settings were reproduced.

## 8. The inventory name `all` can be reused, which drops a read denial

- **Fix branch:** `fix/reserved-all-name`
- **Upstream issue:** not filed
- **Severity:** medium. It fails open, but only for an unusual inventory. Ansible itself rejects the first case below.
- **Where:** `normalizeCanonicalInventory` and `walkCanonicalGroup` in `src/inventory/normalize.ts`.
- **Cause:** `all` is an implicit group, but only `groups.all` in the simplified schema is checked against it. The canonical path deletes any group named `all` after parsing, and the collision check does not know the implicit group.
- **Observed:**
  - `all.children.all` with `vars: {mcp_read_allowed: false}`: the variables are dropped without a message and reads of its hosts succeed.
  - A host named `all`, in either schema: the target `all` resolves to that one host instead of every host.
- **Fix:** reject the child group with `inventory_group_reserved` and the host with `inventory_name_collision`.

## 9. The code and guidance of a failed call never reach the MCP client

- **Fix branch:** `fix/request-error-details`
- **Upstream issue:** [#63](https://github.com/aristanetworks/eos-mcp-server/issues/63)
- **Severity:** medium. It affects every tool that can fail as a whole. Per-device failures are not affected.
- **Where:** `startMcpServer` in `src/mcp/createServer.ts`.
- **Cause:** tool handlers throw `AppError`, and the MCP SDK builds the error result from the message alone. `code` and `details.guidance` are lost.
- **Reproduce:** call `eos_run_show` with an unknown target, or with output above `maxResponseSizeBytes`.
- **Observed:** the result is only a text such as `Unknown inventory target ghost`. The README says an oversized result is rejected "with narrowing guidance". **Expected:** `error_code`, `message` and `guidance`.
- **Fix:** build the error result where the tools are registered. Only `guidance` is taken from `details`, because `details` can hold device data.
- **Verified:** an unknown target and an oversized result with cEOS 4.37.0F. Before the fix, both return only the message. After it, both return the code, and the oversized result also returns the guidance.
- **Compatibility:** the text of a failed call changes from the bare message to JSON that contains it.
- **Limit:** arguments that do not match a tool's input schema are rejected inside the SDK and still have a message only.

## 10. A `!vault` value is sent to the device as the literal password

- **Fix branch:** `fix/unresolved-yaml-tags`
- **Upstream issue:** [#62](https://github.com/aristanetworks/eos-mcp-server/issues/62)
- **Severity:** medium. `validate-inventory` reports the inventory as valid, then every login sends the encrypted text as the password and fails.
- **Where:** `parseInventoryDocument` in `src/inventory/parse.ts`; the same call is in `src/config/loadConfig.ts`.
- **Cause:** the YAML parser only warns about a tag it does not know and keeps the raw text. The warnings are never read. Any unknown tag (`!vault-encrypted`, `!env`) and any connection variable is affected.
- **Observed:** a local server received `admin:$ANSIBLE_VAULT;1.1;AES256...` as the credentials.
- **Fix:** keep such a value apart from ordinary strings and reject it where it is used, with `connection_var_tag_unsupported`. Rejecting it for the whole file would break shared Ansible inventories that use `!vault` for variables the server never reads, or for hosts it never connects to. `!unsafe` keeps its text.
- **Verified:** cEOS 4.37.0F rejects the login with HTTP 401 and `Bad username/password combination`. With the fix, the server does not start.
- **Limits:**
  - Vault values are not decrypted. An inventory that sets both `ansible_password: !vault` and `mcp_password_env` for a host is still rejected, as two password sources always were, now with the tag error.
  - `validate-inventory --inventory-only` skips connection checks, so it does not report these.
  - On a host that denies reads, the tag error is skipped at startup, and any later error on the same host is not reported.
  - Two groups at the same depth with different `!vault` values no longer count as a conflict, because only the tag is kept. A read-allowed EOS host is still rejected if the value is used.

## 11. The password is printed when `ansible_password` has the wrong type

- **Fix branch:** `fix/password-in-type-error`
- **Upstream issue:** [#61](https://github.com/aristanetworks/eos-mcp-server/issues/61)
- **Severity:** medium. The message goes to stderr, which MCP clients write to log files, and to the output of `validate-inventory`, which often runs in CI.
- **Where:** `addTypeError` in `src/inventory/varValidation.ts`.
- **Cause:** the error for a wrong type includes the value of every variable, and `ansible_password` is no exception.
- **Reproduce:** `ansible_password: 12345678` without quotes. YAML reads it as a number, which is rejected.
- **Observed:** `got ansible_password=12345678`. **Expected:** an error without the value.
- **Fix:** show the type of the value, as in `got ansible_password=<hidden number>`.
- **Limit:** only `ansible_password` is hidden. The value of `mcp_password_env` is the name of an environment variable and is still printed, so a password written there by mistake is too.

## 12. A YAML syntax error prints the password on or next to that line

- **Fix branch:** `fix/yaml-error-source-text`
- **Upstream issue:** [#61](https://github.com/aristanetworks/eos-mcp-server/issues/61)
- **Severity:** medium, for the same reason as item 11. It is easier to hit: special characters in a password are a common reason for the syntax error.
- **Where:** `parseInventoryDocument` in `src/inventory/parse.ts`.
- **Cause:** with `prettyErrors`, the parser adds the line it fails on to its message, and the line above when the error is at the start of a line. Some messages also repeat a token or the name of an alias.
- **Reproduce:** `ansible_password: @Secret`, `*Secret`, `Sec: ret` or `"Secret`. A correct password is printed too when the next line is a duplicate key or has a wrong indentation.
- **Observed:** of 26 inventories with a mistake in or below the password, 21 printed it. This includes 3 cases of item 11.
- **Fix:** report the position and the parser's error code. Look for an unresolved alias before converting the document, because the conversion error contains its name. With items 11 and 12 fixed, none of the 26 prints the password.
- **Limits:**
  - The message no longer explains the error in words.
  - Errors about names and structural keys still print the name or the key.
  - Errors in the server config still quote its text. That file has no setting for a password.

## 13. An empty section makes a canonical inventory invalid

- **Fix branch:** `fix/empty-inventory-sections`
- **Upstream issue:** not filed
- **Severity:** medium. Ansible accepts the inventory, and this server does not start with it.
- **Where:** `normalizeCanonicalInventory` and `walkCanonicalGroup` in `src/inventory/normalize.ts`.
- **Cause:** YAML reads a key without a value as null, but only a missing key counts as empty.
- **Reproduce:** a group with `hosts:`, `vars:` or `children:` and nothing below it, or `all:` alone.
- **Observed:** `Canonical group leafs hosts must be a mapping/object`.
- **Fix:** treat null as empty for these keys.
- **Limits:**
  - Simplified inventories still reject an empty section. That format is this project's own, so Ansible does not say what it should mean.
  - Ansible also accepts a single name, as in `hosts: leaf1`. This is still rejected.

## 14. An inventory with 100 uses of one YAML anchor is rejected

- **Fix branch:** `fix/inventory-alias-limit`
- **Upstream issue:** not filed
- **Severity:** medium. An inventory with one alias per host stops working when it grows to 100 hosts.
- **Where:** `parseInventoryDocument` in `src/inventory/parse.ts`.
- **Cause:** the `yaml` package allows 100 uses by default, as a guard against documents that expand exponentially.
- **Reproduce:** 100 hosts with `ansible_user: *user`. With the locked `yaml` 2.8.3, `<<: *anchor` is not counted. With 2.9.1 it is.
- **Observed:** `Excessive alias count indicates a resource exhaustion attack`.
- **Fix:** raise the limit to 1,000,000. The count of nested aliases is multiplied, so such documents are still rejected.
- **Limits:** the time to resolve aliases grows faster than their number: 5,000 take about 0.15 s and 10,000 about 0.6 s. The server config keeps the default limit.

## 15. A `caFile` that cannot be used passes validation

- **Fix branch:** `fix/ca-file-validation`
- **Upstream issue:** not filed
- **Severity:** low. Every device request fails, but the server starts and `validate-inventory` reports no error.
- **Where:** `collectStartupConnectionValidationErrors` in `src/connection/validateStartupConnections.ts`.
- **Cause:** `NodeHttpsEapiTransport` opens the file only when it sends a request.
- **Reproduce:** a `caFile` path that does not exist, is a directory, or is not a PEM certificate.
- **Observed:** `eapi_transport_error` for every device. For a file without a certificate the message is about the device's certificate and does not mention `caFile`.
- **Fix:** read the file during the startup connection checks and fail with `connection_ca_file_invalid`. A certificate is required only when a host validates certificates, because the other hosts work without one.
- **Verified:** with the self-signed certificate of cEOS 4.37.0F as `caFile`, the new check passes and a connection that validates the certificate works.
- **Limits:**
  - Only the first certificate in the file is checked, and not whether it matches the devices.
  - `validate-inventory --inventory-only` and `probe` do not run these checks.

## 16. Unknown keys in `defaultConnection` are ignored

- **Fix branch:** `fix/default-connection-keys`
- **Upstream issue:** not filed
- **Severity:** low.
- **Where:** `serverConfigFileSchema` in `src/config/schema.ts`.
- **Cause:** this nested object is not `strict()`, unlike the config itself and `diagnostics`.
- **Reproduce:** `defaultConnection: {mcpValidateCert: false}`.
- **Observed:** the config loads and the setting has no effect. **Expected:** `config_schema_invalid`.
- **Compatibility:** a config with such a key starts today and must be corrected after the fix.

## 17. The word `json` in a command changes the error code

- **Fix branch:** `fix/json-error-classification`
- **Upstream issue:** not filed
- **Severity:** low. The error has the wrong code, and `auto` mode sends the failing command a second time.
- **Where:** `classifyJsonRpcError` in `src/eapi/client.ts`.
- **Cause:** EOS repeats the command in its message, as in `CLI command 1 of 1 'show ip route vrf JSON' failed: invalid command`. Any `json` in that message is read as "JSON output is unavailable".
- **Observed:** `json_output_unavailable` for an invalid command. **Expected:** `eapi_json_rpc_error`.
- **Fix:** remove the repeated command before looking at the message.
- **Limit:** the format of the message comes from responses recorded on cEOS 4.34.3M. vEOS and cEOS 4.37.0F use the same format. If another version words it differently, the old behaviour remains.
