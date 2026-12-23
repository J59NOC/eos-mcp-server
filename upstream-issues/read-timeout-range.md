# readTimeoutMs above 2147483647 makes every read time out immediately

With `readTimeoutMs: 3000000000`, every read fails at once with `exceeded timeoutMs 3000000000`. Node shortens timers above 2147483647 ms to 1 ms. The top-level `overallOperationTimeoutMs` has the same problem.

**Fix:** apply the `MAX_TIMER_MS` limit from `src/config/diagnostics.ts` to both settings in `src/config/schema.ts`.

Reproduced on 0.14.0-beta (`ee56203`) with Node.js 26.15.0.
