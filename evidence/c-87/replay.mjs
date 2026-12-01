// SPDX-License-Identifier: MIT
// Replay the production worker's captured source-only request. Never publish it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deserialize } from "node:v8";

const [dist, capture] = process.argv.slice(2);
const { rustPhases } = await import(
  pathToFileURL(resolve(dist, "graph/languages/rust/index.js"))
);
const bytes = readFileSync(capture);
const { phase, context } = deserialize(bytes);
assert.equal(phase, "analyze");
assert.equal(context.toolchain, undefined);
const input = {
  files: context.files.length,
  contexts: context.contextFiles.length,
  parsedLinks: context.files.reduce((n, f) => n + f.result.links.length, 0),
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
console.error(JSON.stringify({ input }));
let status = "completed";
try {
  rustPhases.analyze(context);
} catch (error) {
  if (error.message === "C87_FIND_LIMIT") status = "find-limit";
  else if (error.message === "C87_IMPORT_LIMIT") status = "import-limit";
  else throw error;
}
assert.ok(globalThis.__c87?.length);
function queryReceipt(query) {
  if (!query) return null;
  return {
    sha256: createHash("sha256").update(JSON.stringify(query)).digest("hex"),
    spelling: /^[a-z_][a-z0-9_]*$/.test(query[2]) ? query[2] : null,
  };
}
const runs = globalThis.__c87.map(
  ({ running, last, completedPrefix, rootDigest, ...counts }) => ({
    ...counts,
    running: queryReceipt(running),
    last: last && { query: queryReceipt(last.query), answer: last.answer },
    completedDigest: rootDigest(),
    completedPrefix: completedPrefix.map(({ query, answer }) => ({
      query: queryReceipt(query),
      answer,
    })),
  }),
);
console.log(JSON.stringify({ input, status, runs }, null, 2));
