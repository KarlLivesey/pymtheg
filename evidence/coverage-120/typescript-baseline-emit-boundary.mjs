// SPDX-License-Identifier: MIT
// Reproduce on built revision 25a81fd7 from its repository root:
// node --input-type=module - < PATH_TO_THIS_FILE
import assert from "node:assert/strict";
import { heading, indexLinks } from "./test/compiler-baseline-fixtures.mjs";

const tsSource = "var shared = () => 1;\nshared(); // ref";
const jsSource = "var shared = () => 2;";
const force = "export {};\nlet typed = <number>1;";
const ordinary = await indexLinks({
  "src/a.ts": tsSource,
  "other/a.js": jsSource,
  "force.ts": force,
  "tsconfig.json": JSON.stringify({
    compilerOptions: { allowJs: true, noEmit: true },
    files: ["src/a.ts", "other/a.js", "force.ts"],
  }),
});
const transcript = heading(
  "//// [a.ts]",
  tsSource,
  "//// [a.js]",
  jsSource,
  "//// [force.ts]",
  force,
  "",
  "//// [force.js]",
  "let typed = 1;",
  "export {};",
);
const recovered = await indexLinks({ "case.js": transcript });
const control = await indexLinks({
  "case.js": transcript.replace("//// [a.js]", "//// [other.js]"),
});

function site(links) {
  const sites = links.filter(
    (link) => link.kind === "calls" && link.line.includes("// ref"),
  );
  assert.equal(sites.length, 1);
  const [{ file, status, target, resolution, data }] = sites;
  return {
    file,
    status,
    target: target ?? null,
    resolution,
    reason: data?.reason ?? null,
  };
}

const result = {
  ordinary: site(ordinary),
  sameBasename: site(recovered),
  differentBasename: site(control),
};
assert.equal(result.ordinary.resolution, "ambiguous");
assert.equal(result.sameBasename.target, "case.js#[a.ts #1].shared");
assert.equal(result.sameBasename.resolution, "resolved");
assert.equal(result.differentBasename.reason, "compiler-baseline-shared-scope");
assert.equal(result.differentBasename.resolution, "unresolved");
console.log(JSON.stringify(result, null, 2));
