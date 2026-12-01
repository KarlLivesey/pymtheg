// SPDX-License-Identifier: MIT
// Usage: node evidence/c-71/review-2/audit.mjs
//
// Compares the review-2 regeneration (delta.json here) with the original
// C-71 evidence (../delta.json): same build, the same pins at the same
// commits, identical per-pin counts and identical totals. Exits non-zero on
// any difference and prints the compared figures.
import { readFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const original = read("../delta.json");
const regenerated = read("./delta.json");
const differences = [];
const same = (label, a, b) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) differences.push({ label, original: a, regenerated: b });
};
same("build", original.build, regenerated.build);
same("baseline", original.before, regenerated.before);
const byId = (delta) => new Map(delta.pins.map((pin) => [pin.id, pin]));
const before = byId(original);
const after = byId(regenerated);
same("pins", [...before.keys()].sort(), [...after.keys()].sort());
for (const [id, pin] of after) {
  const old = before.get(id);
  same(`${id} commit`, old?.commit ?? null, pin.commit);
  for (const key of ["usable", "counts", "moduleLinks", "bare", "bareModuleLinks"])
    same(`${id} ${key}`, old?.[key] ?? null, pin[key] ?? null);
}
same("after", original.after, regenerated.after);
same("delta", original.deltaPercentagePoints, regenerated.deltaPercentagePoints);
same("installedPins", original.installedPins, regenerated.installedPins);
console.log(JSON.stringify({
  compared: [...after.keys()].sort(), percent: regenerated.after.all.percent,
  deltaPercentagePoints: regenerated.deltaPercentagePoints, differences,
}, null, 2));
if (differences.length) process.exitCode = 1;
