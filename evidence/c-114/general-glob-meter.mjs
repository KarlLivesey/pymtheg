// SPDX-License-Identifier: MIT
// Preserve each C-107 resolver invocation's counters during whole-index controls.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
const [file] = process.argv.slice(2);
let code = readFileSync(file, "utf8");
const anchor = "    const decided = (file) =>";
assert.equal(code.split(anchor).length, 2);
code = code.replace(
  anchor,
  `    globalThis.c114Meters ??= [];
    globalThis.c114Meters.push({report: globalThis.c107Report, stats: globalThis.c114Stats});
${anchor}`,
);
writeFileSync(file, code);
