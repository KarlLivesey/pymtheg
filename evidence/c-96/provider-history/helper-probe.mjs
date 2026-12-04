// SPDX-License-Identifier: MIT
// C-95 only. Apply to a copied compiled resolver from landed main.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
let source = readFileSync(file, "utf8");
function replace(anchor, body) {
  assert.equal(source.split(anchor).length, 2, anchor);
  source = source.replace(anchor, () => body);
}
const helper = "    const assumeUnseenHelperBindings = true;";
replace(
  helper,
  helper +
    `
    let c95Providers;
    let c95Phase;
    const c95Mode = process.env.C95_MODE ?? "both";
    const c95Stats = {};
    function c95Count(label) {
        const stats = c95Stats[c95Phase] ??= {};
        stats[label] = (stats[label] ?? 0) + 1;
    }`,
);
const lookup =
  '                                found = find(origin.name, loc, scope, "macro");';
replace(
  lookup,
  `                                const name = origin.name;
                                const enabled = c95Phase && (c95Mode === "both" || c95Mode === "observe" || c95Mode === c95Phase);
                                const eligible = enabled && c95Providers &&
                                    assumeUnseenHelperBindings && !mode && !scopeAudit &&
                                    !libraryAudit && !macroIdentityFlavor && !macroIdentityProbe &&
                                    !activeLookup && !activeMacroImports.length && !importExpansions.size &&
                                    /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name) &&
                                    !["_", "self", "super", "crate"].includes(name);
                                const absent = eligible && !c95Providers.has(name);
                                if (enabled) c95Count(absent ? "absent" : eligible ? "retained-provider" : "guarded");
                                if (absent && c95Mode !== "observe") {
                                    found = { symbols: [], complete: true };
                                } else {
${lookup}
                                    const positive = found.symbols.some(s => s.kind === "macro" || data(s).semanticKind === "macro") ||
                                        found.possibleImportNames?.includes(name);
                                    if (enabled && positive) c95Count("positive");
                                    if (absent && positive)
                                        throw Error("C-95 checked inventory omitted a positive helper lookup");
                                }`,
);
replace(
  "    standardImportProviders = undefined;",
  "    c95Providers = standardImportProviders;\n    standardImportProviders = undefined;",
);
replace(
  "    for (const origin of deferredHelpers)",
  '    c95Phase = "stabilization";\n    for (const origin of deferredHelpers)',
);
const end = "    itemPresenceCache.clear();\n    helperCache.clear();";
replace(end, "    c95Phase = undefined;\n" + end);
const afterExports = "    capturedHelperExports = captureExports(true);";
replace(afterExports, afterExports + '\n    c95Phase = "presence";');
const afterPresence = "    const scopedMembers = (s) =>";
replace(
  afterPresence,
  "    c95Phase = undefined;\n    c95Providers = undefined;\n" + afterPresence,
);
const done = "    return resolutions;\n    function missingReason(";
replace(
  done,
  `    if (Object.keys(c95Stats).length)
        console.error(JSON.stringify({ probe: "c95-helper", mode: c95Mode, stats: c95Stats }));
${done}`,
);
writeFileSync(file, source);
