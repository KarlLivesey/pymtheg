// SPDX-License-Identifier: MIT
// Compare a Rust 58 store with queries using the new grammar on versions 58 and 59.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { compareRows, storeRows } from "../../scripts/reindex/dump.mjs";

const [base, noBump, candidate, scratch] = process.argv.slice(2);
const root = mkdtempSync(join(scratch, "tuple-refresh-"));
const files = {
  "Cargo.toml": '[package]\nname="render"\nversion="0.1.0"\nedition="2024"\n',
  "src/lib.rs": `mod diagnostic;
pub struct StoragePlugin;
pub fn plugins() {
    let _plugins = (
        StoragePlugin,
        #[cfg(feature = "tracing-tracy")]
        diagnostic::RenderDiagnosticsPlugin,
    );
}
`,
  "src/diagnostic.rs": "pub struct RenderDiagnosticsPlugin;\n",
};
for (const [path, text] of Object.entries(files)) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}
const rebuildable = join(root, ".pymtheg/rebuildable");
const path = join(rebuildable, "graph.sqlite");

function invoke(build, command, args = []) {
  const result = spawnSync(
    process.execPath,
    [join(build, "dist/cli/main.js"), "graph", command, ...args, "--root", root, "--json"],
    { encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.ok(result.stdout, result.stderr);
  const reply = JSON.parse(result.stdout);
  return {
    exit: result.status,
    mode: reply.sync.mode,
    indexed: reply.sync.report?.indexed,
    failed: reply.sync.report?.failed,
  };
}

function snapshot() {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const files = db.prepare(
      "SELECT path,status,json_extract(body,'$.version') AS version FROM graph_files ORDER BY path",
    ).all();
    const failures = db.prepare(
      "SELECT path,version FROM graph_parse_failures ORDER BY path",
    ).all();
    const links = db.prepare(
      `SELECT l.resolution, s.file AS targetFile, s.name AS targetName,
              json_extract(l.body,'$.data.conditions') AS conditions
       FROM graph_links l LEFT JOIN graph_symbols s ON s.id=l.target
       WHERE l.file='src/lib.rs' AND l.kind='values'
         AND json_extract(l.body,'$.targetName')='diagnostic::RenderDiagnosticsPlugin'`,
    ).all().map(({ conditions, ...link }) => ({ ...link, conditions: JSON.parse(conditions) }));
    return { files, failures, links };
  } finally {
    db.close();
  }
}

const search = (build) => invoke(build, "search", ["RenderDiagnosticsPlugin"]);
const original = invoke(base, "index");
const before = snapshot();
assert.equal(original.exit, 2);
assert.equal(before.files.find(({path}) => path === "src/lib.rs")?.status, "failed");
assert.ok(before.files.every(({version}) => version === "58"));
assert.equal(before.links.length, 0);

const unchanged = search(noBump);
assert.equal(unchanged.mode, "unchanged");
assert.deepEqual(snapshot(), before);

const refreshed = search(candidate);
assert.equal(refreshed.exit, 0);
assert.equal(refreshed.mode, "updated");
const after = snapshot();
assert.ok(after.files.every(({version,status}) => version === "59" && status === "clean"));
assert.deepEqual(after.failures, []);
assert.deepEqual(after.links, [{
  resolution: "resolved",
  targetFile: "src/diagnostic.rs",
  targetName: "RenderDiagnosticsPlugin",
  conditions: ['feature="tracing-tracy"'],
}]);
const refreshedRows = storeRows(path);
const repeated = search(candidate);
assert.equal(repeated.mode, "unchanged");
assert.deepEqual(compareRows(refreshedRows, storeRows(path)), []);

renameSync(rebuildable, join(scratch, basename(root) + "-saved"));
mkdirSync(rebuildable);
const { SqliteGraphStore } = await import(
  pathToFileURL(join(candidate, "dist/graph/index.js"))
);
new SqliteGraphStore(path, refreshedRows.project[0]).close();
assert.deepEqual(storeRows(path).graph_files, []);
const cold = invoke(candidate, "index");
assert.equal(cold.exit, 0);
assert.deepEqual(compareRows(refreshedRows, storeRows(path)), []);
const wasm = (build) => createHash("sha256").update(
  readFileSync(join(build, "grammars/rust/tree-sitter-rust.wasm")),
).digest("hex");
assert.notEqual(wasm(base), wasm(candidate));
assert.equal(wasm(noBump), wasm(candidate));
console.log(JSON.stringify({
  node: process.version,
  grammar: { before: wasm(base), after: wasm(candidate) },
  original, before, unchanged, refreshed, after, repeated, cold,
  coldEqualsRefreshed: true,
  repeatEqualsRefreshed: true,
}, null, 2));
