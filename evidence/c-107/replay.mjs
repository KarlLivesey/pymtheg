// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deserialize } from "node:v8";

const [dist, capture, reference] = process.argv.slice(2);
const limit = Number(process.env.C107_FIND_LIMIT);
assert.ok(Number.isSafeInteger(limit) && limit > 0);
const load = (directory) =>
  import(pathToFileURL(resolve(directory, "graph/languages/rust/index.js")));
const bytes = readFileSync(capture);
const { phase, context } = deserialize(bytes);
assert.equal(phase, "analyze");
assert.equal(context.toolchain, undefined);
const input = {
  sha256: createHash("sha256").update(bytes).digest("hex"),
  bytes: bytes.length,
  files: context.files.length,
  contexts: context.contextFiles.length,
  links: context.files.reduce(
    (total, file) => total + file.result.links.length,
    0,
  ),
};
console.error(JSON.stringify({ input, limit, node: process.version }));

const { rustPhases } = await load(dist);
let output;
let status = "completed";
try {
  output = rustPhases.analyze(context);
} catch (error) {
  if (error.message !== "C107_FIND_LIMIT") throw error;
  status = "find-limit";
}
let referenceEqual = null;
if (reference) {
  assert.equal(status, "completed", "control must reach the end of analysis");
  const { rustPhases: baseline } = await load(reference);
  assert.deepEqual(output, baseline.analyze(deserialize(bytes).context));
  referenceEqual = true;
}
const report = globalThis.c107Report();
assert.ok(report.entries <= limit);
if (status === "find-limit") {
  assert.equal(report.entries, limit);
  assert.ok(report.blocked);
}
console.log(
  JSON.stringify(
    { input, limit, node: process.version, status, referenceEqual, report },
    null,
    2,
  ),
);
