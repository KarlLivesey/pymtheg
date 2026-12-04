import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = process.argv[2],
  r = (p) => JSON.parse(readFileSync(join(root, p))),
  c = r("census.json"),
  sites = r("census.sites.json");
const programs = ["test", "function", "typescript"].map((n) =>
  r(`checker-${n}.json`),
);
assert.equal(c.noSymbolCalls, 26996);
assert.equal(sites.length, 17955);
assert.equal(
  new Set(sites.map((s) => JSON.stringify([s.file, s.range]))).size,
  sites.length,
);
const rows = programs.flatMap((_, i) =>
  r(`checker-${["test", "function", "typescript"][i]}.rows.json`),
);
assert.equal(rows.length, sites.length);
assert.ok(rows.every((r) => r.symbol.length === 0 && r.property.length === 0));
const category = (s) =>
  s.file.includes("/object-tree-shaking-issue-5734/")
    ? s.file.endsWith("/_expected.js")
      ? "generated-parser-expected"
      : "generated-parser-input"
    : s.file.includes("/prototype-functions/") ||
        s.file.includes("/side-effects-es6-class-")
      ? "deliberately-absent-member"
      : s.file.includes("/using-statement-disposal-usage/")
        ? "dynamic-disposal-key"
        : s.file.includes("/supports-es6-shim/")
          ? "generated-shim-expected"
          : s.file === "test/typescript/index.ts"
            ? "missing-generated-type-output"
            : "untyped-plugin-hook";
const counts = {};
for (const s of sites) {
  const k = category(s),
    r = (counts[k] ??= {
      all: 0,
      directProperty: 0,
      chain: 0,
      dynamicElement: 0,
    });
  r.all++;
  if (s.accessKind === "element-dynamic") r.dynamicElement++;
  else if (s.direct) r.directProperty++;
  else r.chain++;
}
const score = r("score.json").repos[0];
assert.equal(
  score.inventory
    .filter(
      (x) =>
        x[0] === "typescript" &&
        x[1] === "calls" &&
        x[2] === "unresolved" &&
        x[3][0] === "no-symbol",
    )
    .reduce((n, x) => n + x[4], 0),
  c.noSymbolCalls,
);
const controls = r("controls.json");
assert.equal(controls.length, 24);
for (const row of controls) {
  if (row.case === "typed-plugin")
    assert.equal(row.calls[0].resolution, "resolved");
  if (row.case.startsWith("explicit-")) {
    assert.equal(
      row.calls.filter((r) => r.resolution === "resolved").length,
      2,
    );
    assert.equal(
      row.calls.filter((r) => r.data?.reason === "any-receiver").length,
      1,
    );
  }
  if (
    [
      "plain-plugin",
      "rebound-plugin",
      "missing-context-import",
      "ambiguous-base",
    ].includes(row.case)
  )
    assert.ok(row.calls.every((r) => r.resolution === "unresolved"));
  if (row.case === "failed-base")
    assert.equal(row.calls[0].data.reason, "invalid-code");
}
const result = {
  pin: c.pin,
  scoring: score.counts,
  scorerNoSymbolCalls: c.noSymbolCalls,
  preciseSyntax: {
    ordinaryDirectProperty: sites.filter(
      (s) => s.direct && s.accessKind === "property",
    ).length,
    dynamicThisElement: sites.filter((s) => s.accessKind === "element-dynamic")
      .length,
    thisRootedChains: sites.filter((s) => !s.direct).length,
    uniqueMatchedSites: sites.length,
    files: new Set(sites.map((s) => s.file)).size,
    implementationSites: sites.filter((s) => s.category === "implementation")
      .length,
  },
  cohorts: counts,
  checker: {
    queried: rows.length,
    symbolOrPropertyDeclarationOffers: 0,
    programs,
  },
  guards: {
    storedNoUnseenDeclarations: sites.filter((s) =>
      s.data?.assumes?.includes("no-unseen-declarations"),
    ).length,
    failedFiles: c.failed,
  },
  controls: {
    variants: controls.length,
    checkJsValues: [false, true],
    passed: true,
  },
  sourceInventorySha256: c.sourceInventorySha256,
  contextInventorySha256: c.contextInventorySha256,
  conclusion:
    "No target promotion is justified by this captured compiler evidence. Missing runtime bases and untyped plugin callback contexts dominate; changing checkJs alone does not supply those declarations.",
};
writeFileSync(join(root, "summary.json"), JSON.stringify(result, null, 2));
console.log(
  JSON.stringify({
    syntax: result.preciseSyntax,
    cohorts: counts,
    proofOffers: 0,
    controls: controls.length,
  }),
);
