// SPDX-License-Identifier: MIT
// Regenerate test/heavy-tests.txt, the tests that `npm test` skips and
// `npm run test:full` runs, from a durations JSON (durations.ts).
//
//   node scripts/test/heavy-list.ts [--threshold <ms>] [--durations <json>]
//     [--out <file>]
//
// Every test that took at least the threshold is listed. A file whose tests
// are all listed is still loaded by the fast tier, but runs none of them:
// a single real-toolchain test must not set the fast tier's wall time.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { DurationsSummary, ListedUnit } from "./durations.ts";

/** A listed unit at or over the threshold, with its test file. */
interface HeavyTest extends ListedUnit {
  file: string;
}

const DEFAULTS = {
  threshold: "2000",
  durations: "scripts/test/durations.json",
  out: "test/heavy-tests.txt",
};

const escapeRegExp = (text: string) =>
  text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/\n/g, "\\n");

/** The skip patterns for one durations summary, slowest first. */
export function heavyTests(
  summary: DurationsSummary,
  thresholdMs: number,
): HeavyTest[] {
  if (thresholdMs < summary.listFloorMs)
    throw new Error(
      `threshold ${thresholdMs} ms is below the summary's listing floor of ${summary.listFloorMs} ms`,
    );
  const heavy = summary.files.flatMap((file) =>
    file.listed
      .filter((t) => t.ms >= thresholdMs)
      .map((t) => ({ file: file.file, ...t })),
  );
  return heavy.sort((a, b) => b.ms - a.ms);
}

function render(heavy: HeavyTest[], thresholdMs: number, source: string) {
  const lines = [
    "# Tests that `npm test` skips and `npm run test:full` runs: one anchored",
    "# --test-skip-pattern per line, matched against the test's full name",
    "# (suite names joined by spaces). Generated; do not edit by hand:",
    `#   node scripts/test/heavy-list.ts --threshold ${thresholdMs} --durations ${source}`,
  ];
  let file: string | null = null;
  for (const t of [...heavy].sort(
    (a, b) => a.file.localeCompare(b.file) || b.ms - a.ms,
  )) {
    if (t.file !== file) lines.push("", `# ${(file = t.file)}`);
    lines.push(`/^${escapeRegExp(t.name)}$/`);
  }
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { values } = parseArgs({
    options: {
      threshold: { type: "string", default: DEFAULTS.threshold },
      durations: { type: "string", default: DEFAULTS.durations },
      out: { type: "string", default: DEFAULTS.out },
    },
  });
  const thresholdMs = Number(values.threshold);
  const summary = JSON.parse(
    readFileSync(values.durations, "utf8"),
  ) as DurationsSummary;
  const heavy = heavyTests(summary, thresholdMs);
  writeFileSync(values.out, render(heavy, thresholdMs, values.durations));
  const skippedMs = heavy.reduce((s, t) => s + t.ms, 0);
  console.log(
    `${heavy.length} heavy tests (${(skippedMs / 1000).toFixed(0)} s of ${(summary.totalMs / 1000).toFixed(0)} s summed) written to ${values.out}`,
  );
}
