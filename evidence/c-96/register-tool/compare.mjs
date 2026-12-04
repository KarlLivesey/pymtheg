// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { statSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [scratch] = process.argv.slice(2);
function replay(variant) {
  const result = JSON.parse(
    readFileSync(join(scratch, variant + ".json"), "utf8"),
  );
  const events = readFileSync(join(scratch, variant + ".stderr"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(result.status, "find-limit");
  return {
    result,
    ...Object.fromEntries(events.map((e) => [e.probe ?? "input", e])),
  };
}

const reference = replay("reference");
const assessed = replay("assessed");
const { "c96-register-binding-proof": bindingProof, ...common } = assessed;
assert.deepEqual(common, reference);
assert.equal(bindingProof.decision, "withhold");
assert.equal(bindingProof.blocker.originStillOpaque, true);
const trace = common["c96-lexical"];
const limit = common["find-limit"];
assert.equal(limit.calls, 575000);
assert.equal(limit.postExport["impl-owner-map"].complete, 234);
assert.equal(limit.activeRoot.ordinal, 235);
assert.equal(limit.activeRoot.raw, "ResolutionObserver");
assert.equal(limit.activeRoot.namespace, "type");
assert.equal(limit.activeRoot.entries, 372);
assert.equal(limit.activeRoot.globBases, 363);
assert.equal(trace.guardEntries, limit.activeRoot.entries);
assert.equal(limit.helperAbsence.skipped, 2098);
assert.equal(limit.helperAbsence.presence, 707);
console.log(
  JSON.stringify(
    {
      pin: "ca0618973bc421cbf8a76e30d897ecf43d12029c",
      node: process.version,
      heap: "default",
      variantsPerKey: 16,
      input: {
        ...common.result.input,
        bytes: statSync(join(scratch, "request.v8")).size,
      },
      referenceStatus: reference.result.status,
      assessmentStatus: assessed.result.status,
      matchedOrderedPrefix: {
        implOwnerRoots: limit.postExport["impl-owner-map"].complete,
        sha256: trace.prefix,
      },
      cutoff: limit.calls,
      stage: limit.stage,
      activeRoot: limit.activeRoot,
      outcomesInActiveRoot: trace.counts,
      helperAbsence: limit.helperAbsence,
      bindingProof,
    },
    null,
    2,
  ),
);
