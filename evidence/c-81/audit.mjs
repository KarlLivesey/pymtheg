// Compare like-for-like root replays. Full records remain in scratch.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
const root = process.argv[2];
const read = (p) => JSON.parse(readFileSync(join(root, p)));
const baseCold = read("base/cold.json"),
  baseWarm = read("base/warm.json");
const cold = read("candidate/cold.json"),
  warm = read("candidate/warm.json");
const hash = (x) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
const key = (r) =>
  JSON.stringify([r.resolution, r.targetId, r.candidates, r.libraries]);
const signature = (r) =>
  JSON.stringify([
    r.file,
    r.kind,
    r.range.start,
    r.range.end,
    r.sourceKey,
    r.targetName,
  ]);
const bm = new Map(baseWarm.map((r) => [r.id, r])),
  wm = new Map(warm.map((r) => [r.id, r]));
const baseBySite = new Map(baseCold.map((r) => [signature(r), r]));
assert.equal(baseBySite.size, baseCold.length, "base sites must be unique");
assert.equal(
  new Set(cold.map(signature)).size,
  cold.length,
  "candidate sites must be unique",
);
// Recreated databases have fresh project IDs. Anchor ID correspondence to
// identical declaration facts, owners and contains links, never to the
// candidate's answer at a reference (which would hide target changes).
const remap = new Map(),
  reverse = new Map();
const bind = (from, to) => {
  if (!from && !to) return;
  assert.ok(from && to);
  assert.ok(
    !remap.has(from) || remap.get(from) === to,
    "inconsistent declaration ID",
  );
  assert.ok(
    !reverse.has(to) || reverse.get(to) === from,
    "non-bijective declaration ID",
  );
  remap.set(from, to);
  reverse.set(to, from);
};
const files = (x) => (Array.isArray(x) ? x : x.files);
const baseFiles = new Map(
  files(read("base/cold-analyzed.json")).map((f) => [f.path, f]),
);
for (const f of files(read("candidate/cold-analyzed.json"))) {
  assert.equal(
    JSON.stringify(f.result.symbols),
    JSON.stringify(baseFiles.get(f.path).result.symbols),
    "declaration facts differ",
  );
}
for (const r of cold) {
  const b = baseBySite.get(signature(r));
  assert.ok(b, "unmatched candidate site");
  bind(r.id, b.id);
  bind(r.sourceId, b.sourceId);
  if (r.kind === "contains") bind(r.targetId, b.targetId);
}
let checkedReferences = 0;
function normalize(value, key = "") {
  if (typeof value === "string" && /^(symbol|link):/.test(value)) {
    assert.ok(remap.has(value), "unmapped graph identity");
    checkedReferences++;
    return remap.get(value);
  }
  if (Array.isArray(value)) {
    const values = value.map((v) => normalize(v));
    if (["targets", "candidates", "candidateIds"].includes(key))
      values.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return values;
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, normalize(v, k)]),
    );
  return value;
}
function sortSets(value, key = "") {
  if (Array.isArray(value)) {
    const values = value.map((v) => sortSets(v));
    if (["targets", "candidates", "candidateIds"].includes(key))
      values.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return values;
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, sortSets(v, k)]),
    );
  return value;
}
const canonicalCold = cold
  .map((r) => normalize(r))
  .sort((a, b) => a.id.localeCompare(b.id));
const canonicalBase = baseCold
  .map((r) => sortSets(r))
  .sort((a, b) => a.id.localeCompare(b.id));
const cm = new Map(canonicalCold.map((r) => [r.id, r]));
const baseChanges = baseCold.filter((r) => key(r) !== key(bm.get(r.id)));
const candidateChanges = cold.filter(
  (r) => JSON.stringify(r) !== JSON.stringify(wm.get(r.id)),
);
const coldChanges = canonicalBase.filter(
  (r) => JSON.stringify(r) !== JSON.stringify(cm.get(r.id)),
);
assert.equal(baseChanges.length, 16);
assert.equal(
  coldChanges.length,
  0,
  "candidate cold canonical rows differ from baseline",
);
assert.equal(candidateChanges.length, 0, "candidate warm rows differ");
const log = (p) =>
  readFileSync(join(root, p), "utf8").trim().split("\n").map(JSON.parse);
for (const path of ["base.log", "candidate.log"]) {
  const runs = log(path).filter((r) => r.phase);
  assert.equal(runs.length, 2);
  assert.ok(runs.every((r) => r.toolchain.state === "used"));
  assert.equal(runs[1].toolchain.cached, true);
}
console.log(
  JSON.stringify(
    {
      base: "7d471543f2cd3951561edb4232c637be2792e946",
      pin: "178cc027e283fd965cb72d0a7395b219eada170c",
      rows: [baseCold.length, baseWarm.length, cold.length, warm.length],
      baseChangedTargets: baseChanges.length,
      candidateColdDifferences: coldChanges.length,
      candidateWarmFullRowDifferences: candidateChanges.length,
      identityAudit: {
        mappedIdentities: remap.size,
        checkedReferences,
        declarationFactsEqual: true,
      },
      hashes: {
        baseCanonical: hash(canonicalBase),
        candidateCanonical: hash(canonicalCold),
        candidateCold: hash(cold),
        candidateWarm: hash(warm),
      },
      routes: { base: log("base.log"), candidate: log("candidate.log") },
      preservedSites: baseChanges.map((r) => ({
        file: r.file,
        range: r.range,
        name: r.targetName,
        target: r.libraries.map(({ ecosystem, unit, symbol, evidence }) => ({
          ecosystem,
          unit,
          symbol,
          evidence,
        })),
      })),
    },
    null,
    2,
  ),
);
