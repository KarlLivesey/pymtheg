// SPDX-License-Identifier: MIT
// A version name longer than the stored shape allows must be refused before
// it is written; otherwise every later read of the plan's versions fails.
// Run from a built checkout: node evidence/plan-versions/repro-version-name.mjs
import { execFileSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dist = join(process.cwd(), "dist", "architecture");
const links = await import(join(dist, "code-links.js"));
const versions = await import(join(dist, "plan-versions-store.js"));
const root = await mkdtemp(join(tmpdir(), "pv-repro-"));
execFileSync(process.execPath, ["dist/cli/main.js", "init", root, "--name", "r"]);
await links.createRequirement({ root, id: "R1", title: "t" });
for (const [name, run] of [
  ["start", () => versions.changePlanVersion({ root, action: "start", id: "x".repeat(100) })],
  ["status", () => versions.planVersionStatus({ root })],
])
  try {
    await run();
    console.log(`${name}: ok`);
  } catch (error) {
    console.log(`${name}: refused ${error.code}`);
  }
