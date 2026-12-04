// SPDX-License-Identifier: MIT
// Run the same complete control checkout with both builds and the same ID.
import "../../test/isolated-config.mjs";
import assert from "node:assert/strict";
import { existsSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [reference, candidate, checkout] = process.argv.slice(2);
const load = (dist, file) => import(pathToFileURL(resolve(dist, file)));
const { initializeWorkspace } = await load(reference, "project/workspace.js");
const { storagePath } = await load(reference, "storage/local.js");
const { SqliteGraphStore } = await load(reference, "graph/store.js");
const oldIndex = (await load(reference, "graph/commands.js")).executeGraph;
const newIndex = (await load(candidate, "graph/commands.js")).executeGraph;
await initializeWorkspace(checkout);
const graph = storagePath(checkout, "graph", true);
const oldGraph = join(resolve(checkout, ".."), "control-reference.sqlite");
assert.ok(!existsSync(graph) && !existsSync(oldGraph));
const request = { command: "index", root: checkout };
const options = () => ({ signal: new AbortController().signal });
async function index(run) {
  const report = await run(request, options());
  assert.equal(report.sync.complete, true);
  assert.equal(report.toolchain?.rust, undefined);
}
await index(oldIndex);
const existing = new SqliteGraphStore(graph, undefined, { readOnly: true });
const project = existing.projectId;
existing.close();
renameSync(graph, oldGraph);
new SqliteGraphStore(graph, project).close();
await index(newIndex);

const tables = [
  ["graph_files", "path"],
  ["graph_symbols", "id"],
  ["graph_contexts", "path"],
  ["graph_links", "id"],
  ["graph_candidates", "link, symbol"],
  ["graph_library_targets", "link, id"],
  ["graph_parse_failures", "path"],
];
const before = new DatabaseSync(oldGraph, { readOnly: true });
const after = new DatabaseSync(graph, { readOnly: true });
const compared = {};
try {
  for (const [table, order] of tables) {
    const query = `SELECT * FROM ${table} ORDER BY ${order}`;
    const current = after.prepare(query).iterate();
    let count = 0;
    for (const row of before.prepare(query).iterate()) {
      assert.deepEqual(current.next().value, row, `${table} row ${count}`);
      count++;
    }
    assert.equal(current.next().done, true, table);
    compared[table] = count;
  }
} finally {
  before.close();
  after.close();
}
console.log(JSON.stringify({ complete: true, compared }, null, 2));
