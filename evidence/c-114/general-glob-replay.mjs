// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deserialize, getHeapStatistics } from "node:v8";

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
  if (error.message === "C107_FIND_LIMIT") status = "find-limit";
  else if (error.message === "C107_HELPER_LIMIT") status = "helper-limit";
  else if (error.message === "C107_PROVIDER_PROBE") status = "provider-probe";
  else throw error;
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
} else if (status === "helper-limit") {
  assert.equal(report.stages.at(-1)?.name, "helper-stabilization");
  assert.equal(
    report.stages.at(-1)?.completed,
    Number(process.env.C107_HELPER_PREFIX),
  );
} else if (status === "provider-probe") {
  assert.ok(report.providerProbe);
}
console.log(
  JSON.stringify(
    {
      input,
      limit,
      node: process.version,
      nodeOptions: process.env.NODE_OPTIONS ?? null,
      heapSizeLimitBytes: getHeapStatistics().heap_size_limit,
      resolverSha256: createHash("sha256")
        .update(readFileSync(resolve(dist, "graph/languages/rust/resolve.js")))
        .digest("hex"),
      status,
      referenceEqual,
      report,
      pruning: globalThis.c114Stats ?? null,
      ...(globalThis.c107ScopedRuns
        ? { scoped: globalThis.c107ScopedRuns }
        : {}),
    },
    null,
    2,
  ),
);
