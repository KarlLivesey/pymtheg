// SPDX-License-Identifier: MIT
import "../../test/isolated-config.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, checkout, capture] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(resolve(dist, file)));
const { executeGraph } = await load("graph/commands.js");
const { initializeWorkspace } = await load("project/workspace.js");
assert.ok(!existsSync(capture), "use a fresh capture file");
await initializeWorkspace(checkout);
try {
  await executeGraph(
    { command: "index", root: checkout },
    {
      signal: new AbortController().signal,
      progress: ({ phase, module, done, total }) => {
        if ((phase === "parse" && done % 100 === 0) || phase === "analyze")
          console.error(JSON.stringify({ phase, module, done, total }));
      },
    },
  );
} catch (error) {
  if (!existsSync(capture)) throw error;
}
assert.ok(existsSync(capture), "Rust analysis worker input not captured");
console.log("Captured production source-only Rust analysis input.");
