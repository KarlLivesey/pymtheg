// C-56 review (Sol): run in a child process with PYMTHEG_TEST and
// PYMTHEG_CHECK_KEPT unset, as production runs. Two indexes through the MCP
// worker, changing only a function body: the second reuses both builds'
// decisions without making them again, and the store must equal a cold
// index. Both selected calls must resolve to Base, including the restic-
// shaped Close call with more alternatives than the by-name limit.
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
const otherClosers = Array.from(
  { length: 24 },
  (_, i) =>
    `type Closer${i} struct{}\nfunc (Closer${i}) Close() error { return nil }`,
).join("\n");
const input = `package fixture

type Base struct{}
func (Base) M() int { return 41 }
func (Base) Close() error { return nil }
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
func End() error { return selected.Close() }
${otherClosers}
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
const selected = (rows, member) => {
  const link = rows.graph_links
    .map(JSON.parse)
    .find(
      (row) =>
        row.kind === "calls" &&
        JSON.parse(row.body).targetName === `selected.${member}`,
    );
  const identity = new Map(
    rows.graph_symbols
      .map(JSON.parse)
      .map((row) => [row.id, JSON.parse(row.body).identity]),
  );
  return [link.resolution, identity.get(link.target) ?? null];
};
const members = ["M", "Close"];
const expected = members.map((member) => ["resolved", `(Base).${member}`]);
const selectedCalls = (rows) => members.map((member) => selected(rows, member));
try {
  await index();
  assert.deepEqual(selectedCalls(storeRows(graph)), expected, "first index");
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
  assert.deepEqual(selectedCalls(actual), expected, "with kept decisions");
  assert.deepEqual(selectedCalls(storeRows(coldPath)), expected, "cold");
  assert.deepEqual(compareRows(actual, storeRows(coldPath)), []);
  console.log(`ok ${JSON.stringify(expected)}`);
} finally {
  await jobs.close();
}
