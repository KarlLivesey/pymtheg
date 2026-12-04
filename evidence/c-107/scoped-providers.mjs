// SPDX-License-Identifier: MIT
// Run on a copied C-96 resolver. The verify mode keeps the original lookup.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file] = process.argv.slice(2);
assert.ok(file?.endsWith("/dist/graph/languages/rust/resolve.js"));
let code = readFileSync(file, "utf8");
function replace(anchor, replacement) {
  assert.equal(code.split(anchor).length, 2, `Expected one anchor: ${anchor}`);
  code = code.replace(anchor, () => replacement);
}

replace(
  "    let helperImportProviders;",
  `    let helperImportProviders;
    const scopedMode = process.env.C107_SCOPED_MODE ?? "verify";
    if (!["verify", "filter"].includes(scopedMode)) throw Error("C107: bad scope mode");
    const scopedStats = { mode: scopedMode, eligible: 0, checked: 0, skipped: 0, kept: {}, examples: [] };
    (globalThis.c107ScopedRuns ??= []).push(scopedStats);
    let aliasSources, globalMacroNames, placementEdges;
    const scopedClosures = new Map();
    function placementEdgesForLookup() {
        if (placementEdges) return placementEdges;
        // Every placement of a physical file can be visited when following a
        // captured type alias. A module symbol can lead to every recorded body.
        const files = new Map();
        const add = (file, root) => {
            const all = files.get(file) ?? new Set();
            all.add(root);
            files.set(file, all);
        };
        for (const place of places) {
            add(place.file, place.crate.root);
            if (place.parent) add(place.file, place.parent.crate.root);
        }
        for (const [key, declarations] of table) {
            const root = key.slice(0, key.indexOf("|"));
            for (const symbol of declarations) {
                add(symbol.file, root);
                for (const destination of modulePlaces.get(symbol.id) ?? [])
                    add(symbol.file, destination.crate.root);
                if (symbol.kind === "module" && data(symbol).unit)
                    add(symbol.file, symbol.file);
            }
        }
        placementEdges = new Map();
        for (const all of files.values()) {
            if (all.size < 2) continue;
            for (const root of all) {
                const edges = placementEdges.get(root) ?? new Set();
                for (const other of all) if (other !== root) edges.add(other);
                placementEdges.set(root, edges);
            }
        }
        return placementEdges;
    }
    function scopedClosure(root) {
        if (scopedClosures.has(root)) return scopedClosures.get(root);
        const edges = placementEdgesForLookup();
        const got = new Set();
        const pending = [root];
        while (pending.length) {
            const next = pending.pop();
            if (got.has(next)) continue;
            const crate = roots.get(next)?.crate;
            if (!crate || crate.dependencyGraphKnown === false) {
                scopedClosures.set(root, undefined);
                return;
            }
            got.add(next);
            for (const dependency of reachable(next))
                if (!got.has(dependency)) pending.push(dependency);
            for (const other of edges.get(next) ?? [])
                if (!got.has(other)) pending.push(other);
        }
        scopedClosures.set(root, got);
        return got;
    }
    function scopedAliasAbsent(name, loc, scope) {
        scopedStats.checked++;
        const keep = (reason) => {
            scopedStats.kept[reason] = (scopedStats.kept[reason] ?? 0) + 1;
            return false;
        };
        if (!aliasSources?.has(name) || globalMacroNames?.has(name))
            return keep("non-alias-provider");
        if (loc.uncertain || loc.directoryUnverified)
            return keep("unknown-lookup-placement");
        const closure = scopedClosure(loc.crate.root);
        if (!closure) return keep("unknown-dependency-closure");
        for (const link of aliasSources.get(name)) {
            const owners = ownerPlace(link.file, str(data(link).scope));
            if (!owners.length || owners.some((p) => p.uncertain || p.directoryUnverified))
                return keep("unknown-alias-placement");
            if (owners.some((p) => closure.has(p.crate.root)))
                return keep("reachable-alias");
        }
        scopedStats.eligible++;
        if (scopedStats.examples.length < 12 || (name === "reflect" &&
            !scopedStats.examples.some((example) => example.name === "reflect")))
            scopedStats.examples.push({ name, file: loc.file, scope, root: loc.crate.root,
                roots: closure.size });
        return true;
    }`,
);

replace(
  `        for (const { explicit } of importsByScope.values())
            for (const name of explicit.keys())
                providers.add(name);
        standardImportProviders = providers;`,
  `        globalMacroNames = new Set(providers);
        aliasSources = new Map();
        for (const { explicit } of importsByScope.values())
            for (const [name, links] of explicit) {
                providers.add(name);
                const all = aliasSources.get(name) ?? [];
                all.push(...links);
                aliasSources.set(name, all);
            }
        standardImportProviders = providers;`,
);

replace(
  "const absent = helperImportProviders &&",
  "const inventoryApplies = helperImportProviders &&",
);
replace(
  `                                    !["_", "self", "super", "crate"].includes(name) &&
                                    !helperImportProviders.has(name);
                                found = absent ? empty() : find(name, loc, scope, "macro");`,
  `                                    !["_", "self", "super", "crate"].includes(name);
                                const absent = inventoryApplies && !helperImportProviders.has(name);
                                const scoped = inventoryApplies && !absent && scopedAliasAbsent(name, loc, scope);
                                if (scoped && scopedMode === "filter") scopedStats.skipped++;
                                found = absent || (scoped && scopedMode === "filter")
                                    ? empty() : find(name, loc, scope, "macro");
                                if (scoped && scopedMode === "verify" &&
                                    (found.symbols.some((s) => s.kind === "macro" || data(s).semanticKind === "macro") ||
                                        found.possibleImportNames?.includes(name)))
                                    throw Error("C107: scoped inventory missed " + name + " in " + loc.file);`,
);

writeFileSync(file, code);
