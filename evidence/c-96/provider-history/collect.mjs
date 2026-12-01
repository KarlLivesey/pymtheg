// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [scratch] = process.argv.slice(2);
const read = (file) => readFileSync(join(scratch, file), "utf8");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const phases = ["both", "stabilization", "presence", "observe"];
const modes = ["reference", "candidate", "observe"];
function events(file) {
  const stats = {};
  for (const line of read(file).split("\n")) {
    if (!line.startsWith('{"probe":"c95-helper"')) continue;
    for (const [phase, counts] of Object.entries(JSON.parse(line).stats)) {
      const total = (stats[phase] ??= {});
      for (const [key, n] of Object.entries(counts))
        total[key] = (total[key] ?? 0) + n;
    }
  }
  return stats;
}
const main = JSON.parse(read("equality-both.json"));
const equality = {};
for (const mode of phases) {
  const name = "equality-" + mode;
  const run = JSON.parse(read(name + ".json"));
  assert.equal(run.fixtureComparisons, 44);
  assert.equal(Object.keys(run.fixtures).length, 22);
  assert.deepEqual(run.fixtures, main.fixtures);
  assert.deepEqual(run.ripgrep.counts, main.ripgrep.counts);
  equality[mode] = {
    fixtureComparisons: run.fixtureComparisons,
    fixtureDigest: digest(JSON.stringify(run.fixtures)),
    ripgrep: run.ripgrep,
    scopedQueries: events(name + ".stderr"),
  };
}
const extra = {};
const extraMain = JSON.parse(read("extra-both.json"));
for (const mode of ["both", "observe"]) {
  const name = "extra-" + mode;
  const run = JSON.parse(read(name + ".json"));
  assert.equal(run.fixtureComparisons, 128);
  assert.equal(Object.keys(run.fixtures).length, 64);
  assert.deepEqual(run.fixtures, extraMain.fixtures);
  extra[mode] = {
    fixtureComparisons: run.fixtureComparisons,
    fixtureDigest: digest(JSON.stringify(run.fixtures)),
    scopedQueries: events(name + ".stderr"),
  };
}
assert.deepEqual(equality.both.scopedQueries, equality.observe.scopedQueries);
assert.deepEqual(extra.both.scopedQueries, extra.observe.scopedQueries);
assert.deepEqual(equality.stabilization.scopedQueries, {
  stabilization: equality.both.scopedQueries.stabilization,
});
assert.deepEqual(equality.presence.scopedQueries, {
  presence: equality.both.scopedQueries.presence,
});
const tests = Object.fromEntries(
  modes.map((mode) => [
    mode,
    Object.fromEntries(
      ["helper", "macro"].map((test) => {
        const file = test + "-" + mode + ".tap";
        const tap = read(file);
        const passed = Number(tap.match(/ℹ pass (\d+)/)?.[1]);
        const failed = Number(tap.match(/ℹ fail (\d+)/)?.[1]);
        assert.ok(passed > 0);
        assert.equal(failed, 0);
        return [test, { passed, failed, scopedQueries: events(file) }];
      }),
    ),
  ]),
);
const resolver = "dist/graph/languages/rust/resolve.js";
console.log(
  JSON.stringify(
    {
      main: "77d94ca767e3867220a68560472d983d6566b82c",
      ripgrepPin: "178cc027e283fd965cb72d0a7395b219eada170c",
      node: process.version,
      heap: "default",
      resolverSha256: Object.fromEntries(
        ["reference", "candidate"].map((mode) => [
          mode,
          digest(read(mode + "/" + resolver)),
        ]),
      ),
      equality,
      extra,
      tests,
    },
    null,
    2,
  ),
);
