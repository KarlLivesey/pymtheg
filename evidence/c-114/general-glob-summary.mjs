// SPDX-License-Identifier: MIT
// Select public, relative-path evidence; never emit captured source or host paths.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";
assert.equal(process.env.NODE_OPTIONS, undefined);
const [run] = process.argv.slice(2);
const read = (name) => JSON.parse(readFileSync(join(run, name), "utf8"));
const sha = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const controls = read("controls.json");
const cases = controls.cases;
assert.equal(cases.length, 10);
const result = {
  status:
    "PASS for the bounded diagnostic; insufficient proof of a completed Bevy graph",
  originalResolverSha256:
    "92a9b733270fbb637e773b441cc64aa2a97574ec4939f6608d2d913e86965439",
  limits: {
    findEntries: 16000000,
    wallSeconds: 3600,
    killGraceSeconds: 30,
    nodeOptions: null,
    defaultHeapSizeLimitBytes: getHeapStatistics().heap_size_limit,
  },
  controls,
  replay: {},
};
for (const role of ["base", "candidate"]) {
  const r = read(`bevy-${role}.json`),
    stats = r.report;
  assert.equal(
    r.input.sha256,
    "dd6fad5e8b190183811ff20c9b53722e4a00e088621bfde0040b1a5d3407e3d0",
  );
  assert.equal(r.limit, 16000000);
  assert.equal(r.status, "find-limit");
  assert.equal(stats.entries, 16000000);
  if (role === "base") assert.equal(stats.stages.at(-1).completed, 34406);
  else assert.ok(r.pruning?.skipped > 0);
  const query = (q) => ({
    file: q.file,
    scope: q.scope,
    raw: q.raw,
    ns: q.ns,
    ancestors: q.ancestors,
  });
  result.replay[role] = {
    input: r.input,
    node: r.node,
    status: r.status,
    resolverSha256: sha(
      join(run, role, "dist/graph/languages/rust/resolve.js"),
    ),
    ...(r.heapSizeLimitBytes
      ? { heapSizeLimitBytes: r.heapSizeLimitBytes }
      : {}),
    entries: stats.entries,
    completedDigest: stats.completedDigest,
    stages: stats.stages.map(({ name, entries, completed, maxDepth }) => ({
      name,
      entries,
      completed,
      maxDepth,
    })),
    first: query(stats.blocked.stack[0]),
    next: query(stats.blocked.query),
    stack: stats.blocked.stack.map(query),
    pruning: r.pruning ?? null,
  };
}
console.log(JSON.stringify(result, null, 2));
