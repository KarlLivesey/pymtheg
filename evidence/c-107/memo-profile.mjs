// SPDX-License-Identifier: MIT
// Apply to C-96 scratch output after instrument.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [directory] = process.argv.slice(2);
assert.ok(directory?.endsWith("/dist/graph/languages/rust"));

function patch(name, edits) {
  const file = join(directory, name);
  let code = readFileSync(file, "utf8");
  for (const [anchor, replacement] of edits) {
    assert.equal(
      code.split(anchor).length,
      2,
      `Expected one anchor: ${anchor}`,
    );
    code = code.replace(anchor, () => replacement);
  }
  writeFileSync(file, code);
}

patch("resolve.js", [
  [
    "    const limit = Number(process.env.C107_FIND_LIMIT);",
    `    const limit = Number(process.env.C107_FIND_LIMIT);
    const helperLimit = Number(process.env.C107_HELPER_PREFIX ?? 0);
    const probeReflect = process.env.C107_REFLECT_PROBE === "1";`,
  ],
  [
    "        stats.stages.push(stage);",
    `        stats.stages.push(stage);
        stage.lookup = {};
        stage.memo = {};
        globalThis.c107MemoStage = name;
        globalThis.c107MemoCounters = stage.memo;`,
  ],
  [
    "                if (stage.lastCompleted.length > 3) stage.lastCompleted.shift();",
    `                if (stage.lastCompleted.length > 3) stage.lastCompleted.shift();
                if (stage.name === "helper-stabilization" &&
                    stage.completed === helperLimit)
                    throw Error("C107_HELPER_LIMIT");`,
  ],
  [
    "    function recordGuard(guard, seen) {",
    `    function countLookup(key) {
        stage.lookup[key] = (stage.lookup[key] ?? 0) + 1;
    }
    function observedStore(trace, current) {
        const fits = trace.fits();
        if (!fits) countLookup(trace.valid ? "trace-too-large" : "trace-invalid");
        else if (!current) countLookup("revision-changed");
        return fits && current;
    }
    function recordGuard(guard, seen) {`,
  ],
  [
    "        const query = { file: loc.file, scope, raw, ns, ancestors: seen.size };",
    `        const query = { file: loc.file, scope, raw, ns, ancestors: seen.size };
        if (probeReflect && stage.name === "helper-stabilization" &&
            stage.completed === 1984 && stack.length === 0) {
            if (raw !== "reflect" || loc.file !== "crates/bevy_reflect/src/lib.rs" ||
                scope !== "" || ns !== "macro")
                throw Error("C107: unexpected lookup at the reflect boundary");
            const aliasFile = "crates/bevy_internal/src/lib.rs";
            const owners = ownerPlace(aliasFile, "");
            const closure = reachable(loc.crate.root);
            const inventory = {
                enabled: helperImportProviders?.has(raw) === true,
                table: [...table].filter(([key, symbols]) =>
                    /(?:\\|::)reflect$/.test(key) &&
                    symbols.some((symbol) => accepts(symbol, "macro"))).map(([key]) => key).sort(),
                associated: (associatedNames.get(raw) ?? []).filter((symbol) =>
                    accepts(symbol, "macro")).map(({ file }) => file).sort(),
                textual: [...textMacrosByFile].filter(([, { named }]) =>
                    named.has(raw)).map(([file]) => file).sort(),
                imports: [...importsByScope].filter(([, { explicit }]) =>
                    explicit.has(raw)).map(([scope]) => scope).sort(),
            };
            stats.providerProbe = {
                query, aliasFile, inventory, root: loc.crate.root,
                ownerRoots: owners.map(({ crate }) => crate.root).sort(),
                ownersUncertain: owners.some((owner) => owner.uncertain || owner.directoryUnverified),
                reachableRoots: [...closure].sort(),
                unknownReachable: [...closure].filter((path) =>
                    !roots.has(path) || roots.get(path).crate.dependencyGraphKnown === false).sort(),
                reachesAlias: owners.some(({ crate }) => closure.has(crate.root)),
            };
            throw Error("C107_PROVIDER_PROBE");
        }`,
  ],
  [
    "        if (cached && seen.size + cachedHeight <= lookupDepth) {",
    `        if (cached && seen.size + cachedHeight <= lookupDepth) {
            countLookup("complete-hit");`,
  ],
  [
    "        if (seen.has(guard)) {\n            if (lookupFactsFinal)",
    `        if (seen.has(guard)) {
            countLookup("cycle");
            if (lookupFactsFinal)`,
  ],
  [
    "        if (seen.size > lookupDepth) {",
    `        if (seen.size > lookupDepth) {
            countLookup("depth-cut");`,
  ],
  [
    "        if (reused) {\n            deepestLookup",
    `        if (reused) {
            countLookup("trace-hit");
            deepestLookup`,
  ],
  [
    "            result = lookupPath(name, loc, scope, ns, next, allowGlobs, accessFrom);",
    `            countLookup("evaluate");
            result = lookupPath(name, loc, scope, ns, next, allowGlobs, accessFrom);`,
  ],
  ...[16, 12].map((spaces) => {
    const indent = "\n" + " ".repeat(spaces);
    return [
      indent + "if (trace.fits() && revision === lookupRevision)",
      indent + "if (observedStore(trace, revision === lookupRevision))",
    ];
  }),
]);

const rejection = (expression, reason, indent = "            ") => [
  `if (${expression})\n${indent}    return false;`,
  `if (${expression}) {\n${indent}    countMemo("${reason}");\n${indent}    return false;\n${indent}}`,
];

patch("lookup-memo.js", [
  [
    "const traceLimit = 256;",
    `const traceLimit = 256;
const policy = process.env.C107_MEMO_POLICY ?? "stock";
if (!["stock", "lru", "wide"].includes(policy))
    throw Error("C107: invalid memo policy");
const inHelper = () => globalThis.c107MemoStage === "helper-stabilization";
function countMemo(key) {
    const counts = globalThis.c107MemoCounters;
    if (counts) counts[key] = (counts[key] ?? 0) + 1;
}`,
  ],
  rejection("seen.size + this.depth > lookupDepth", "reject-depth", "        "),
  rejection("!seen.has(key)", "reject-required"),
  rejection("this.excluded.has(key)", "reject-excluded"),
  rejection(
    "expansions.get(key)?.some((active) => active < length)",
    "reject-suffix",
  ),
  rejection(
    "!expansions.get(key)?.some((active) => active < length)",
    "reject-shorter-suffix",
  ),
  [
    `        return this.entries
            .get(key)
            ?.find((entry) => entry.trace.matches(seen, expansions));`,
    `        const variants = this.entries.get(key);
        if (!variants) {
            countMemo("missing-key");
            return;
        }
        const found = variants.find((entry) => entry.trace.matches(seen, expansions));
        countMemo(found ? "hit" : "no-matching-variant");
        if (found && policy === "lru" && inHelper()) {
            const index = variants.indexOf(found);
            if (index !== variants.length - 1) variants.push(...variants.splice(index, 1));
        }
        return found;`,
  ],
  [
    "        const variants = this.entries.get(key);\n        if (variants) {",
    `        countMemo("store");
        const variants = this.entries.get(key);
        if (variants) {`,
  ],
  [
    "            if (variants.length === reusableVariants)\n                variants.shift();",
    `            const limit = policy === "wide" && inHelper() ? 64 : reusableVariants;
            if (variants.length >= limit) {
                countMemo("evict-variant");
                variants.shift();
            }`,
  ],
  [
    "            if (this.entries.size === reusableEntries)\n                this.entries.delete(this.entries.keys().next().value);",
    `            if (this.entries.size === reusableEntries) {
                countMemo("evict-key");
                this.entries.delete(this.entries.keys().next().value);
            }`,
  ],
  [
    "    clear() {\n        this.entries.clear();",
    '    clear() {\n        countMemo("clear");\n        this.entries.clear();',
  ],
]);
