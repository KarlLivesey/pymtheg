import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
const [root, reference, out, mode] = process.argv.slice(2),
  db = new DatabaseSync(reference, { readOnly: true }),
  hash = (x) => createHash("sha256").update(x).digest("hex");
assert.equal(
  execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim(),
  "63c1adaf0e2713bf772f07356c568441f310ad46",
);
let files = 0,
  contexts = 0;
for (const row of db.prepare("SELECT path,body FROM graph_files").iterate()) {
  const f = JSON.parse(row.body);
  assert.equal(
    hash(readFileSync(join(root, row.path))),
    f.hash,
    "source bytes " + row.path,
  );
  files++;
}
for (const row of db
  .prepare("SELECT path,body FROM graph_contexts")
  .iterate()) {
  const f = JSON.parse(row.body);
  if (!f.hash) continue;
  assert.equal(
    hash(readFileSync(join(root, row.path))),
    f.hash,
    "context bytes " + row.path,
  );
  contexts++;
}
if (mode === "source-only")
  assert.equal(existsSync(join(root, "node_modules")), false);
const result = {
  pin: "63c1adaf0e2713bf772f07356c568441f310ad46",
  mode,
  sourceFilesMatched: files,
  presentContextsMatched: contexts,
  sourceInventorySha256: hash(
    JSON.stringify(
      db
        .prepare(
          "SELECT path,json_extract(body,'$.hash') hash FROM graph_files ORDER BY path",
        )
        .all(),
    ),
  ),
  contextInventorySha256: hash(
    JSON.stringify(
      db.prepare("SELECT * FROM graph_contexts ORDER BY path").all(),
    ),
  ),
  sourceOnlyHasNoRootNodeModules: mode === "source-only" ? true : undefined,
};
writeFileSync(out, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
db.close();
