// SPDX-License-Identifier: MIT
// Both test tiers. `npm test` (the fast tier) runs every test file, skipping
// the tests listed in test/heavy-tests.txt; `npm run test:full` passes
// --full and runs them all. Both run the same number of files at once: no
// test depends on machine speed or load (AGENTS.md). Other arguments are
// passed to node's test runner (for example --test-reporter=dot).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CONCURRENCY = 24;

const args = process.argv.slice(2);
const full = args.includes("--full");
const patterns = full
  ? []
  : readFileSync("test/heavy-tests.txt", "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));

// Facts every test file derives alike (test/isolated-config.mjs), kept
// once for this run and removed when it ends.
const runCache = mkdtempSync(join(tmpdir(), "pym-test-run-"));
const { status, signal } = spawnSync(
  process.execPath,
  [
    "--import",
    "./test/isolated-config.mjs",
    "--test",
    `--test-concurrency=${CONCURRENCY}`,
    ...patterns.map((p) => `--test-skip-pattern=${p}`),
    ...args.filter((arg) => arg !== "--full"),
    "test/*.test.mjs",
  ],
  { stdio: "inherit", env: { ...process.env, PYM_TEST_RUN_CACHE: runCache } },
);
rmSync(runCache, { recursive: true, force: true });
process.exitCode = status ?? (signal ? 1 : 0);
