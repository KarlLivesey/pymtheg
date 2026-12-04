// SPDX-License-Identifier: MIT
// The fast test tier (`npm test`): every test file, skipping the tests listed
// in test/heavy-tests.txt. `npm run test:full` runs them all. Extra arguments
// are passed to node's test runner (for example --test-reporter=dot).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CONCURRENCY = 24;

const patterns = readFileSync("test/heavy-tests.txt", "utf8")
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
    ...process.argv.slice(2),
    "test/*.test.mjs",
  ],
  { stdio: "inherit" },
);
process.exitCode = status ?? (signal ? 1 : 0);
