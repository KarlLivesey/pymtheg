// SPDX-License-Identifier: MIT
// Validate bounded comparisons and retain only names, counts and digests.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const [kind, scratch = process.env.PYM_SCRATCH] = process.argv.slice(2);
const read = (name) => readFileSync(join(scratch, name), "utf8");
const json = (name) => JSON.parse(read(name + ".json"));

function arrow() {
  const limits = {
    "main-prefix": [7748, 4000000],
    "negative-main-prefix": [7748, 4000000],
    "early-prefix": [19299, 4000000],
    "negative-early-prefix": [19299, 4000000],
    "early-hot": [0, 3000000],
    "negative-early-hot": [19300, 4000000],
    "negative-main-extended": [0, 6000000],
    "negative-main-checkpoint": [0, 3000000],
    "negative-early-checkpoint": [0, 3000000],
    "opacity-prefix": [0, 4000000, 6700],
    "negative-opacity-prefix": [0, 4000000, 6700],
    "negative-two-extended": [0, 6000000],
  };
  let input;
  const runs = {};
  for (const [
    name,
    [queryLimit, findLimit, opacityQueryLimit = 0],
  ] of Object.entries(limits)) {
    const output = json(name);
    const exit = Number(read(name + ".exit").trim());
    assert.equal(exit, 0, name);
    input ??= output.input;
    assert.deepEqual(output.input, input);
    assert.equal(output.runs.length, 1);
    const [
      {
        c90,
        completedDigest,
        completedRoots,
        calls,
        stages,
        running,
        revisionClears,
      },
    ] = output.runs;
    assert.deepEqual(c90.sources, {});
    assert.equal(c90.macroUnits, 0);
    runs[name] = {
      status: output.status,
      exit,
      queryLimit,
      opacityQueryLimit,
      findLimit,
      completedRoots,
      completedDigest,
      calls,
      running,
      eligible: c90.eligible,
      checked: c90.checked,
      skipped: c90.skipped,
      ...(c90.range
        ? {
            range: c90.range,
            opacityCompleted: c90.opacityCompleted,
            opacityDigest: c90.opacityDigest,
            skippedStages: c90.skippedStages,
          }
        : {}),
      promotions: c90.promotion,
      revisionClears,
      cacheBeforeBoundary: c90.beforeFirstClear,
      cacheAfterBoundary: c90.afterFirstClear,
      stages: Object.fromEntries(
        Object.entries(stages)
          .filter(([, s]) => s.calls)
          .map(([phase, s]) => [
            phase,
            {
              find: s.calls,
              evaluated: s.computed,
              globs: s.globBases,
              completeMemoHits: s.outcomes["complete-memo"] ?? 0,
              contextualHits: s.outcomes["context-memo"] ?? 0,
              enteredQueries: s.standardImports,
              returnedQueries: s.standardImportsCompleted,
            },
          ]),
      ),
      ...(c90.tracked ? { query19300: c90.tracked } : {}),
    };
  }
  for (const name of ["main-prefix", "early-prefix"]) {
    const reference = runs[name];
    const negative = runs["negative-" + name];
    assert.equal(reference.completedRoots, reference.queryLimit);
    assert.equal(negative.completedRoots, reference.completedRoots);
    assert.equal(negative.completedDigest, reference.completedDigest);
    assert.equal(negative.skipped, reference.checked);
  }
  const hot = runs["early-hot"];
  const skipped = runs["negative-early-hot"];
  assert.equal(hot.completedRoots, 19299);
  assert.equal(hot.completedDigest, runs["early-prefix"].completedDigest);
  assert.equal(
    hot.running.sha256,
    "45f01601dc65c3889248b69d8ea8f3fdc2797fb9fa16f5fff47d7ac17d7d5275",
  );
  assert.equal(skipped.query19300.sha256, hot.running.sha256);
  assert.equal(skipped.query19300.answer, false);
  assert.equal(skipped.query19300.callsAfter, skipped.query19300.callsBefore);
  assert.deepEqual(
    skipped.query19300.cacheAfter,
    skipped.query19300.cacheBefore,
  );
  assert.equal(skipped.completedRoots, 19300);
  const opacity = runs["opacity-prefix"];
  const negativeOpacity = runs["negative-opacity-prefix"];
  assert.equal(opacity.opacityCompleted, opacity.opacityQueryLimit);
  assert.equal(negativeOpacity.opacityCompleted, opacity.opacityCompleted);
  assert.equal(negativeOpacity.opacityDigest, opacity.opacityDigest);
  assert.equal(negativeOpacity.completedDigest, opacity.completedDigest);
  assert.ok(negativeOpacity.skippedStages["opacity-accumulation"] > 0);
  return {
    pin: "5e2595eac90f715c07ea602e46b1ae21b40b8891",
    node: process.versions.node,
    heap: "default",
    input: {
      ...input,
      bytes: statSync(join(scratch, "arrow-analysis.v8")).size,
    },
    watchedNameInventory: json("inventory").runs[0].c90.sources,
    inputFailures: json("inventory").runs[0].c90.failedFiles,
    captureAttempts: [
      { wallLimitSeconds: 240, exit: 124, lastPublishedRustParseCount: 600 },
      { wallLimitSeconds: 900, exit: Number(read("capture.exit").trim()) },
    ],
    runs,
  };
}

function fixtures() {
  const { totals, cases } = json("fixtures-final");
  const twoPasses = json("fixtures-two");
  assert.equal(totals.comparisons, Object.keys(cases).length * 4);
  assert.equal(totals.checked, totals.skipped);
  assert.equal(twoPasses.totals.comparisons, totals.comparisons);
  assert.equal(twoPasses.totals.checked, twoPasses.totals.skipped);
  assert.ok(twoPasses.totals.skipped > totals.skipped);
  for (const [name, { sha256 }] of Object.entries(cases))
    assert.equal(twoPasses.cases[name].sha256, sha256, name);
  const reference = (name) => cases[name].runs[0].reference;
  const observed = (name, section, key) =>
    reference(name).some((run) => run[section][key] > 0);
  for (const [name, guard] of [
    ["macroUse", "visible-macro"],
    ["textual", "textual"],
    ["noStd", "unavailable"],
    ["noPrelude", "no-prelude"],
    ["qualifiedShadow", "qualified-prefix"],
  ])
    assert.ok(observed(name, "guards", guard), name);
  assert.ok(observed("generatedRebind", "rebinds", "named"));
  assert.ok(observed("generatedWildcard", "rebinds", "wildcard"));
  assert.ok(observed("semanticExport", "sources", "table-semantic-macro"));
  assert.ok(observed("unverifiedExport", "sources", "table-unverified"));
  assert.ok(observed("explicitAlias", "positiveSources", "nearest-explicit"));
  assert.ok(observed("crossCrateGlob", "positiveSources", "lookup-symbol"));
  assert.ok(
    observed("possibleAliasOnly", "positiveSources", "possible-import-name"),
  );
  assert.ok(!observed("possibleAliasOnly", "positiveSources", "lookup-symbol"));
  assert.ok(reference("failedInput").some((run) => run.failed === 1));
  return {
    firstPass: totals,
    twoPasses: twoPasses.totals,
    cases: Object.fromEntries(
      Object.entries(cases).map(([name, { counts, sha256, runs }]) => [
        name,
        {
          rows: counts,
          sha256,
          observed: reference(name)
            .map(({ sources, positiveSources, guards, rebinds }) => ({
              sources,
              positiveSources,
              guards,
              rebinds,
            }))
            .filter(
              (run, index, all) =>
                all.findIndex(
                  (other) => JSON.stringify(other) === JSON.stringify(run),
                ) === index,
            ),
          find: runs.map(({ early, reference, negative }) => ({
            early,
            shadow: reference.map((r) => r.find),
            negative: negative.map((r) => r.find),
          })),
        },
      ]),
    ),
  };
}
assert.ok(["arrow", "fixtures"].includes(kind));
console.log(JSON.stringify(kind === "arrow" ? arrow() : fixtures(), null, 2));
