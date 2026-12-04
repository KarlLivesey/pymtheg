// SPDX-License-Identifier: MIT
// Use only on a copied compiled phase worker in scratch.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [worker, destination] = process.argv.slice(2);
assert.ok(worker.endsWith("/dist/graph/languages/rust/phase-worker.js"));
const code = readFileSync(worker, "utf8");
const anchor = "const request = workerData;";
assert.equal(code.split(anchor).length, 2);
writeFileSync(
  worker,
  `import { writeFileSync, renameSync } from "node:fs";
import { serialize } from "node:v8";
` +
    code.replace(
      anchor,
      `${anchor}
if (request.phase === "analyze") {
    const path = ${JSON.stringify(destination)};
    writeFileSync(path + ".part", serialize(request));
    renameSync(path + ".part", path);
    throw Error("C-87 captured analysis facts");
}`,
    ),
);
