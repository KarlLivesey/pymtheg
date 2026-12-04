// SPDX-License-Identifier: MIT
// Apply to a scratch resolver after profile.mjs --helpers.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file, mode] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
assert.ok(mode === undefined || mode === "--presence");
let source = readFileSync(file, "utf8");
function patch(anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, anchor);
  source = source.replace(anchor, () => replacement);
}

const state = "    const helperProfile = { active: [], completed: 0 };";
patch(
  state,
  state + "\n    const helperAbsence = { tried: 0, skipped: 0, serde: 0, presence: 0 };",
);
patch(
  '                                found = find(origin.name, loc, scope, "macro");',
  [
    "                                const spelling = origin.name;",
    '                                const presence = c87Stage === "post-export-decisions" && c91Part === "presence";',
    `                                const absent = (c87Stage === "helper-stabilization"${mode === "--presence" ? " || presence" : ""}) &&`,
    "                                    assumeUnseenHelperBindings && !mode && !scopeAudit &&",
    "                                    !libraryAudit && !macroIdentityFlavor && !macroIdentityProbe &&",
    "                                    !activeLookup && !activeMacroImports.length &&",
    "                                    !importExpansions.size && !c90Units && c90SafeName.test(spelling) &&",
    '                                    !["_", "self", "super", "crate"].includes(spelling) &&',
    "                                    !c90Names.has(spelling);",
    "                                helperAbsence.tried++;",
    "                                if (absent) {",
    "                                    helperAbsence.skipped++;",
    '                                    if (spelling === "serde") helperAbsence.serde++;',
    "                                    if (presence) helperAbsence.presence++;",
    "                                    found = { symbols: [], complete: true };",
    "                                } else {",
    '                                    found = find(spelling, loc, scope, "macro");',
    "                                }",
  ].join("\n"),
);
const receipt =
  "                helpers: { completed: helperProfile.completed, active: helperProfile.active.map(helperProfileOrigin) },";
patch(
  receipt,
  receipt +
    '\n                helperAbsence, serdeProviders: c90Names.get("serde") ?? {}, macroUnits: c90Units,',
);
writeFileSync(file, source);
