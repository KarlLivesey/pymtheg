// SPDX-License-Identifier: MIT
// Apply only to the copied C-96 compiled resolver.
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
  "    const decided = (file) =>",
  `    const limit = Number(process.env.C107_FIND_LIMIT);
    const stack = [];
    const completedHash = createC107Hash("sha256");
    const stats = { entries: 0, stages: [], blocked: null };
    let stage, guards;
    function startStage(name) {
        stage = { name, entries: 0, completed: 0, maxDepth: 0,
            untrackedGuardEntries: 0, lastCompleted: [] };
        stats.stages.push(stage);
        guards = new Map();
    }
    function recordGuard(guard, seen) {
        const current = stack.at(-1);
        current.guard = guard;
        let count = guards.get(guard);
        if (!count) {
            if (guards.size >= 4096) {
                stage.untrackedGuardEntries++;
                return;
            }
            count = { entries: 0, firstAncestors: [...seen], otherAncestors: null };
            guards.set(guard, count);
        }
        count.entries++;
        if (!count.otherAncestors &&
            (seen.size !== count.firstAncestors.length ||
                count.firstAncestors.some((name) => !seen.has(name)))) {
            count.otherAncestors = [...seen];
        }
    }
    startStage("setup");
    globalThis.c107Report = () => ({
        ...stats,
        completedDigest: completedHash.copy().digest("hex"),
        currentGuards: guards.size,
        guardsWithDifferentAncestorSets:
            [...guards.values()].filter((count) => count.otherAncestors).length,
        mostFrequent: [...guards]
            .sort(([, a], [, b]) => b.entries - a.entries)
            .slice(0, 5)
            .map(([key, { entries, firstAncestors, otherAncestors }]) => ({
                key: JSON.parse(key),
                entries,
                firstAncestors: firstAncestors.map((name) => JSON.parse(name)),
                otherAncestors: otherAncestors?.map((name) => JSON.parse(name)) ?? null,
            })),
    });
    const decided = (file) =>`,
);

const find =
  '    function find(raw, loc, scope, ns = "any", seen = new Set(), allowGlobs = true, accessFrom = loc) {';
replace(
  find,
  `${find}
        const query = { file: loc.file, scope, raw, ns, ancestors: seen.size };
        if (stats.entries === limit) {
            stats.blocked = { query, stack: stack.map(({ query, guard }) =>
                ({ ...query, ...(guard ? { guard: JSON.parse(guard) } : {}) })) };
            throw Error("C107_FIND_LIMIT");
        }
        stats.entries++;
        stage.entries++;
        stage.maxDepth = Math.max(stage.maxDepth, seen.size);
        stack.push({ query });
        try {
            const result = observedFind(raw, loc, scope, ns, seen, allowGlobs, accessFrom);
            if (stack.length === 1) {
                const receipt = { ...query, complete: result.complete,
                    symbols: result.symbols.map(({ id }) => id), reason: result.reason };
                completedHash.update(JSON.stringify(receipt)).update("\\n");
                stage.completed++;
                stage.lastCompleted.push(receipt);
                if (stage.lastCompleted.length > 3) stage.lastCompleted.shift();
            }
            return result;
        } finally {
            stack.pop();
        }
    }
    function observedFind(raw, loc, scope, ns, seen, allowGlobs, accessFrom) {`,
);
replace(
  "        const guard = baselineGuard;",
  "        const guard = baselineGuard;\n        recordGuard(guard, seen);",
);

for (const [anchor, phase] of [
  ["    const ecosystemSafe = new Set();", "standard-provenance"],
  ["    const unsafeStandardScopes = new Set();", "opacity-accumulation"],
  ["    helperReady = true;", "helper-stabilization"],
  ["    capturedMacroExports = captureExports(false);", "captured-exports"],
  ["    if (markPresence)\n", "post-export-decisions"],
]) {
  replace(anchor, `    startStage(${JSON.stringify(phase)});\n` + anchor);
}

writeFileSync(
  file,
  'import { createHash as createC107Hash } from "node:crypto";\n' + code,
);
