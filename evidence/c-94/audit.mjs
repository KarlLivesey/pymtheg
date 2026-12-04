// SPDX-License-Identifier: MIT
// Count the TypeScript syntactic shapes among current D20 credits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { storedReasons } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { selectAttempt } from "../../scripts/sweep/coverage-refresh-export.mjs";
import { libraryModuleLinks, libraryModuleRow, storedLibraryIdentity } from "../../scripts/sweep/coverage-rules.mjs";

const [scratch, resultPath, exportPath] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const result = read(resultPath);
const exported = read(exportPath);
assert.equal(result.mode, exported.mode);
assert.deepEqual(result.release, exported.release);
const readOnly = { readOnly: true };
const audits = [];
for (const repo of exported.repos.filter(({ outcome }) => outcome === "finished")) {
  const receipt = result.repos.find(({ id }) => id === repo.id);
  assert.equal(receipt.commit, repo.commit);
  assert.equal(receipt.outcome, repo.outcome);
  const attempt = selectAttempt(scratch, receipt);
  const db = new DatabaseSync(join(attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"), readOnly);
  const shapes = { specifiers: 0, starBindings: 0, namedBindings: 0, directives: 0 };
  const examples = [];
  try {
    const rows = db.prepare(`SELECT l.file, l.body, l.kind, l.resolution, t.unit, t.symbol, t.evidence
      FROM graph_links l JOIN graph_library_targets t ON l.id=t.link AND t.role='target'
      WHERE l.module='typescript' AND l.kind='imports' AND l.resolution='library' AND t.symbol IS NULL
      ORDER BY l.file, l.id`).iterate();
    for (const row of rows) {
      const { targetName, data = {} } = JSON.parse(row.body);
      assert.equal(storedLibraryIdentity({ file: row.file, resolution: row.resolution, library: row }).level, 1);
      if (!libraryModuleRow(["typescript", row.kind, row.resolution, storedReasons(data)])) continue;
      if (typeof data.specifier === "string") {
        assert.equal(data.specifier, targetName);
        shapes.specifiers++;
      } else if (typeof data.reference === "string") {
        shapes.directives++;
      } else if (targetName === "*") {
        shapes.starBindings++;
      } else {
        assert.ok(typeof targetName === "string" && targetName.length);
        shapes.namedBindings++;
        if (examples.length < 6) examples.push({ file: row.file, name: targetName, unit: row.unit });
      }
    }
  } finally {
    db.close();
  }
  const exportedCredits = libraryModuleLinks([repo], "typescript");
  assert.equal(Object.values(shapes).reduce((sum, n) => sum + n, 0), exportedCredits);
  audits.push({ id: repo.id, commit: repo.commit, exportedCredits, shapes, examples });
}
console.log(JSON.stringify({ build: exported.release.sha256, mode: exported.mode, audits }, null, 2));
