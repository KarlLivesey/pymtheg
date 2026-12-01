// Check whether an incoming Rust-only change has any inputs in this capture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [root, graph, output] = process.argv.slice(2);
const db = new DatabaseSync(graph, { readOnly: true });
const rustSources = db
  .prepare("SELECT path FROM graph_files WHERE path GLOB '*.rs' ORDER BY path")
  .all()
  .map((r) => r.path);
const cargoContexts = db
  .prepare(
    "SELECT path FROM graph_contexts WHERE path GLOB '*Cargo.toml' OR path GLOB '*Cargo.lock' OR path GLOB '*.rs' ORDER BY path",
  )
  .all()
  .map((r) => r.path);
const trackedRust = execFileSync("git", ["ls-files", "-z", "--", "*.rs"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
for (const files of [rustSources, cargoContexts, trackedRust])
  assert.equal(files.length, 0);
const result = {
  pin: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim(),
  rustSources,
  cargoContexts,
  trackedRust,
  rustRouteHasInputs: false,
};
writeFileSync(output, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result));
db.close();
