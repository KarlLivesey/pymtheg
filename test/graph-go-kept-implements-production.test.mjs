// SPDX-License-Identifier: MIT
// C-56 review: the kept implements decisions in production mode, with
// PYMTHEG_TEST and PYMTHEG_CHECK_KEPT unset, so a reuse is not made again
// and checked. The test suite sets PYMTHEG_TEST (which turns the check on),
// so these run in child processes without it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const production = () => {
  const env = { ...process.env };
  delete env.PYMTHEG_TEST;
  delete env.PYMTHEG_CHECK_KEPT;
  // A nested `node --test` reports to its parent runner otherwise.
  delete env.NODE_TEST_CONTEXT;
  // The isolated configuration and cache folders stay (test/isolated-config.mjs).
  return env;
};

test("production: Sol's fixture through the MCP worker reuses the decisions and equals cold", () => {
  const scratch = mkdtempSync(join(tmpdir(), "c56-production-"));
  try {
    const run = spawnSync(
      process.execPath,
      ["test/fixtures/go-kept/production-repro.mjs", scratch],
      { encoding: "utf8", env: production() },
    );
    assert.equal(run.status, 0, run.stderr + run.stdout);
    assert.match(run.stdout, /^ok /m);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("production: every C-56 session test with both check flags unset", () => {
  const run = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-concurrency=1",
      "test/graph-go-kept-implements.test.mjs",
    ],
    { encoding: "utf8", env: production() },
  );
  assert.equal(run.status, 0, run.stdout.slice(-4000) + run.stderr);
  assert.match(run.stdout, /ℹ fail 0/);
});
