// SPDX-License-Identifier: MIT
// Run on a fresh writable copy of the ripgrep pin, with its own Cargo cache.
import "../../test/isolated-config.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { executeGraph } from "../../dist/graph/commands.js";
import { fileFacts } from "../../dist/graph/identity.js";
import { SqliteGraphStore } from "../../dist/graph/store.js";
import { readScip } from "../../dist/graph/languages/rust/scip.js";
import { joinScip } from "../../dist/graph/languages/rust/toolchain-join.js";
import { toolchainWorkDirectory } from "../../dist/project/local-trust.js";
import { storagePath } from "../../dist/storage/local.js";

const [checkout, baseline] = process.argv.slice(2, 4).map((p) => resolve(p));
const baselineRevision =
  process.argv[4] ?? "9684d2a7d6519802b8b20287cf95a6054511cefa";
const loadBefore = (path) =>
  import(pathToFileURL(join(baseline, "dist", path)));
const { executeGraph: beforeIndex } = await loadBefore("graph/commands.js");
const { initializeWorkspace } = await loadBefore("project/workspace.js");
const request = { command: "index", root: checkout };
const pin = "178cc027e283fd965cb72d0a7395b219eada170c";
const graphPath = storagePath(checkout, "graph");
const baselineGraph = `${graphPath}.c77-baseline`;
assert.ok(
  !existsSync(graphPath) && !existsSync(baselineGraph),
  "use a checkout with a fresh graph store",
);

const stored = (explain = false) => {
  const db = new SqliteGraphStore(storagePath(checkout, "graph"), undefined, {
    readOnly: true,
  });
  try {
    const rows = new Map(db.moduleLinks("rust").map((row) => [row.id, row]));
    if (!explain) return { rows };
    const cache = join(toolchainWorkDirectory(checkout), "rust");
    const indexes = readdirSync(cache).filter((name) => name.endsWith(".scip"));
    assert.equal(indexes.length, 1);
    const bytes = readFileSync(join(cache, indexes[0]));
    const record = JSON.parse(
      readFileSync(join(cache, indexes[0].replace(/\.scip$/, ".json")), "utf8"),
    );
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      record.scipHash,
    );
    assert.deepEqual(record.partial, []);
    const files = db
      .files()
      .filter(
        (f) =>
          f.module === "rust" &&
          f.result.status !== "failed" &&
          !(f.path in (record.withheld ?? {})),
      );
    const captured = files.map((file) => ({
      file,
      graph: fileFacts(db.projectId, file),
    }));
    const joined = joinScip(
      readScip(bytes),
      captured.map(({ file, graph }) => ({
        ...file,
        symbolIds: graph.symbols.map((s) => s.id),
      })),
      record.facts,
      true,
    );
    const reasons = new Map();
    for (const { file, graph } of captured) {
      const outcomes = joined.reasons.get(file.path);
      if (outcomes)
        graph.links.forEach((link, index) =>
          reasons.set(link.id, outcomes[index]),
        );
    }
    return {
      rows,
      reasons,
      scipHash: record.scipHash,
      projectId: db.projectId,
    };
  } finally {
    db.close();
  }
};

await initializeWorkspace(checkout, undefined, { trust: "trusted" });
const cold = await beforeIndex(request);
assert.equal(cold.sync.complete, true);
assert.equal(cold.toolchain.rust.state, "used", cold.toolchain.rust.reason);
const baselineFirst = stored().rows;
const baselineWarm = await beforeIndex(request);
assert.equal(baselineWarm.toolchain.rust.cached, true);
const before = stored(true);
console.error(`Read ${before.rows.size} warm baseline Rust rows`);
// Both builds start from the same captured checkout and project ID, with
// their own graph rows. Keep the unchanged analyzer cache for the replay.
renameSync(graphPath, baselineGraph);
new SqliteGraphStore(graphPath, before.projectId).close();
const refreshed = await executeGraph(request);
assert.equal(refreshed.sync.complete, true);
assert.equal(
  refreshed.toolchain.rust.state,
  "used",
  refreshed.toolchain.rust.reason,
);
assert.equal(refreshed.toolchain.rust.cached, true);
const candidateFirst = stored().rows;
const warm = await executeGraph(request);
assert.equal(warm.toolchain.rust.cached, true);
const after = stored(true);
console.error(`Read ${after.rows.size} warm candidate Rust rows`);
assert.equal(before.scipHash, after.scipHash);
assert.equal(before.rows.size, after.rows.size);

const definite = (row) =>
  row.resolution === "resolved" || row.resolution === "library";
const level2 = (row) =>
  row.resolution === "resolved" ||
  (row.resolution === "library" &&
    (row.libraries?.[0]?.symbol ||
      (row.kind === "imports" &&
        row.libraries?.[0]?.unit.replaceAll("-", "_") === row.targetName)));
const answer = (row) => [
  row.resolution,
  row.targetId,
  row.targetStatus,
  row.libraries,
  row.candidates,
];
const offered = new Set([
  "answer:local-binding",
  "answer:type-parameter",
  "answer:const-parameter",
]);
const local = { accepted: {}, confirmed: {}, withheld: {}, label: {} };
const bump = (counts, key) => (counts[key] = (counts[key] ?? 0) + 1);
const warmTargetChanges = (first, second) =>
  [...first]
    .filter(
      ([id, row]) =>
        JSON.stringify(answer(row)) !== JSON.stringify(answer(second.get(id))),
    )
    .map(([id]) => id)
    .sort();
const baselineWarmChanges = warmTargetChanges(baselineFirst, before.rows);
const candidateWarmChanges = warmTargetChanges(candidateFirst, after.rows);
assert.deepEqual(candidateWarmChanges, baselineWarmChanges);
assert.ok(
  candidateWarmChanges.every((id) => !offered.has(after.reasons.get(id))),
);
const changedDefinite = [];
let checkedDefinite = 0;
for (const [id, prev] of before.rows) {
  const next = after.rows.get(id);
  assert.ok(next, `site disappeared in ${prev.file}`);
  const reason = after.reasons.get(id);
  if (definite(prev)) {
    checkedDefinite++;
    if (JSON.stringify(answer(prev)) !== JSON.stringify(answer(next)))
      changedDefinite.push({
        file: prev.file,
        start: prev.range.start,
        name: prev.targetName,
      });
  }
  if (reason?.startsWith("none:local")) bump(local.withheld, reason);
  if (offered.has(reason)) {
    const record = next.data.toolchain;
    if (!record)
      bump(local.withheld, next.data.toolchainOutcome ?? "no-applied-answer");
    else if (record.from === "definite") bump(local.confirmed, reason);
    else {
      assert.equal(next.resolution, "resolved");
      const anchor = next.data.localBinding ?? next.data.typeParameter;
      assert.deepEqual(
        anchor,
        prev.data.localBinding ?? prev.data.typeParameter,
      );
      assert.deepEqual(
        anchor,
        record.routeOff.localBinding ?? record.routeOff.typeParameter,
      );
      if (prev.resolution === "ambiguous") {
        assert.ok(
          prev.candidates.some((candidate) => candidate.id === next.targetId),
        );
        assert.ok(!prev.libraries?.length);
      }
      bump(local.accepted, reason);
      bump(local.label, record.selection);
    }
  } else
    assert.deepEqual(
      answer(next),
      answer(prev),
      `unexpected target change in ${prev.file}`,
    );
}
assert.deepEqual(changedDefinite, []);
const results = {
  pin,
  before: baselineRevision,
  configuration: refreshed.toolchain.rust.configuration,
  scipHash: after.scipHash,
  rustLinks: after.rows.size,
  level2Before: [...before.rows.values()].filter(level2).length,
  level2After: [...after.rows.values()].filter(level2).length,
  checkedDefinite,
  changedDefinite: changedDefinite.length,
  preExistingWarmTargetChanges: baselineWarmChanges.length,
  local,
};
assert.equal(
  results.level2After - results.level2Before,
  Object.values(local.accepted).reduce((a, b) => a + b, 0),
);
console.log(JSON.stringify(results, null, 2));
