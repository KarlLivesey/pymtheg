// SPDX-License-Identifier: MIT
// Usage: node replay.mjs BUILD EXACT_PIN_CHECKOUT OUTPUT.json
// The checkout must contain the retained read-only installed graph store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [build, checkout, receipt] = process.argv.slice(2);
const { recoverCompilerBaseline } = await import(
  pathToFileURL(
    join(build, "dist/graph/languages/typescript/compiler-baseline.js"),
  )
);
const tracked = new Set(
  execFileSync("git", ["ls-files", "--stage", "-z"], {
    cwd: checkout,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
    .split("\0")
    .flatMap((row) =>
      row.startsWith("100") ? [row.slice(row.indexOf("\t") + 1)] : [],
    ),
);
const path = pathToFileURL(join(checkout, ".pymtheg/rebuildable/graph.sqlite"));
path.search = "mode=ro&immutable=1";
const db = new DatabaseSync(path, { readOnly: true });
const stats = {
  storedFiles: 0,
  storedWithheld: 0,
  filesReproducingStoredCount: 0,
  filesWithGains: 0,
  newlyDefinite: 0,
  newlyAmbiguous: 0,
  unchangedReasonsWithRestoredCandidates: 0,
};
const digest = createHash("sha256");
const reason = "compiler-baseline-shared-scope";
const readCaptured = (path) =>
  tracked.has(path) ? readFileSync(join(checkout, path), "utf8") : undefined;
const sql =
  "SELECT file, count(*) AS count FROM graph_links WHERE module='typescript' AND json_extract(body,'$.data.reason')=? GROUP BY file ORDER BY file";
const examples = [];
for (const { file, count } of db.prepare(sql).iterate(reason)) {
  stats.storedFiles++;
  stats.storedWithheld += count;
  const text = readCaptured(file);
  const before = recoverCompilerBaseline(file, text);
  if (!before) continue;
  const beforeCount = before.links.filter(
    ({ data }) => data?.reason === reason,
  ).length;
  if (beforeCount === count) stats.filesReproducingStoredCount++;
  if (!before.data.compilerBaseline.witness) continue;
  const after = recoverCompilerBaseline(file, text, readCaptured);
  assert.equal(after.links.length, before.links.length, file);
  assert.deepEqual(after.symbols, before.symbols, file);
  assert.deepEqual(after.diagnostics, before.diagnostics, file);
  let gained = 0;
  for (const [index, original] of before.links.entries()) {
    const current = after.links[index];
    if (JSON.stringify(original) === JSON.stringify(current)) continue;
    const { data: beforeData, ...beforeSite } = original;
    const { data: afterData, ...afterSite } = current;
    assert.deepEqual(afterSite, beforeSite, file);
    const {
      reason: oldReason,
      targets: oldTargets,
      ...oldDetails
    } = beforeData;
    const { reason: newReason, targets: newTargets, ...newDetails } = afterData;
    assert.deepEqual(newDetails, oldDetails, file);
    assert.equal(oldTargets, undefined, file);
    assert.ok(newTargets.length > 0, file);
    if (oldReason === reason) {
      assert.equal(newReason, undefined, file);
      if (newTargets.length === 1) gained++;
      else stats.newlyAmbiguous++;
    } else {
      assert.ok(oldReason, file);
      assert.equal(newReason, oldReason, file);
      stats.unchangedReasonsWithRestoredCandidates++;
    }
  }
  digest.update(JSON.stringify([file, before.links, after.links]) + "\n");
  if (gained) {
    assert.equal(beforeCount, count, file);
    stats.filesWithGains++;
    stats.newlyDefinite += gained;
    if (examples.length < 8) examples.push({ file, gained });
  }
}
db.close();
const result = { stats, comparedLinksSha256: digest.digest("hex"), examples };
writeFileSync(receipt, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result));
