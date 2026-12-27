// SPDX-License-Identifier: MIT
// How long each browser journey takes, which gui-check.mjs shares them out by.
//
//   node scripts/test/journey-times.ts <journeys.json> …
//
// takes the times of a run into journey-times.json, from what every shard keeps
// in CI (the artifacts "journey-times-<shard>"). A journey that is not measured
// yet counts as the median one, so a new one needs nothing; measure again when
// the shards have drifted apart.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const kept = "scripts/test/journey-times.json";
/** Seconds by journey. */
type Seconds = Record<string, number>;
interface Run {
  journeys: { file: string; started: string; finished: string }[];
}

export function journeyTimes(files: readonly string[]): Map<string, number> {
  const seconds = JSON.parse(readFileSync(kept, "utf8")) as Seconds;
  const known = Object.values(seconds).sort((a, b) => a - b),
    median = known[Math.floor(known.length / 2)] ?? 1;
  return new Map(files.map((file) => [file, seconds[file] ?? median]));
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const seconds = process.argv
    .slice(2)
    .flatMap((path) => (JSON.parse(readFileSync(path, "utf8")) as Run).journeys)
    .map(({ file, started, finished }): [string, number] => [
      file,
      (Date.parse(finished) - Date.parse(started)) / 1000,
    ])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (!seconds.length) throw Error("Name the journeys.json of each shard.");
  writeFileSync(
    kept,
    `${JSON.stringify(Object.fromEntries(seconds), null, 2)}\n`,
  );
}
