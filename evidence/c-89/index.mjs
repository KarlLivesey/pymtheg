// SPDX-License-Identifier: MIT
import "../../test/isolated-config.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, checkout, phase, mode = "source"] = process.argv.slice(2);
assert.ok(["cold", "warm"].includes(phase));
assert.ok(["source", "offline"].includes(mode));
const load = (file) => import(pathToFileURL(resolve(dist, file)));
const { executeGraph } = await load("graph/commands.js");
const { initializeWorkspace } = await load("project/workspace.js");
const { storagePath } = await load("storage/local.js");
assert.equal(existsSync(storagePath(checkout, "graph")), phase === "warm");
if (phase === "cold")
  await initializeWorkspace(
    checkout,
    undefined,
    mode === "offline" ? { trust: "trusted" } : {},
  );
const aborter = new AbortController();
process.once("SIGINT", () => aborter.abort(Error("diagnostic cancellation")));
try {
  const report = await executeGraph(
    { command: "index", root: checkout },
    {
      signal: aborter.signal,
      progress: ({ phase, module, done, total }) => {
        if (phase !== "inventory" && (phase !== "parse" || done % 100 === 0))
          console.error(JSON.stringify({ phase, module, done, total }));
      },
    },
  );
  const { complete, report: index } = report.sync;
  const rust = report.toolchain?.rust;
  console.log(
    JSON.stringify({
      phase,
      mode,
      complete,
      status: report.status,
      analysisErrors: index?.analysisErrors.length ?? 0,
      resolutionErrors: index?.resolutionErrors.length ?? 0,
      counts: report.counts,
      rust: rust ? { state: rust.state, cached: rust.cached } : null,
    }),
  );
  if (!complete || (mode === "offline" && rust?.state !== "used"))
    process.exitCode = 2;
} catch (error) {
  if (!aborter.signal.aborted) throw error;
  console.log(JSON.stringify({ phase, mode, complete: false, aborted: true }));
  process.exitCode = 130;
}
