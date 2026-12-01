// SPDX-License-Identifier: MIT
// Run one build on an exact checkout. The second build reuses its workspace ID,
// with a fresh graph database and the same Cargo inputs.
import "../../test/isolated-config.mjs";
import assert from "node:assert/strict";
import { existsSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [checkout, dist, label] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(resolve(dist, file)));
const { executeGraph } = await load("graph/commands.js");
const { SqliteGraphStore } = await load("graph/store.js");
const { initializeWorkspace } = await load("project/workspace.js");
const { storagePath } = await load("storage/local.js");
const graph = storagePath(checkout, "graph");
const archived = join(resolve(checkout, ".."), `fish-${label}.sqlite`);
assert.ok(["before", "after"].includes(label));
assert.ok(!existsSync(graph) && !existsSync(archived));
await initializeWorkspace(checkout, undefined, { trust: "trusted" });
if (label === "after") {
  const before = new SqliteGraphStore(
    join(resolve(checkout, ".."), "fish-before.sqlite"),
    undefined,
    { readOnly: true },
  );
  const projectId = before.projectId;
  before.close();
  new SqliteGraphStore(storagePath(checkout, "graph", true), projectId).close();
}
const run = async () => {
  const report = await executeGraph({ command: "index", root: checkout });
  assert.equal(report.sync.complete, true);
  const { state, version, configuration, cached, partial,
    upgradedLinks, confirmedLinks, disagreements } = report.toolchain.rust;
  return { state, version, configuration, cached, partial,
    upgradedLinks, confirmedLinks, disagreements };
};
const cold = await run();
console.error(`Cold route: ${cold.state}`);
const warm = label === "after" && cold.state === "used" ? await run() : null;
console.log(JSON.stringify({ cold, warm }, null, 2));
renameSync(graph, archived);
