// SPDX-License-Identifier: MIT
// A scratch-only instrumentation and counterfactual for the compiled resolver.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
let source = readFileSync(file, "utf8");
function patch(anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, `unexpected anchor: ${anchor}`);
  source = source.replace(anchor, () => replacement);
}
function before(anchor, prefix) {
  patch(anchor, prefix + anchor);
}

before(
  "    const decided = (file) =>",
  `    const c87 = { stages: {}, calls: 0, revisionClears: 0, running: null, last: null, completedRoots: 0, completedPrefix: [] };
    const c87RootHash = c87CreateHash("sha256");
    c87.rootDigest = () => c87RootHash.copy().digest("hex");
    (globalThis.__c87 ??= []).push(c87);
    const c87Cap = Number(process.env.C87_FIND_LIMIT ?? 0);
    const c87ImportCap = Number(process.env.C87_IMPORT_LIMIT ?? 0);
    const c87TryEarly = process.env.C87_MODE === "early" && !scopeAudit && !libraryAudit;
    let c87Stage, c87Stats, c87GlobSeen;
    const c87Keys = new Map();
    function c87Phase(phase) {
        c87Stage = phase;
        c87Stats = c87.stages[phase] ??= {
            calls: 0, computed: 0, standardUnsafe: 0, standardImports: 0,
            standardImportsCompleted: 0, resolveUse: 0, growingImportCuts: 0,
            globBases: 0, globBaseFinds: 0, repeatedGlobGuards: 0,
            trackedGlobGuards: 0, untrackedGlobBases: 0, maxSeen: 0,
            namespace: {}, states: {}, outcomes: {}, globOutcomes: {},
            earlyHits: 0, earlyStores: 0, revisionClears: 0
        };
    }
    function c87Inc(group, key) { group[key] = (group[key] ?? 0) + 1; }
    function c87Outcome(outcome, glob) {
        c87Inc(c87Stats.outcomes, outcome);
        if (glob) c87Inc(c87Stats.globOutcomes, outcome);
    }
    c87Phase("initial-setup");
`,
);
patch(
  "    function clearIncompleteLookups() {\n",
  "    function clearIncompleteLookups() {\n        c87.revisionClears++;\n        c87Stats.revisionClears++;\n",
);
patch(
  "        function resolveUse(l, suffix, namespace) {\n",
  "        function resolveUse(l, suffix, namespace) {\n            c87Stats.resolveUse++;\n",
);
patch(
  "            if (suffixes.some((length) => suffix.length > length)) {\n",
  "            if (suffixes.some((length) => suffix.length > length)) {\n                c87Stats.growingImportCuts++;\n",
);
patch(
  '                const imported = throughGlob(resolveUse({ ...l, targetName: l.targetName.replace(/::\\*$/, "") }, [], "type"));',
  `                c87Stats.globBases++;
                const c87OldGlob = c87GlobSeen;
                let imported;
                c87GlobSeen = seen;
                try {
                    imported = throughGlob(resolveUse({ ...l, targetName: l.targetName.replace(/::\\*$/, "") }, [], "type"));
                } finally {
                    c87GlobSeen = c87OldGlob;
                }`,
);
patch(
  '    function find(raw, loc, scope, ns = "any", seen = new Set(), allowGlobs = true, accessFrom = loc) {\n',
  `    function find(raw, loc, scope, ns = "any", seen = new Set(), allowGlobs = true, accessFrom = loc) {
        if (c87Cap && c87.calls === c87Cap) throw Error("C87_FIND_LIMIT");
        c87.calls++;
        c87Stats.calls++;
        c87Stats.maxSeen = Math.max(c87Stats.maxSeen, seen.size);
        c87Inc(c87Stats.namespace, ns);
        const c87Glob = c87GlobSeen === seen && ns === "type";
        if (c87Glob) c87Stats.globBaseFinds++;
        const c87Early = c87TryEarly && c87Stage === "standard-provenance";
        c87Inc(c87Stats.states, lookupFactsFinal ? "facts-final" : "before-facts-final");
`,
);
patch(
  "        const guard = baselineGuard;\n",
  `        const guard = baselineGuard;
        if (c87Glob) {
            const keys = c87Keys.get(c87Stage) ?? new Set();
            if (!c87Keys.has(c87Stage)) c87Keys.set(c87Stage, keys);
            if (keys.has(guard)) c87Stats.repeatedGlobGuards++;
            else if (keys.size < 4096) {
                keys.add(guard);
                c87Stats.trackedGlobGuards++;
            } else c87Stats.untrackedGlobBases++;
        }
`,
);
before(
  "            return cached;\n        }\n        const outer = activeLookup;",
  '            c87Outcome("complete-memo", c87Glob);\n',
);
patch(
  "        if (seen.has(guard)) {\n            if (lookupFactsFinal)",
  '        if (seen.has(guard)) {\n            c87Outcome("active-cycle", c87Glob);\n            if (lookupFactsFinal || c87Early)',
);
patch(
  "        if (seen.size > lookupDepth) {\n",
  '        if (seen.size > lookupDepth) {\n            c87Outcome("depth-cut", c87Glob);\n',
);
patch(
  "        const state = lookupFactsFinal\n",
  "        const state = (lookupFactsFinal || c87Early)\n",
);
patch(
  "        if (reused) {\n            deepestLookup",
  '        if (reused) {\n            c87Outcome("context-memo", c87Glob);\n            if (c87Early) c87Stats.earlyHits++;\n            deepestLookup',
);
before(
  "        const revision = lookupRevision;\n",
  "        c87Stats.computed++;\n",
);
// Keep complete-promotion behavior from the original early pass. Try only
// the context-sensitive entry, with the existing trace matcher and bounds.
patch(
  "(!!trace && trace.valid && [...trace.required].every((g) => g === guard));",
  "(lookupFactsFinal && !!trace && trace.valid && [...trace.required].every((g) => g === guard));",
);
before(
  "        if (result.complete && !stackFree) {\n",
  `        c87Outcome(result.complete ? (stackFree ? "computed-complete" : "computed-stack-sensitive") : "computed-incomplete", c87Glob);
`,
);
for (const spaces of [16, 12]) {
  const indent = " ".repeat(spaces);
  const prefix = "\n" + indent;
  const anchor =
    prefix +
    "if (trace.fits() && revision === lookupRevision)\n" +
    indent +
    "    incompleteLookups.set(stateKey,";
  patch(
    anchor,
    prefix +
      "if (trace.fits() && revision === lookupRevision && c87Early) c87Stats.earlyStores++;" +
      anchor,
  );
}
patch(
  "    function importedStandardName(file, scope, name) {\n        return ownerPlace",
  `    function importedStandardName(file, scope, name) {
        c87Stats.standardImports++;
        const c87ParentRoot = c87.running;
        c87.running = [file, scope, name];
        const c87Answer = ownerPlace`,
);
before(
  "    }\n    // E4: failed/unverified textual entries are unseen code.",
  `        c87Stats.standardImportsCompleted++;
        c87.last = { query: c87.running, answer: c87Answer };
        c87.running = c87ParentRoot;
        if (c87Stage === "standard-provenance" && !c87ParentRoot) {
            c87.completedRoots++;
            c87RootHash.update(JSON.stringify(c87.last)).update(String.fromCharCode(10));
            if (c87.completedPrefix.length < 128) c87.completedPrefix.push(c87.last);
            if (c87ImportCap && c87.completedRoots === c87ImportCap)
                throw Error("C87_IMPORT_LIMIT");
        }
        return c87Answer;
`,
);
patch(
  "    function standardUnsafe(entry, file, loc) {\n",
  "    function standardUnsafe(entry, file, loc) {\n        c87Stats.standardUnsafe++;\n",
);
for (const [anchor, phase] of [
  ["    const ecosystemSafe = new Set();", "standard-provenance"],
  ["    const unsafeStandardScopes = new Set();", "opacity-accumulation"],
  ["    helperReady = true;", "helper-stabilization"],
  ["    capturedMacroExports = captureExports(false);", "captured-exports"],
  ["    if (markPresence)\n", "post-export-decisions"],
]) {
  const clear =
    phase === "opacity-accumulation"
      ? "    if (c87TryEarly) clearIncompleteLookups();\n"
      : "";
  before(anchor, `${clear}    c87Phase(${JSON.stringify(phase)});\n`);
}
writeFileSync(
  file,
  'import { createHash as c87CreateHash } from "node:crypto";\n' + source,
);
