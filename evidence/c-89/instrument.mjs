// SPDX-License-Identifier: MIT
// Observation only on a copied compiled candidate in scratch.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file, limit] = process.argv.slice(2);
const cap = Number(limit);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
assert.ok(Number.isSafeInteger(cap) && cap > 0);
let text = readFileSync(file, "utf8");
function insert(anchor, before, after = "") {
  assert.equal(text.split(anchor).length, 2, anchor);
  text = text.replace(anchor, () => before + anchor + after);
}
insert(
  "    const decided = (file) =>",
  `    const c89Stages = {};
    let c89Calls = 0, c89Stage, c89Stats;
    function c89Phase(stage) {
        c89Stage = stage;
        c89Stats = c89Stages[stage] = { find: 0, use: 0, glob: 0, computed: 0, cycles: 0,
            completeHits: 0, contextualHits: 0, standard: 0, maxDepth: 0, early: 0, final: 0 };
    }
    function c89Report(event) {
        console.error(JSON.stringify({ c89: event, stage: c89Stage, calls: c89Calls, stages: c89Stages }));
    }
    c89Phase("setup");
`,
);
insert(
  '    function find(raw, loc, scope, ns = "any", seen = new Set(), allowGlobs = true, accessFrom = loc) {\n',
  "",
  `        if (c89Calls === ${cap}) {
            c89Report("find-limit");
            throw Error("C-89 diagnostic find limit");
        }
        c89Calls++;
        c89Stats.find++;
        c89Stats.maxDepth = Math.max(c89Stats.maxDepth, seen.size);
        if (earlyLookupEpoch) c89Stats.early++;
        if (lookupFactsFinal) c89Stats.final++;
        if (c89Calls % 1000000 === 0) c89Report("checkpoint");
`,
);
insert(
  "        function resolveUse(l, suffix, namespace) {\n",
  "",
  "            c89Stats.use++;\n",
);
insert(
  "            const perGlob = globs.map((l) => {\n",
  "",
  "                c89Stats.glob++;\n",
);
insert(
  "            return cached;\n        }\n        const outer = activeLookup;",
  "            c89Stats.completeHits++;\n",
);
insert(
  "        if (seen.has(guard)) {\n",
  "",
  "            c89Stats.cycles++;\n",
);
insert("        if (reused) {\n            deepestLookup", "");
text = text.replace(
  "        if (reused) {\n            deepestLookup",
  "        if (reused) {\n            c89Stats.contextualHits++;\n            deepestLookup",
);
insert(
  "        const revision = lookupRevision;\n",
  "        c89Stats.computed++;\n",
);
insert(
  "    function standardUnsafe(entry, file, loc) {\n",
  "",
  "        c89Stats.standard++;\n",
);
for (const [anchor, phase] of [
  ["    const ecosystemSafe = new Set();", "standard-provenance"],
  ["    const unsafeStandardScopes = new Set();", "opacity-accumulation"],
  ["    helperReady = true;", "helper-stabilization"],
  ["    capturedMacroExports = captureExports(false);", "captured-exports"],
  ["    if (markPresence)\n", "post-export"],
]) {
  insert(
    anchor,
    `    c89Report("phase-boundary");\n    c89Phase("${phase}");\n`,
  );
}
writeFileSync(file, text);
