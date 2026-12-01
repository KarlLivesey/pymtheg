// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const [scratch] = process.argv.slice(2);
function replay(build) {
  const read = (suffix) => readFileSync(join(scratch, build + suffix), "utf8");
  const events = read(".stderr")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map(JSON.parse);
  const byProbe = Object.fromEntries(
    events.map((e) => [e.probe ?? "input", e]),
  );
  const exit = Number(read(".exit").trim());
  const run = exit === 0 ? JSON.parse(read(".json")) : undefined;
  const times = statSync(join(scratch, build + ".json"));
  return {
    exit,
    elapsedSeconds:
      times.birthtimeMs > 0
        ? Math.round((times.mtimeMs - times.birthtimeMs) / 1000)
        : undefined,
    status:
      run?.status ??
      (exit === 124 ? "wall-limit" : exit === 137 ? "killed" : "failure"),
    input: byProbe.input?.input,
    completedWorker:
      run?.status === "completed" &&
      run.runs.map((r) => ({
        calls: r.calls,
        stages: Object.fromEntries(
          Object.entries(r.stages).map(([stage, v]) => [
            stage,
            {
              calls: v.calls,
              globBases: v.globBases,
              activeCycles: v.outcomes["active-cycle"] ?? 0,
            },
          ]),
        ),
        postExport: r.c91?.stages,
      })),
    prefix: byProbe["c96-paired-prefix"],
    cutoff: byProbe["find-limit"],
    formerCutoff: byProbe["c96-paired-former-cutoff"],
    exemption: byProbe["c96-paired-exemption"],
    owner: byProbe["c96-paired-owner"],
    lexical: byProbe["c96-lexical"],
  };
}
const reference = replay("reference");
const variant = replay("variant");
const all = replay("all");
assert.deepEqual(reference.input, variant.input);
assert.deepEqual(reference.input, all.input);
assert.equal(reference.status, "find-limit");
assert.equal(reference.cutoff.calls, 575000);
assert.equal(reference.cutoff.activeRoot.ordinal, 235);
assert.equal(reference.cutoff.activeRoot.raw, "ResolutionObserver");
assert.equal(reference.cutoff.activeRoot.entries, 372);
assert.equal(reference.cutoff.activeRoot.globBases, 363);
assert.equal(reference.prefix.rows.length, 234);
assert.equal(reference.cutoff.helperAbsence.presence, 707);

function prefixDiff(run) {
  if (!run.prefix) return null;
  assert.equal(run.prefix.rows.length, reference.prefix.rows.length);
  const changes = [];
  let priorComplete = 0;
  let changedPriorComplete = 0;
  let priorUniqueComplete = 0;
  let changedPriorUniqueComplete = 0;
  let becameComplete = 0;
  let changedCandidateSummaries = 0;
  for (const [i, expected] of reference.prefix.rows.entries()) {
    const actual = run.prefix.rows[i];
    assert.deepEqual(actual.key, expected.key);
    assert.equal(expected.candidates.length, expected.symbols);
    assert.equal(actual.candidates.length, actual.symbols);
    if (expected.complete) priorComplete++;
    if (expected.complete && expected.symbols === 1) priorUniqueComplete++;
    if (JSON.stringify(actual) === JSON.stringify(expected)) continue;
    if (expected.complete) changedPriorComplete++;
    if (!expected.complete && actual.complete) becameComplete++;
    if (
      expected.symbols !== actual.symbols ||
      JSON.stringify(expected.candidates) !== JSON.stringify(actual.candidates)
    )
      changedCandidateSummaries++;
    if (
      expected.complete &&
      expected.symbols === 1 &&
      (!actual.complete ||
        actual.symbols !== 1 ||
        JSON.stringify(expected.candidates) !==
          JSON.stringify(actual.candidates))
    )
      changedPriorUniqueComplete++;
    changes.push({ ordinal: i + 1, reference: expected, variant: actual });
  }
  return {
    roots: reference.prefix.rows.length,
    identical:
      run.prefix.sha256 === reference.prefix.sha256 && changes.length === 0,
    changed: changes.length,
    priorComplete,
    changedPriorComplete,
    priorUniqueComplete,
    changedPriorUniqueComplete,
    becameComplete,
    changedCandidateSummaries,
    examples: changes.slice(0, 3),
  };
}
function receipt(run, configuredLimit) {
  const limit = run.cutoff;
  return {
    configuredLimit,
    exit: run.exit,
    elapsedSeconds: run.elapsedSeconds,
    status: run.status,
    completedPrefix: run.prefix && {
      roots: run.prefix.rows.length,
      sha256: run.prefix.sha256,
    },
    cutoff: limit && {
      calls: limit.calls,
      stage: limit.stage,
      part: limit.part,
      activeRoot: limit.activeRoot,
      helperAbsence: limit.helperAbsence,
      completedImplOwners: limit.postExport["impl-owner-map"]?.complete ?? 0,
    },
    resolvedFormerCutoff: run.formerCutoff,
    completedWorker: run.completedWorker || undefined,
    exemption: run.exemption && { ...run.exemption, owner: run.owner },
    commonPrefix: prefixDiff(run),
  };
}
console.log(
  JSON.stringify(
    {
      pin: "ca0618973bc421cbf8a76e30d897ecf43d12029c",
      node: process.version,
      heap: "default",
      wallSecondsEach: 300,
      variantsPerKey: 16,
      input: reference.input,
      reference: receipt(reference, 575000),
      singleRoot: receipt(variant, 6000000),
      allMatchingRoots: receipt(all, 6000000),
      movedCycle: {
        originalBase: reference.lexical.bindings.find((b) => b.name === "add"),
        repairedBase: variant.lexical.bindings.find((b) => b.name === "add"),
        downstreamBase: variant.lexical.bindings.find(
          (b) => b.name === "build_graph",
        ),
        downstreamGuard: variant.lexical.guards
          .filter(
            (g) =>
              g.file === "pnpm/crates/deps-restorer/src/lib.rs" &&
              g.name === "build_graph",
          )
          .sort((a, b) => b.calls - a.calls)
          .map(({ calls, outcomes }) => ({ calls, outcomes }))[0],
      },
    },
    null,
    2,
  ),
);
