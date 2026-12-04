// SPDX-License-Identifier: MIT
// Regenerate test/heavy-tests.txt, the tests that `npm test` skips and
// `npm run test:full` runs, from a durations JSON (durations.mjs).
//
//   node scripts/test/heavy-list.mjs [--threshold <ms>] [--durations <json>]
//     [--out <file>]
//
// Every test that took at least the threshold is listed, except that each
// file keeps its fastest test when all of its tests are over the threshold,
// so the fast tier still loads and exercises every test file.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const DEFAULTS = {
  threshold: "5000",
  durations: "scripts/test/durations.json",
  out: "test/heavy-tests.txt",
};

const escapeRegExp = (text) =>
  text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/\n/g, "\\n");

/** The skip patterns for one durations summary, slowest first. */
export function heavyTests(summary, thresholdMs) {
  if (thresholdMs < summary.listFloorMs)
    throw new Error(
      `threshold ${thresholdMs} ms is below the summary's listing floor of ${summary.listFloorMs} ms`,
    );
  const heavy = [];
  for (const file of summary.files) {
    const over = file.listed.filter((t) => t.ms >= thresholdMs);
    if (over.length === 0) continue;
    // listed is slowest first; when nothing is under the threshold, keep the
    // last (fastest) test so the file still runs.
    const skipped = over.length === file.units ? over.slice(0, -1) : over;
    for (const t of skipped) heavy.push({ file: file.file, ...t });
  }
  return heavy.sort((a, b) => b.ms - a.ms);
}

function render(heavy, thresholdMs, source) {
  const lines = [
    "# Tests that `npm test` skips and `npm run test:full` runs: one anchored",
    "# --test-skip-pattern per line, matched against the test's full name",
    "# (suite names joined by spaces). Generated; do not edit by hand:",
    `#   node scripts/test/heavy-list.mjs --threshold ${thresholdMs} --durations ${source}`,
  ];
  let file = null;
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
  const summary = JSON.parse(readFileSync(values.durations, "utf8"));
  const heavy = heavyTests(summary, thresholdMs);
  writeFileSync(values.out, render(heavy, thresholdMs, values.durations));
  const skippedMs = heavy.reduce((s, t) => s + t.ms, 0);
  console.log(
    `${heavy.length} heavy tests (${(skippedMs / 1000).toFixed(0)} s of ${(summary.totalMs / 1000).toFixed(0)} s summed) written to ${values.out}`,
  );
}
