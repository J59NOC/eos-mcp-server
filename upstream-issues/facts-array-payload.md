# eos_get_facts reports success when the show version payload is an array

If the `show version` output is an array, `eos_get_facts` returns `status: "success"` with no facts except `inventory_hostname`. It should fail with `facts_payload_invalid`, as it does for `null`.

**Cause:** `extractPrimaryPayload` (`src/facts/getFacts.ts`) checks `typeof first === "object"`, which is also true for arrays.

**Fix:** use the existing `isObject` helper.

Found by code review and reproduced with a stubbed reader on 0.14.0-beta (`ee56203`). I have not seen a device return this.
