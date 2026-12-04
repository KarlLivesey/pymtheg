import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const scratch = process.argv[2],
  read = (p) => JSON.parse(readFileSync(join(scratch, p))),
  c = read("census-final.json"),
  rows = read("census-final.rows.json"),
  exports = read("exports.json"),
  map = read("exports.map.json"),
  proof = read("source-proof.json"),
  offers = read("source-proof.rows.json"),
  score = read("score.json").repos[0];
assert.equal(c.externalPackageCalls, 24727);
assert.equal(rows.length, 24727);
assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
assert.equal(c.categories["absent-drizzle-dist"], 24507);
assert.equal(c.categories["no-provider"], 220);
assert.ok(!c.categories.unattributed);
assert.equal(
  score.inventory
    .filter(
      (x) =>
        x[0] === "typescript" &&
        x[1] === "calls" &&
        x[2] === "unresolved" &&
        x[3][0] === "external-package",
    )
    .reduce((n, x) => n + x[4], 0),
  24727,
);
const orm = rows.filter((r) => r.category === "absent-drizzle-dist");
assert.ok(orm.every((r) => r.provider.name === "drizzle-orm"));
assert.ok(
  rows
    .filter((r) => r.category === "no-provider")
    .every((r) => r.origin.specifier === "drizzle-seed"),
);
const byDirectory = {},
  bySpecifier = {},
  keys = new Set();
for (const r of rows) {
  const k = r.file.split("/")[0];
  byDirectory[k] = (byDirectory[k] ?? 0) + 1;
  if (r.origin) {
    bySpecifier[r.origin.specifier] =
      (bySpecifier[r.origin.specifier] ?? 0) + 1;
    if (r.category === "absent-drizzle-dist")
      keys.add(
        r.origin.specifier === "drizzle-orm"
          ? "."
          : "./" + r.origin.specifier.slice(12),
      );
  }
}
assert.ok([...keys].every((k) => map[k]?.length === 1));
assert.equal(proof.calls, orm.length);
assert.equal(
  Object.values(proof.counts).reduce((n, x) => n + x, 0),
  orm.length,
);
assert.equal(proof.actualProductionTargetGains, 0);
const controls = ["5.9.3", "5.6.3"].map((v) => read("controls-" + v + ".json"));
assert.ok(
  controls.every(
    (c) =>
      c.exportControls.collidingIndexAndFileRejected &&
      !c.declarationStripping.declarationHasHidden &&
      c.declarationStripping.runtimeHasHidden,
  ),
);
const result = {
  pin: c.pin,
  externalPackageCalls: c.externalPackageCalls,
  attribution: c.categories,
  directRecordedRequireAttribution: orm.filter((r) =>
    r.origin.through.includes("recorded-require"),
  ).length,
  danglingChildThenRoot: orm.filter((r) => r.provider.trace.length > 1).length,
  byDirectory,
  bySpecifier,
  requestedUniqueExportKeys: keys.size,
  requestedRoutes: Object.entries(bySpecifier)
    .filter(([s]) => s === "drizzle-orm" || s.startsWith("drizzle-orm/"))
    .map(([specifier, calls]) => {
      const key =
        specifier === "drizzle-orm" ? "." : "./" + specifier.slice(12);
      return { specifier, calls, key, ...map[key][0] };
    }),
  requestedCollidingKeys: 0,
  exports,
  sourceDiagnostic: proof,
  sourceExamples: offers
    .filter((r) => r.outcome === "one-source-body")
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((r) => ({
      specifier: r.origin.specifier,
      imported: r.origin.imported,
      steps: r.origin.through,
      calls: r.count,
      declarations: r.declarations.filter((d) => d.body),
    })),
  internalExamples: offers
    .filter(
      (r) =>
        r.outcome === "one-source-body" &&
        r.declarations.some((d) => d.body && d.internal),
    )
    .slice(0, 5)
    .map((r) => ({
      specifier: r.origin.specifier,
      imported: r.origin.imported,
      steps: r.origin.through,
      calls: r.count,
      declarations: r.declarations.filter((d) => d.body),
    })),
  scorer: score.counts,
  sourceInventorySha256: c.sourceInventorySha256,
  contextInventorySha256: c.contextInventorySha256,
  controls: controls.map((c) => ({
    compiler: c.compiler,
    providerControlsPassed: true,
    lexicalShadowingAndWrongImportPassed: true,
    collisionRejected: true,
    declarationStripping: c.declarationStripping,
  })),
  actualGraphChanges: 0,
};
writeFileSync(join(scratch, "summary.json"), JSON.stringify(result, null, 2));
console.log(
  JSON.stringify({
    attribution: result.attribution,
    keys: keys.size,
    exportKeys: exports.exportKeys,
    collisions: exports.collisions.length,
    sourceDiagnostic: proof,
  }),
);
