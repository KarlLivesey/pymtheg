// SPDX-License-Identifier: MIT
// PUB-2: Pymtheg reports the version npm publishes. `--version`, MCP server
// info, doctor and report tool versions read it from package.json at run
// time; the lock root must agree.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const json = (path) =>
  JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

test("--version prints the package version, and the lock agrees", () => {
  const pkg = json("package.json");
  const lock = json("package-lock.json");
  const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
  const run = spawnSync(process.execPath, [cli, "--version"], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, `${pkg.version}\n`);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
});
