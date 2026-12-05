// SPDX-License-Identifier: MIT
// Both test tiers. `npm test` (the fast tier) runs every test file, skipping
// the tests listed in test/heavy-tests.txt; `npm run test:full` passes
// --full and runs them all. Both run the same number of files at once: no
// test depends on machine speed or load (AGENTS.md). Other arguments are
// passed to node's test runner (for example --test-reporter=dot).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CONCURRENCY = 24;

const args = process.argv.slice(2);
const full = args.includes("--full");
const patterns = full
  ? []
  : readFileSync("test/heavy-tests.txt", "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));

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
  { stdio: "inherit" },
);
process.exitCode = status ?? (signal ? 1 : 0);
