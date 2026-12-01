// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [dist, store] = process.argv.slice(2);
const url = pathToFileURL(resolve(store));
url.searchParams.set("immutable", "1");
const db = new DatabaseSync(url, { readOnly: true });
const rows = db
  .prepare(
    `select body from graph_files
     where json_extract(body, '$.module') = 'typescript'
       and json_extract(body, '$.result.failureKind') = 'transient'
     order by path`,
  )
  .all()
  .map(({ body }) => JSON.parse(body));
db.close();
assert.equal(rows.length, 219);
const digest = createHash("sha256");
for (const file of rows) {
  assert.equal(createHash("sha256").update(file.text).digest("hex"), file.hash);
  digest.update(JSON.stringify([file.path, file.hash])).update("\n");
}

const { typescriptModule } = await import(
  pathToFileURL(resolve(dist, "graph/languages/typescript/index.js"))
);
const module = typescriptModule();
assert.ok(module.version.endsWith("+typescript-5.9.3"));
const analyzed = await module.analyze({
  projectId: "bounded-retry-group",
  files: rows.map((file) => ({
    ...file,
    result: { status: "clean", diagnostics: [], links: [], symbols: [] },
  })),
  contextFiles: [],
  changedContextFiles: [],
  changedFiles: rows.map(({ path }) => path),
  firstIndex: true,
});
const results = Array.isArray(analyzed) ? analyzed : analyzed.files;
assert.equal(results.length, rows.length);
const byPath = new Map(results.map((entry) => [entry.path, entry.result]));
const counts = { clean: 0, partial: 0, failed: 0, identicalDiagnostics: 0 };
const outcomes = createHash("sha256");
for (const { path, result: stored } of rows) {
  const result = byPath.get(path);
  const same =
    JSON.stringify(result.diagnostics) === JSON.stringify(stored.diagnostics);
  counts[result.status]++;
  if (same) counts.identicalDiagnostics++;
  outcomes.update(JSON.stringify([path, result.status, same])).update("\n");
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      module: module.version,
      files: rows.length,
      filesSha256: digest.digest("hex"),
      outcomesSha256: outcomes.digest("hex"),
      counts,
    },
    null,
    2,
  ),
);
