// SPDX-License-Identifier: MIT
// Apply after C-87's instrumentation, only to a scratch copy of dist.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
let code = readFileSync(file, "utf8");
function before(anchor, insertion) {
  assert.equal(code.split(anchor).length, 2, anchor);
  code = code.replace(anchor, () => insertion + anchor);
}

before("    const decided = (file) =>", "    const c90Promotion = {};\n");
before(
  "    function importedStandardName(file, scope, name) {",
  `    const c90Mode = process.env.C90_MODE ?? "shadow";
    const c90Range = process.env.C90_RANGE ?? "first-pass";
    const c90OpacityLimit = Number(process.env.C90_OPACITY_LIMIT ?? 0);
    const c90OpacityHash = c87CreateHash("sha256");
    const c90Watch = process.env.C90_WATCH ?? "assert_eq";
    const c90Ordinal = Number(process.env.C90_ORDINAL ?? 19300);
    const c90SafeName = /^[a-zA-Z_][a-zA-Z_0-9]*$/;
    // Count exact names from actual lookup indexes, disregarding access,
    // configuration and placement. Retain every explicit spelling.
    const c90Names = new Map();
    function c90Record(name, source) {
        let sources = c90Names.get(name);
        if (!sources) c90Names.set(name, sources = {});
        c87Inc(sources, source);
    }
    for (const [key, entries] of table) {
        const name = /(?:\\||::)([a-zA-Z_][a-zA-Z_0-9]*)$/.exec(key)?.[1];
        if (!name) continue;
        for (const symbol of entries) {
            if (!accepts(symbol, "macro")) continue;
            if (data(symbol).namespaceUnverified) c90Record(name, "table-unverified");
            if (data(symbol).semanticKind === "macro") c90Record(name, "table-semantic-macro");
            if (data(symbol).macroRules) c90Record(name, "table-macro-rules");
            if (!data(symbol).namespaceUnverified && data(symbol).semanticKind !== "macro" &&
                !data(symbol).macroRules) c90Record(name, "table-other");
        }
    }
    for (const [name, entries] of associatedNames)
        if (entries.some((s) => accepts(s, "macro"))) c90Record(name, "associated");
    for (const { named } of textMacrosByFile.values())
        for (const name of named.keys()) c90Record(name, "textual");
    for (const { explicit } of importsByScope.values())
        for (const name of explicit.keys()) c90Record(name, "explicit");
    // A terminal checkout dependency can return the unit under an edge
    // spelling different from its symbol name. Refuse the pre-check entirely
    // for a snapshot with a macro-accepted unit, including future metadata.
    const c90Units = [...units.values()].filter((s) => accepts(s, "macro")).length;
    const c90 = c87.c90 = {
        mode: c90Mode, range: c90Range, name: c90Watch,
        sources: c90Names.get(c90Watch) ?? {}, macroUnits: c90Units,
        failedFiles: failedFiles.size, internalFailures: internalFailures.size,
        queried: 0, eligible: 0, skipped: 0, checked: 0, positive: 0, eligibleNames: {},
        positiveSources: {}, unsafeGuards: {}, expansionRebinds: {},
        skippedStages: {}, checkedStages: {}, opacityCompleted: 0,
        get opacityDigest() { return c90OpacityHash.copy().digest("hex"); },
        tracked: null, promotion: c90Promotion, beforeFirstClear: null, afterFirstClear: null,
    };
    const c90Cache = () => ({
        complete: memo.size, unproved: unprovedImports.size,
        observedGuards: observedIncompleteGuards.size,
        observedProofs: observedImportProofs.size, revision: lookupRevision,
        cuts: cycleCuts,
    });
    function c90Eligible(name) {
        const phase = c87Stage === "standard-provenance" ||
            (c90Range === "two-passes" && c87Stage === "opacity-accumulation");
        return phase && !lookupFactsFinal &&
            !scopeAudit && !libraryAudit && !libraryLookup &&
            !macroIdentityFlavor && !macroIdentityProbe &&
            !activeLookup && !activeMacroImports.length &&
            !c90Units && c90SafeName.test(name) &&
            !["_", "self", "super", "crate"].includes(name) && !c90Names.has(name);
    }
    function c90Guard(name, result) {
        if (result && c87Stage === "standard-provenance")
            c87Inc(c90.unsafeGuards, name);
        return result;
    }
`,
);
const answer =
  "        const c87Answer = ownerPlace(file, scope).some((loc) => {";
before(
  answer,
  `        const c90Early = c87Stage === "standard-provenance" && !c87ParentRoot;
        const c90Absent = c90Eligible(name);
        if (c90Early) {
            c90.queried++;
            if (c90Absent) {
                c90.eligible++;
                c87Inc(c90.eligibleNames, name);
            }
            if (c90.queried === c90Ordinal) c90.tracked = {
                ordinal: c90.queried, name, absent: c90Absent,
                sha256: c87CreateHash("sha256").update(JSON.stringify(c87.running)).digest("hex"),
                callsBefore: c87.calls, cacheBefore: c90Cache(),
            };
        }
        const c90Skipped = c90Absent && c90Mode === "negative";
        if (c90Skipped) {
            c90.skipped++;
            c87Inc(c90.skippedStages, c87Stage);
        }
`,
);
code = code.replace(answer, () =>
  answer.replace("= ownerPlace", "= !c90Skipped && ownerPlace"),
);
before(
  "        c87Stats.standardImportsCompleted++;",
  `        if (c90Absent && !c90Skipped) {
            c90.checked++;
            c87Inc(c90.checkedStages, c87Stage);
            if (c87Answer) throw Error("C-90 absent-provider counterexample");
        }
        if (c87Stage === "opacity-accumulation" && !c87ParentRoot) {
            c90OpacityHash.update(JSON.stringify({ query: c87.running, answer: c87Answer }))
                .update(String.fromCharCode(10));
            c90.opacityCompleted++;
        }
        if (c90Early && c87Answer) c90.positive++;
        if (c90Early && c90.queried === c90Ordinal) Object.assign(c90.tracked, {
            answer: c87Answer, callsAfter: c87.calls, cacheAfter: c90Cache(),
        });
`,
);
before(
  "        return c87Answer;",
  `        if (c87Stage === "opacity-accumulation" && !c87ParentRoot &&
            c90OpacityLimit && c90.opacityCompleted === c90OpacityLimit)
            throw Error("C87_IMPORT_LIMIT");
`,
);
before(
  '    c87Phase("opacity-accumulation");',
  "    c90.afterFirstClear = c90Cache();\n",
);
before(
  "    memo.clear();\n    unprovedImports.clear();\n" +
    "    if (c87TryEarly) clearIncompleteLookups();",
  `    c90.beforeFirstClear = c90Cache();
`,
);
const standardUnsafe =
  /    function standardUnsafe\(entry, file, loc\) \{\n([\s\S]*?)\n    \}/;
assert.match(code, standardUnsafe);
code = code.replace(standardUnsafe, (original) => {
  const guards = [
    ["!standardAvailable(entry, { ...loc, file })", "unavailable"],
    [
      'visiblePrefixes.has(entry.name.replace(/^::/, "").split("::")[0])',
      "qualified-prefix",
    ],
    ["visibleMacroNames.has(standardMacroName(entry.name))", "visible-macro"],
    [
      "textualStandardBinding(standardMacroName(entry.name), entry, file, loc)",
      "textual",
    ],
    [
      "ownerPlace(file, entry.scope).some((p) => p.noImplicitPrelude)",
      "no-prelude",
    ],
  ];
  let traced = original;
  for (const [condition, label] of guards) {
    assert.ok(traced.includes(condition), condition);
    traced = traced.replace(
      condition,
      () => `c90Guard("${label}", ${condition})`,
    );
  }
  return traced;
});
const direct =
  "if (!explicit.every((l) => importBindsNoMacro(l, name, loc, local)))";
assert.equal(code.split(direct).length, 2, direct);
code = code.replace(
  direct + "\n                        return true;",
  `${direct} {
                        if (c90Early) c87Inc(c90.positiveSources, "nearest-explicit");
                        return true;
                    }`,
);
assert.ok(code.includes('c87Inc(c90.positiveSources, "nearest-explicit")'));
before(
  '            const found = find(name, loc, scope, "macro");\n            return (',
  "",
);
code = code.replace(
  '            const found = find(name, loc, scope, "macro");\n            return (',
  `            const found = find(name, loc, scope, "macro");
            if (c90Early && found.symbols.length) c87Inc(c90.positiveSources, "lookup-symbol");
            if (c90Early && !resolved && found.possibleImportNames?.includes(name))
                c87Inc(c90.positiveSources, "possible-import-name");
            return (`,
);
before(
  "            lookupHeights.set(result, height);",
  `            c87Inc(c90Promotion, c87Stage);
`,
);
const rebound =
  '    const rebound = (name, uses) => uses.has("*") || uses.has(name.replace(/^::/, "").split("::")[0]);';
assert.equal(code.split(rebound).length, 2, rebound);
code = code.replace(
  rebound,
  `    const rebound = (name, uses) => {
        const wildcard = uses.has("*");
        const hit = wildcard || uses.has(name.replace(/^::/, "").split("::")[0]);
        if (hit) c87Inc(c90.expansionRebinds, wildcard ? "wildcard" : "named");
        return hit;
    };`,
);
writeFileSync(file, code);
