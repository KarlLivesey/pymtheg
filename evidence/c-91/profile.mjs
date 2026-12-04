// SPDX-License-Identifier: MIT
// Run after C-87 and C-90 instrumentation on a scratch copy of the compiled Rust resolver.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
const [file, mode] = process.argv.slice(2);
assert.ok(file.endsWith("/probe/dist/graph/languages/rust/resolve.js"));
assert.ok(mode === undefined || ["--site", "--inventory", "--bypass"].includes(mode));
let code = readFileSync(file, "utf8");
function patch(anchor, insert) {
  assert.equal(code.split(anchor).length, 2, anchor);
  code = code.replace(anchor, () => insert + anchor);
}
patch("    const decided = (file) =>", `
    let c91Part = "presence", c91Depth = 0;
    const c91 = c87.c91 = { stages: {}, topRoots: [] };
`);
for (const [anchor, part] of [
  ["    const scopedMembers = (s) =>", "impl-owner-map"],
  ["    const unknownCache = new Map();", "remaining-setup"],
  ["    for (const l of permutation", "link-decisions"]
]) patch(anchor, '    c91Part = ' + JSON.stringify(part) + ';\n');
const declaration = '    function find(raw, loc, scope, ns = "any", seen = new Set(), allowGlobs = true, accessFrom = loc) {\n';
assert.equal(code.split(declaration).length, 2);
code = code.replace(declaration, () => declaration + `
        if (c87Stage !== "post-export-decisions" || c91Depth)
            return c91Find(raw, loc, scope, ns, seen, allowGlobs, accessFrom);
        const stage = c91.stages[c91Part] ??= { roots: 0, complete: 0, entries: 0, globBases: 0 };
        const entries = c87.calls, globs = c87Stats.globBases;
        stage.roots++;
        let cut = false;
        c91Depth++;
        try {
            const result = c91Find(raw, loc, scope, ns, seen, allowGlobs, accessFrom);
            stage.complete++;
            return result;
        } catch (error) {
            cut = true;
            throw error;
        } finally {
            c91Depth--;
            const calls = c87.calls - entries, globBases = c87Stats.globBases - globs;
            stage.entries += calls;
            stage.globBases += globBases;
            const roots = c91.topRoots;
            if (roots.length < 12 || calls > roots.at(-1).entries) {
                const key = c87CreateHash("sha256")
                    .update(JSON.stringify([loc.file, loc.scope, scope, raw, ns, allowGlobs])).digest("hex");
                roots.push({
                    stage: c91Part, ordinal: stage.roots, key, cut, entries: calls, globBases, namespace: ns,
                    name: /^(?:[a-zA-Z_][a-zA-Z_0-9]*::)*[a-zA-Z_][a-zA-Z_0-9]*$/.test(raw) ? raw : null
                });
                roots.sort((a, b) => b.entries - a.entries);
                roots.length = Math.min(12, roots.length);
            }
        }
    }
` + declaration.replace("function find(", "function c91Find("));
if (mode) {
  patch('    let c91Part = "presence", c91Depth = 0;', "    let c91Caller = null;\n");
  patch("            const trait = data(impl).trait\n", '            c91Caller = "impl-trait";\n');
  patch("            const ex = expandType(implType", '            c91Caller = "expand-self";\n');
  patch('            const targets = find(targetName, ex.loc, ex.scope, "type");', '            c91Caller = "impl-self";\n');
  patch("                    name: /", `                    caller: c91Caller, file: /^[a-zA-Z0-9_./-]+\\.rs$/.test(loc.file) && !loc.file.startsWith("/") ? loc.file : null,
`);
}
if (mode === "--inventory" || mode === "--bypass") {
  patch("        const entries = c87.calls, globs = c87Stats.globBases;", `        if (c91Part === "impl-owner-map" && stage.roots + 1 === 7121 &&
            raw === "Default" && ns === "type" && loc.file === "parquet/src/compression.rs") {
            const checkouts = reachable(loc.crate.root);
            const aliasOwners = Array.from(importsByScope.values()).flatMap(({ explicit }) =>
                (explicit.get("Default") ?? []).map((link) => ({
                    path: link.file,
                    ownerRoots: ownerPlace(link.file, str(data(link).scope)).map((place) => place.crate.root)
                }))
            );
            c91.inventory = {
                startRoot: loc.crate.root,
                namespace: ns, libraryLookup, scopeMode, dependencyGraphKnown,
                reachableRootsCount: checkouts.size,
                aliases: aliasOwners.map((row) => ({
                    ...row, reachable: row.ownerRoots.filter((root) => checkouts.has(root))
                })),
                tableTypeEntries: Array.from(table).filter(([key]) => /(?:\\||::)Default$/.test(key))
                    .flatMap(([, entries]) => entries).filter((entry) => accepts(entry, "type")).length,
                associatedTypeEntries: (associatedNames.get("Default") ?? []).filter((entry) => accepts(entry, "type")).length,
                dependencyEdgesNamedDefault: Array.from(roots.values())
                    .flatMap((place) => place.crate.dependencies ?? []).filter((edge) => edge.name === "Default").length
            };
        }
`);
}
if (mode === "--bypass") {
  const anchor = "            const result = c91Find(raw, loc, scope, ns, seen, allowGlobs, accessFrom);";
  assert.equal(code.split(anchor).length, 2, anchor);
  code = code.replace(anchor, () => `            const bypass = c91Part === "impl-owner-map" && stage.roots === 7121 && c91Caller === "impl-trait" &&
                raw === "Default" && loc.file === "parquet/src/compression.rs" && loc.crate.root === "parquet/src/lib.rs" &&
                !libraryLookup && scopeMode === "baseline";
            if (bypass) c91.bypassed = { root: stage.roots, callsBefore: c87.calls, name: raw, caller: c91Caller, file: loc.file };
            const result = bypass ? { symbols: [], complete: false } : c91Find(raw, loc, scope, ns, seen, allowGlobs, accessFrom);`);
}
writeFileSync(file, code);
