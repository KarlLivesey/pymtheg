// SPDX-License-Identifier: MIT
// Usage: node compare-exclusion-selectors.mjs BASE_DIST CANDIDATE_DIST GRAPH
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [base, candidate, graph] = process.argv.slice(2);
const load = (dist) =>
  import(pathToFileURL(resolve(dist, "graph/languages/typescript/deno.js")));
const [old, next] = await Promise.all([load(base), load(candidate)]);
const db = new DatabaseSync(graph, { readOnly: true });
const contexts = db
  .prepare("SELECT body FROM graph_contexts")
  .all()
  .map(({ body }) => JSON.parse(body))
  .filter(({ dependency }) => dependency === undefined);
const files = db.prepare("SELECT path FROM graph_files").all();
db.close();
const bareName = "@pymtheg-workspace-proof/unmapped";
let ownedPassThrough = 0;
for (const owned of [false, true]) {
  const before = old.denoImports(contexts, () => owned);
  const after = next.denoImports(contexts, () => owned);
  for (const { path } of files) {
    const expected = before.select(bareName, path);
    assert.equal(after.select(bareName, path), expected, path);
    if (owned && expected === bareName) ownedPassThrough++;
  }
}
console.log(JSON.stringify({ files: files.length, ownedPassThrough }));
