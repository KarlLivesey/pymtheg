// SPDX-License-Identifier: MIT
// Both test tiers. `npm test` (the fast tier) runs every test file, skipping
// the tests listed in test/heavy-tests.txt; `npm run test:full` passes
// --full and runs them all. Both run the same number of files at once: no
// test depends on machine speed or load (AGENTS.md). Other arguments are
// passed to node's test runner (for example --test-reporter=dot).
// --shard=i/n runs only shard i of n, balanced by measured duration
// (shard.ts); PYM_TEST_CONCURRENCY sets how many files run at once.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { unitFiles } from "./files.ts";
import { shardFiles } from "./shard.ts";

const CONCURRENCY = Number(process.env.PYM_TEST_CONCURRENCY) || 24;

const all = process.argv.slice(2);
const shard = all.find((arg) => arg.startsWith("--shard="));
const args = all.filter((arg) => arg !== shard);
const full = args.includes("--full");
let files: string[];
if (shard) {
  const [index, count] = shard.slice("--shard=".length).split("/").map(Number);
  files = shardFiles(index!, count!);
} else files = unitFiles();
if (!files.length) throw Error("No unit test files selected.");
const patterns = full
  ? []
  : readFileSync("test/heavy-tests.txt", "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));

const { status, error } = spawnSync(
  process.execPath,
  [
    "--import",
    "./test/isolated-config.ts",
    "--test",
    `--test-concurrency=${CONCURRENCY}`,
    ...patterns.map((p) => `--test-skip-pattern=${p}`),
    ...args.filter((arg) => arg !== "--full"),
    ...files,
  ],
  { stdio: "inherit" },
);
if (error) throw error;
process.exitCode = status ?? 1;
