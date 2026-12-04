// SPDX-License-Identifier: MIT
// Observe a copied C-95 resolver after the contextual depth correction.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
let source = readFileSync(file, "utf8");
assert.ok(source.includes("trace.depth = Math.max(trace.depth, height)"));
function insert(anchor, text) {
  assert.equal(source.split(anchor).length, 2, anchor);
  source = source.replace(anchor, () => text + anchor);
}

insert(
  "    const decided = (file) =>",
  `    const c96Prefix = c87CreateHash("sha256");
    const c96Guards = new Map();
    const c96Uses = new Map();
    const c96Checks = [];
    const c96Bindings = [];
    const c96First = [];
    const c96Cycles = [];
    let c96Active = false;
    let c96Total = 0;
    const c96Site = "pnpm/crates/cli/src/cli_args/audit/remediation.rs";
    const c96Counts = {};
    function c96Event(event) {
        if (c96Active && c96First.length < 70) c96First.push(event);
    }
    function c96Guard(guard, name, ns, loc, scope, access, seen, globBase) {
        if (!c96Active) return;
        c96Total++;
        let row = c96Guards.get(guard);
        if (!row) {
            if (c96Guards.size >= 256) {
                c87Inc(c96Counts, "untracked");
                return;
            }
            row = {
                id: c96Guards.size, name, ns, file: loc.file, scope, place: loc.scope,
                crate: loc.crate.root, access: access.crate.root, accessScope: access.scope,
                viaGlobs: (access.viaGlobs ?? []).map(p => [p.crate.root, p.scope]),
                conditions: loc.conditions ?? [], accessConditions: access.conditions ?? [],
                noPrelude: !!loc.noImplicitPrelude, edition: loc.crate.edition,
                libraryLookup, scopeMode,
                calls: 0, globBase: 0, outcomes: {}, depth: {},
            };
            c96Guards.set(guard, row);
        }
        row.calls++;
        if (globBase) row.globBase++;
        c87Inc(row.depth, seen.size);
        c96Event(["find", row.id, seen.size]);
        return row;
    }
    function c96Outcome(row, outcome, seen) {
        if (!row) return;
        c87Inc(c96Counts, outcome);
        c87Inc(row.outcomes, outcome);
        if (outcome === "active-cycle" && c96Cycles.length < 12)
            c96Cycles.push({ guard: row.id, ancestry: [...seen].map(key => c96Guards.get(key)?.id ?? null) });
    }
    function c96Use(link, loc, suffix, namespace) {
        if (!c96Active) return;
        const key = JSON.stringify([link.id, loc.crate.root, namespace, suffix.length]);
        let use = c96Uses.get(key);
        if (!use) {
            if (c96Uses.size >= 256) return;
            use = {
                id: c96Uses.size, file: link.file, target: link.targetName,
                crate: loc.crate.root, scope: str(data(link).scope),
                glob: !!data(link).glob, namespace, suffix: suffix.length, count: 0
            };
            c96Uses.set(key, use);
        }
        use.count++;
        c96Event(["use", use.id]);
    }
    function c96Report() {
        return {
            guardEntries: c96Total, counts: c96Counts,
            prefix: c96Prefix.copy().digest("hex"),
            first: c96First, cycles: c96Cycles, checks: c96Checks, bindings: c96Bindings,
            guards: [...c96Guards.values()],
            uses: [...c96Uses.values()],
        };
    }
`,
);

insert(
  "        let cut = false;\n        c91Depth++;",
  `        c96Active =
            c91Part === "impl-owner-map" && stage.roots === 235 &&
            loc.file === c96Site && raw === "ResolutionObserver" && ns === "type";
`,
);
insert(
  "            stage.complete++;",
  `            if (c91Part === "impl-owner-map")
                c96Prefix.update(JSON.stringify([loc.file, scope, raw, ns, result])).update("\\n");
`,
);
insert("            c91Depth--;", "            c96Active = false;\n");
insert(
  "            const name = c87.running?.[2];",
  '            console.error(JSON.stringify({ probe: "c96-lexical", ...c96Report() }));\n',
);
insert(
  "        if (c87Glob) {\n            const keys",
  "        const c96Row = c96Guard(guard, name, ns, loc, scope, accessFrom, seen, c87Glob);\n",
);
for (const outcome of [
  "complete-memo",
  "active-cycle",
  "depth-cut",
  "context-memo",
])
  insert(
    `            c87Outcome("${outcome}", c87Glob);`,
    `            c96Outcome(c96Row, "${outcome}", seen);\n`,
  );
insert(
  "        c87Outcome(result.complete ?",
  `        c96Outcome(c96Row,
            result.complete ? (stackFree ? "computed-complete" : "computed-stack-sensitive")
                : "computed-incomplete", seen);
`,
);
insert(
  "            c87Stats.resolveUse++;",
  "            c96Use(l, loc, suffix, namespace);\n",
);
insert(
  "        if (globs.length &&\n            !macroGlobHasOuterBinding",
  `        if (c96Active && c96Checks.length < 24) c96Checks.push({
            name, file: loc.file, scope: local, namespace: headNs,
            declared: declared.length, explicit: explicit.length,
            failed: scopeFailures.length, shadowed, fallbackOnly, depth: seen.size,
            dependency: loc.crate.deps.has(name),
            globs: globs.map(link => link.targetName),
        });
`,
);
insert(
  "            found = conditional(found, bindings, loc);\n            const bound = present(bindings, loc);",
  `            const c96Binding = c96Active && c96Bindings.length < 24 ? {
                file: loc.file, name, depth: seen.size, namespace: headNs,
                inputComplete: found.complete, inputReason: found.reason,
                bindings: bindings.map(s => "targetName" in s ? s.targetName : [s.name, s.kind]),
                placeOpacity: loc.opaqueAttributes ?? [],
            } : undefined;
`,
);
insert(
  "            if (bound || found.complete || found.failedFiles?.length)",
  `            if (c96Binding) c96Bindings.push({
                ...c96Binding, bound, complete: found.complete,
                reason: found.reason, opaqueAttributes: found.opaqueAttributes,
            });
`,
);
insert(
  "        const edges = (loc.crate.dependencies ?? []).filter((e) => e.name === name);\n        const found = merge(",
  `        if (c96Active) c96Event(["dependency", name, parts, loc.file, seen.size, loc.crate.deps.has(name)]);
`,
);
writeFileSync(file, source);
