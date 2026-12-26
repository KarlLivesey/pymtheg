// SPDX-License-Identifier: MIT
// `npm test -- test/NAME.test.mjs …` runs the named files, whole. Otherwise
// both test tiers: `npm test` (the fast tier) runs every test file, skipping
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
const known = new Set(unitFiles());
const named = all.filter((arg) => known.has(arg));
const args = all.filter((arg) => arg !== shard && !known.has(arg));
const unknown = args.find((arg) => !arg.startsWith("-"));
if (unknown)
  throw Error(`${unknown} is not a test file here (test/NAME.test.mjs).`);
const full = args.includes("--full") || named.length > 0;
let files: string[];
if (named.length) files = named;
else if (shard) {
  const [index, count] = shard.slice("--shard=".length).split("/").map(Number);
  files = shardFiles(index!, count!);
} else files = [...known];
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
