// Exact same-project semantic comparison with the superseded module-59 run.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [initial, corrected, output] = process.argv.slice(2);
const db = new DatabaseSync(initial, { readOnly: true });
db.prepare("ATTACH DATABASE ? AS corrected").run(corrected);
const changes = {};
for (const table of [
  "graph_files",
  "graph_contexts",
  "graph_symbols",
  "graph_links",
  "graph_candidates",
  "graph_library_targets",
  "graph_parse_failures",
]) {
  const count = (a, b) =>
    db
      .prepare(
        `SELECT count(*) n FROM (SELECT * FROM ${a}.${table} EXCEPT SELECT * FROM ${b}.${table})`,
      )
      .get().n;
  changes[table] = count("main", "corrected") + count("corrected", "main");
  assert.equal(changes[table], 0, table);
}
assert.equal(
  db.prepare("SELECT value FROM main.graph_meta WHERE key='project'").get()
    .value,
  db.prepare("SELECT value FROM corrected.graph_meta WHERE key='project'").get()
    .value,
);
writeFileSync(
  output,
  JSON.stringify(
    {
      initialBuildSha256:
        "ab7ea71410b92284e9d3f4ad7e4839ac37d98f4c093077b843a51a99d8806ee2",
      correctedBuildSha256:
        "222b1a28fceaa920a8dee4da84414810a9b6c7ebc74d0d773cc0f98889a65a51",
      projectIdsEqual: true,
      changes,
    },
    null,
    2,
  ) + "\n",
);
console.log(JSON.stringify(changes));
db.close();
