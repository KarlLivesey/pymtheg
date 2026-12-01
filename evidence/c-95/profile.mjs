// SPDX-License-Identifier: MIT
// Report a bounded lookup profile from a copied, C-87/C-90/C-91 instrumented resolver.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file, mode] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
assert.ok(mode === undefined || mode === "--helpers");
let source = readFileSync(file, "utf8");
function patch(anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, anchor);
  source = source.replace(anchor, () => replacement);
}

if (mode === "--helpers") {
  const state = '    let c91Part = "presence", c91Depth = 0;';
  patch(state, state + `
    const helperProfile = { active: [], completed: 0 };
    function helperProfileOrigin(origin) {
        const { file, name, scope } = origin;
        const relativeRustFile = /^[a-zA-Z0-9_./-]+\\.rs$/.test(file) &&
            !file.startsWith("/") && !file.split("/").includes("..");
        return {
            file: relativeRustFile ? file : null, name,
            key: c87CreateHash("sha256").update(JSON.stringify([file, name, scope])).digest("hex")
        };
    }
`);
  patch(
    "        stage.roots++;\n        let cut = false;",
    `        stage.roots++;
        c91.active = helperProfileOrigin({ file: loc.file, name: raw, scope });
        c91.active.part = c91Part;
        c91.active.ordinal = stage.roots;
        c91.active.namespace = ns;
        c91.active.entriesBefore = entries;
        c91.active.globBasesBefore = globs;
        let cut = false;`,
  );
  const declaration = "    function helperShadowed(origin) {";
  patch(declaration, declaration + `
        if (c87Stage !== "helper-stabilization") return measuredHelper(origin);
        helperProfile.active.push(origin);
        try {
            const result = measuredHelper(origin);
            helperProfile.completed++;
            return result;
        } finally {
            helperProfile.active.pop();
        }
    }
` + declaration.replace("helperShadowed", "measuredHelper"));
}
const summary = mode === "--helpers"
  ? `                helpers: { completed: helperProfile.completed, active: helperProfile.active.map(helperProfileOrigin) },
                postExport: c91.stages,
                activeRoot: c87Stage === "post-export-decisions" && c91.active ? {
                    ...c91.active, entries: c87.calls - c91.active.entriesBefore,
                    globBases: c87Stats.globBases - c91.active.globBasesBefore
                } : null,
`
  : "";
patch(
  '        if (c87Cap && c87.calls === c87Cap) throw Error("C87_FIND_LIMIT");',
  `        if (c87Cap && c87.calls === c87Cap) {
            const name = c87.running?.[2];
            console.error(JSON.stringify({
                probe: "find-limit", calls: c87.calls, stage: c87Stage,
                part: c91Part, name: /^(?:[a-zA-Z_][a-zA-Z_0-9]*::)*[a-zA-Z_][a-zA-Z_0-9]*$/.test(name ?? "") ? name : null,
                standard: c87.completedRoots,
                opacity: c87.c90?.opacityCompleted,
                stages: c87.stages,
${summary}            }));
            throw Error("C87_FIND_LIMIT");
        }`,
);
writeFileSync(file, source);
