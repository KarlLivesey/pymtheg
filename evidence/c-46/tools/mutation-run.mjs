// SPDX-License-Identifier: MIT
// C-46 review 6: runs the mutations of LIST.json (mutation-list.mjs) one at
// a time: applies one at its exact line, builds (type errors still emit),
// runs the stage-1 tests and, if they pass, the stage-2 tests; restores the
// source. Prints one JSON line per mutation: { file, line, text, killedBy }
// where killedBy is "stage1", "stage2" or null (survived).
// Usage, from the repository root on a scratch copy (SHARD of SHARDS runs
// every SHARDS-th mutation, for parallel copies):
//   node evidence/c-46/tools/mutation-run.mjs LIST.json [SHARD SHARDS]
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [shard = 0, shards = 1] = process.argv.slice(3).map(Number);
const list = JSON.parse(readFileSync(process.argv[2], "utf8")).filter(
  (_, index) => index % shards === shard,
);
const STAGE1 = [
  "test/graph-typescript-entry-convention.test.mjs",
  "test/graph-typescript-build-output.test.mjs",
];
const STAGE2 = [
  "test/graph-typescript-installed.test.mjs",
  "test/graph-typescript-resolution.test.mjs",
  "test/graph-index-memory.test.mjs",
];
const build = () => spawnSync("npx", ["tsc", "-p", "."], { stdio: "ignore" });
const passes = (files) =>
  spawnSync("node", ["--test", "--test-concurrency=4", ...files], {
    stdio: "ignore",
  }).status === 0;
for (const mutation of list) {
  const original = readFileSync(mutation.file, "utf8");
  const lines = original.split("\n");
  if (lines[mutation.line - 1] !== mutation.text) {
    console.log(JSON.stringify({ ...mutation, killedBy: "line-mismatch" }));
    continue;
  }
  try {
    lines[mutation.line - 1] = mutation.mutant;
    writeFileSync(mutation.file, lines.join("\n"));
    build();
    const killedBy = !passes(STAGE1) ? "stage1" : !passes(STAGE2) ? "stage2" : null;
    console.log(
      JSON.stringify({ file: mutation.file, line: mutation.line, text: mutation.text.trim(), killedBy }),
    );
  } finally {
    writeFileSync(mutation.file, original);
  }
}
build();
