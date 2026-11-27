// C-56 review (Sol): run in a child process with PYMTHEG_TEST and
// PYMTHEG_CHECK_KEPT unset, as production runs. Two indexes through the MCP
// worker, changing only a function body: the second reuses both builds'
// decisions without making them again, and the store must equal a cold
// index. `selected.M()` must get the same answer each time: before the
// review a cold index resolved it only because the implements scan had
// warmed a lookup the depth limit would otherwise cut short.
//   node test/fixtures/go-kept/production-repro.mjs <scratch>
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GraphJobs } from "../../../dist/mcp/graph-jobs.js";
import {
  discoverLanguages,
  indexProject,
  SqliteGraphStore,
} from "../../../dist/graph/index.js";
import { compareRows, storeRows } from "../../../scripts/reindex/dump.mjs";

assert.notEqual(process.env.PYMTHEG_TEST, "1");
assert.notEqual(process.env.PYMTHEG_CHECK_KEPT, "1");
const base = mkdtempSync(join(process.argv[2], "go-kept-production-"));
const root = join(base, "tree");
mkdirSync(root);
const input = `package fixture

type Base struct{}
func (Base) M() int { return 41 }
type Legacy = Base
type Compatibility struct{ Legacy }
type Registry struct{ Current Legacy }
var defaults = Registry{}
var cached = defaults.Current
var active = cached
var selected = active

type Other struct{}
func (Other) M() int { return 0 }
func Use() int { return selected.M() }
`;
writeFileSync(join(root, "go.mod"), "module example.com/fixture\n\ngo 1.22\n");
writeFileSync(join(root, "f.go"), input);
const graph = join(root, ".pymtheg", "rebuildable", "graph.sqlite");
const jobs = new GraphJobs(root);
const index = async () => {
  const job = jobs.start({ command: "index" });
  await job.done;
  assert.equal(job.state, "complete");
  return job;
};
const selected = (rows) => {
  const link = rows.graph_links
    .map(JSON.parse)
    .find(
      (row) =>
        row.kind === "calls" &&
        JSON.parse(row.body).targetName === "selected.M",
    );
  const identity = new Map(
    rows.graph_symbols
      .map(JSON.parse)
      .map((row) => [row.id, JSON.parse(row.body).identity]),
  );
  return [link.resolution, identity.get(link.target) ?? null];
};
try {
  await index();
  const first = selected(storeRows(graph));
  writeFileSync(join(root, "f.go"), input.replace("return 41", "return 42"));
  const job = await index();
  assert.equal(job.work.counts["go.implementsReused"], 2, "both builds reuse");
  assert.equal(job.work.counts["go.implementsMade"] ?? 0, 0);
  assert.equal(job.work.counts["go.implementsChecked"] ?? 0, 0, "unchecked");
  const actual = storeRows(graph);
  const coldPath = join(base, "cold.sqlite");
  const cold = new SqliteGraphStore(coldPath, actual.project[0]);
  try {
    await indexProject(root, await discoverLanguages(), cold, {
      excludeDirectories: [".pymtheg"],
    });
  } finally {
    cold.close();
  }
  assert.deepEqual(selected(actual), first, "the same answer both runs");
  assert.deepEqual(selected(storeRows(coldPath)), first, "and cold");
  assert.deepEqual(compareRows(actual, storeRows(coldPath)), []);
  console.log(`ok ${JSON.stringify(first)}`);
} finally {
  await jobs.close();
}
