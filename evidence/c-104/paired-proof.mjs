// Compare immutable copied graphs and their complete stored failure bodies.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, writeFileSync } from "node:fs";
const [source, installed, out] = process.argv.slice(2),
  proof = {};
for (const [mode, path] of [
  ["source-only", source],
  ["installed", installed],
]) {
  const db = new DatabaseSync(path, { readOnly: true }),
    hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  const rows = db
    .prepare(
      "select body from graph_files where json_extract(body,'$.result.status')='failed' order by path",
    )
    .all();
  proof[mode] = {
    graphSha256: hash.digest("hex"),
    failedRows: rows.length,
    failureRowsSha256: createHash("sha256")
      .update(JSON.stringify(rows.map((r) => r.body)))
      .digest("hex"),
  };
  db.close();
}
proof.exactFailedRowsEqual =
  proof["source-only"].failureRowsSha256 === proof.installed.failureRowsSha256;
assert.equal(proof.exactFailedRowsEqual, true);
assert.equal(proof["source-only"].failedRows, 12680);
writeFileSync(out, JSON.stringify(proof, null, 2) + "\n");
