// SPDX-License-Identifier: MIT
// Compare all stored Rust sites from the two full checkout graphs.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { storedReasons } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { storedLibraryIdentity } from "../../scripts/sweep/coverage-rules.mjs";

const [before, after] = process.argv.slice(2).map(
  (path) => new DatabaseSync(path, { readOnly: true }),
);
const rows = (db) =>
  db.prepare(`SELECT l.id, l.file, l.target, l.resolution, l.kind, l.body,
    t.id AS libraryId, t.ecosystem, t.unit, t.symbol, t.version, t.evidence
    FROM graph_links l LEFT JOIN graph_library_targets t
      ON l.resolution='library' AND t.link=l.id AND t.role='target'
    WHERE l.module='rust' ORDER BY l.id`).iterate();
const definite = (row) => row.resolution === "resolved" || row.resolution === "library";
const answer = (r) => [
  r.resolution, r.target, r.libraryId, r.ecosystem, r.unit, r.symbol, r.version, r.evidence,
];
const level2 = (row) => row.resolution === "resolved" ||
  (row.resolution === "library" && (
    storedLibraryIdentity({ ...row, library: row }).level === 2 ||
    (row.kind === "imports" && !storedReasons(JSON.parse(row.body).data ?? {}).length)
  ));

const counts = {
  rustLinks: 0, level2Before: 0, level2After: 0,
  checkedDefinite: 0, changedDefinite: 0, gainedCheckout: 0, gainedLibrary: 0,
};
const updated = rows(after);
for (const row of rows(before)) {
  const { value: next } = updated.next();
  assert.equal(next?.id, row.id, "different site inventory");
  counts.rustLinks++;
  const previousLevel2 = level2(row);
  const nextLevel2 = level2(next);
  if (previousLevel2) counts.level2Before++;
  if (nextLevel2) counts.level2After++;
  if (definite(row)) {
    counts.checkedDefinite++;
    if (JSON.stringify(answer(next)) !== JSON.stringify(answer(row)))
      counts.changedDefinite++;
  } else if (nextLevel2) {
    if (next.resolution === "resolved") counts.gainedCheckout++;
    else counts.gainedLibrary++;
  }
}
assert.ok(updated.next().done, "unexpected new sites");
assert.equal(counts.changedDefinite, 0);
assert.equal(
  counts.level2After - counts.level2Before,
  counts.gainedCheckout + counts.gainedLibrary,
);
for (const db of [before, after]) db.close();
console.log(JSON.stringify(counts, null, 2));
