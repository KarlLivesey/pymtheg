// SPDX-License-Identifier: MIT
// Scratch compiled copy only. Run after c-107/instrument.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
const [file] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
let code = readFileSync(file, "utf8");
const anchor = "            const perGlob = globs.map((l) => {";
assert.equal(code.split(anchor).length, 2);
code = code.replace(
  anchor,
  `${anchor}
                // loc carries the current placement and applicable site guards.
                // Read only conditions already present in the lookup key.
                const gates = [...(loc.conditions ?? []),
                    ...conditionsFor(l, loc.crate.root)];
                globalThis.c114Stats.tested++;
                if (!possible(gates)) {
                    globalThis.c114Stats.skipped++;
                    return empty();
                }`,
);
const init = "    const decided = (file) =>";
assert.equal(code.split(init).length, 2);
code = code.replace(
  init,
  "    globalThis.c114Stats = { tested: 0, skipped: 0 };\n" + init,
);
writeFileSync(file, code);
