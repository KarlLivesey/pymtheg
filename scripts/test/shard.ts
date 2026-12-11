// SPDX-License-Identifier: MIT
// The test files of shard i of n, balanced by measured duration
// (scripts/test/durations.json), one per line, slowest first.
//
//   node scripts/test/shard.ts <i> <n> [--durations <json>]
//
// Files are placed slowest first, each on the shard with the least time so
// far. A shared module's tests (a harness imported by test files) count
// towards the files that import it; a file with no measurement counts as the
// median file. Every test/*.test.mjs file is on exactly one shard.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { DurationsSummary } from "./durations.ts";

/** Measured milliseconds per test file. */
export function fileTimes(
  summary: DurationsSummary,
  files: string[],
  importsOf: (file: string) => string[],
): Map<string, number> {
  const times = new Map<string, number | undefined>(
    files.map((file) => [file, undefined]),
  );
  for (const entry of summary.files) {
    // Wall time where measured: a file whose tests run at once takes less
    // than their sum.
    const ms = entry.wallMs ?? entry.ms;
    if (times.has(entry.file)) {
      times.set(entry.file, (times.get(entry.file) ?? 0) + ms);
      continue;
    }
    const name = entry.file.slice(entry.file.lastIndexOf("/") + 1);
    const importers = files.filter((file) => importsOf(file).includes(name));
    for (const file of importers)
      times.set(file, (times.get(file) ?? 0) + ms / importers.length);
  }
  const known = [...times.values()]
    .filter((ms) => ms !== undefined)
    .sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)]! : 1;
  return new Map([...times].map(([file, ms]) => [file, ms ?? median]));
}

/** One shard: its files and their summed milliseconds. */
export interface Shard {
  ms: number;
  files: string[];
}

/** The files of each of `count` shards, slowest first within each. */
export function shards(times: Map<string, number>, count: number): Shard[] {
  const bins = Array.from(
    { length: count },
    (): Shard => ({ ms: 0, files: [] }),
  );
  const order = [...times].sort(
    ([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const [file, ms] of order) {
    const bin = bins.reduce((least, b) => (b.ms < least.ms ? b : least));
    bin.ms += ms;
    bin.files.push(file);
  }
  return bins;
}

/** The files of shard `index` (1-based) of `count`, from the working directory. */
export function shardFiles(
  index: number,
  count: number,
  durations = "scripts/test/durations.json",
): string[] {
  if (!(Number.isInteger(count) && count >= 1 && index >= 1 && index <= count))
    throw Error(`no shard ${index} of ${count}`);
  const files = readdirSync("test")
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => `test/${name}`)
    .sort();
  const imports = (file: string) =>
    [
      ...readFileSync(file, "utf8").matchAll(/from\s+["']\.\/([^"']+)["']/g),
    ].map((m) => m[1]!);
  const summary = JSON.parse(
    readFileSync(durations, "utf8"),
  ) as DurationsSummary;
  return shards(fileTimes(summary, files, imports), count)[index - 1]!.files;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      durations: { type: "string", default: "scripts/test/durations.json" },
    },
  });
  const [index, count] = positionals.map(Number);
  process.stdout.write(
    shardFiles(index!, count!, values.durations).join("\n") + "\n",
  );
}
