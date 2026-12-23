# Unsupported inventory version error prints [object Object]

A simplified inventory with `version: {major: 2}` fails with `Unsupported simplified inventory version: [object Object]`, which hides the value.

**Fix:** in `normalizeSimplifiedInventory` (`src/inventory/normalize.ts`), print non-number values with `JSON.stringify`.

Reproduced on 0.14.0-beta (`ee56203`).
