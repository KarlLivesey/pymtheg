// SPDX-License-Identifier: MIT
// Compare the captured snapshot rule with the retained Deno 2.9.8 oracle.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [dist, graph] = process.argv.slice(2);
const { denoImports } = await import(
  pathToFileURL(resolve(dist, "graph/languages/typescript/deno.js"))
);
const oracle = JSON.parse(
  readFileSync(new URL("./effect-oracle.json", import.meta.url), "utf8"),
);
const store = new DatabaseSync(graph, { readOnly: true });
const sources = new Set(
  store.prepare("SELECT path FROM graph_files").all().map(({ path }) => path),
);
const contexts = store.prepare("SELECT path, body FROM graph_contexts").all().map(
  ({ path, body }) => ({ ...JSON.parse(body), path }),
).filter((context) => context.dependency === undefined);
store.close();
const manifests = new Map(
  contexts.filter(({ path }) => posix.basename(path) === "package.json").map(
    ({ path, status, text }) => [
      posix.dirname(path),
      status === "clean" ? JSON.parse(text.replace(/^\uFEFF/, "")) : undefined,
    ],
  ),
);
const owned = new Set(
  oracle.rows.filter(({ compiler }) => compiler.project).map(({ file }) => file),
);
const deno = denoImports(contexts, (path) => owned.has(path), {
  manifests,
  hasSource: (path) => sources.has(path),
});
let agreed = 0;
let withheld = 0;
let typescriptOwned = 0;
for (const { file, specifier, deno: expected, captured, verdict } of oracle.rows) {
  const proposed = deno.selfExport(specifier, file);
  const self = specifier === "effect" || specifier.startsWith("effect/");
  const proved = Boolean(
    self && verdict.startsWith("captured-rule-agrees") &&
    captured.answer?.startsWith("packages/effect/src/"),
  );
  if (proved && deno.select(specifier, file) === specifier) {
    assert.equal(proposed, undefined, file + " " + specifier);
    typescriptOwned++;
  } else if (proposed !== undefined) {
    assert.equal(proved, true, file + " " + specifier);
    assert.equal(proposed, captured.answer, file + " " + specifier);
    assert.equal(proposed, expected.code ?? expected.type, file + " " + specifier);
    agreed++;
  } else {
    assert.equal(proved, false, file + " " + specifier);
    withheld++;
  }
}
assert.equal(agreed + typescriptOwned, 2272);
assert.equal(agreed + typescriptOwned + withheld, 3108);
console.log(JSON.stringify({ agreed, typescriptOwned, withheld }));
