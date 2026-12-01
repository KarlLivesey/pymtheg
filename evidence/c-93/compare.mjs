// SPDX-License-Identifier: MIT
import "../../scripts/isolated-home.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { cases, manifest } from "./fixture-sources.mjs";

const [reference, candidate, scratch, ripgrep] = process.argv.slice(2);
async function build(dist) {
  const load = (file) => import(pathToFileURL(resolve(dist, file)));
  const graph = await load("graph/index.js");
  const { executeGraph } = await load("graph/commands.js");
  const { initializeWorkspace } = await load("project/workspace.js");
  const { storagePath } = await load("storage/local.js");
  const { default: rust } = await load("graph/languages/rust/index.js");
  const { rustDecisionOrder } = await load("graph/languages/rust/resolve.js");
  return {
    ...graph,
    registry: new graph.LanguageRegistry([rust]),
    executeGraph,
    initializeWorkspace,
    storagePath,
    rustDecisionOrder,
  };
}
const before = await build(reference);
const after = await build(candidate);

const tables = [
  ["files", "path"],
  ["symbols", "id"],
  ["contexts", "path"],
  ["links", "id"],
  ["candidates", "link, symbol"],
  ["library_targets", "link, id"],
  ["parse_failures", "path"],
];
function compareRows(reference, candidate, label) {
  const old = new DatabaseSync(reference, { readOnly: true });
  const next = new DatabaseSync(candidate, { readOnly: true });
  const digest = createHash("sha256");
  const counts = {};
  try {
    for (const [table, order] of tables) {
      const sql = `SELECT * FROM graph_${table} ORDER BY ${order}`;
      const current = next.prepare(sql).iterate();
      digest.update(table).update("\n");
      let count = 0;
      for (const row of old.prepare(sql).iterate()) {
        assert.deepEqual(
          current.next().value,
          row,
          `${label} ${table} row ${count}`,
        );
        digest.update(JSON.stringify(row)).update("\n");
        count++;
      }
      assert.equal(current.next().done, true, `${label} ${table} length`);
      counts[table] = count;
    }
  } finally {
    old.close();
    next.close();
  }
  return { counts, sha256: digest.digest("hex") };
}

async function fixtureIndex(build, root, db, reverse) {
  build.rustDecisionOrder.permute = reverse
    ? (count) => Array.from({ length: count }, (_, i) => count - i - 1)
    : undefined;
  const store = new build.SqliteGraphStore(db, "c90-fixture");
  try {
    const report = await build.indexProject(root, build.registry, store);
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
  } finally {
    store.close();
    build.rustDecisionOrder.permute = undefined;
  }
}

const receipts = {};
let fixtureComparisons = 0;
for (const [name, sources] of Object.entries(cases)) {
  const work = join(scratch, name);
  const root = join(work, "source");
  assert.equal(existsSync(work), false, "use fresh comparison scratch");
  for (const [path, source] of Object.entries({
    "Cargo.toml": manifest(),
    ...sources,
  })) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  for (const reverse of [false, true]) {
    const order = reverse ? "reverse" : "forward";
    const old = join(work, order + "-main.db");
    const next = join(work, order + "-candidate.db");
    await fixtureIndex(before, root, old, reverse);
    await fixtureIndex(after, root, next, reverse);
    const receipt = compareRows(old, next, name + " " + order);
    if (reverse) assert.deepEqual(receipt, receipts[name], name + " order");
    else receipts[name] = receipt;
    fixtureComparisons++;
  }
}

await before.initializeWorkspace(ripgrep);
const graph = before.storagePath(ripgrep, "graph", true);
const oldGraph = join(scratch, "ripgrep-main.sqlite");
assert.ok(!existsSync(graph) && !existsSync(oldGraph));
async function pinIndex(build) {
  const report = await build.executeGraph(
    { command: "index", root: ripgrep },
    { signal: new AbortController().signal },
  );
  assert.equal(report.status, "ok");
  assert.equal(report.sync.complete, true);
  assert.equal(report.toolchain?.rust, undefined);
}

await pinIndex(before);
const existing = new before.SqliteGraphStore(graph, undefined, {
  readOnly: true,
});
const projectId = existing.projectId;
existing.close();
await rename(graph, oldGraph);
new after.SqliteGraphStore(graph, projectId).close();
await pinIndex(after);

console.log(
  JSON.stringify(
    {
      fixtureComparisons,
      fixtures: receipts,
      ripgrep: compareRows(oldGraph, graph, "ripgrep"),
    },
    null,
    2,
  ),
);
