// SPDX-License-Identifier: MIT
// Generate scratch-only drivers from the landed C-93 comparator.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [reference] = process.argv.slice(2);
const base = join(reference, "evidence/c-93");
const original = readFileSync(join(base, "compare.mjs"), "utf8");
const insertion = "function compareRows(reference, candidate, label) {";
const comparison = "          current.next().value,\n          row,";
const normalization = `const normalizeVersion = process.env.C96_VERSION_COMPARISON === "58";
function normalizeRow(table, row) {
  if (!normalizeVersion || !row) return row;
  if (table === "files") {
    const body = JSON.parse(row.body);
    if (body.module === "rust") {
      assert.equal(body.version, "58");
      body.version = "57";
      row.body = JSON.stringify(body);
    }
  }
  if (table === "parse_failures" && row.module === "rust") {
    assert.equal(row.version, "58");
    row.version = "57";
  }
  return row;
}
`;
for (const text of [insertion, comparison]) {
  assert.equal(original.split(text).length, 2, text);
}
const driver = original
  .replace(insertion, normalization + insertion)
  .replace(
    comparison,
    "          normalizeRow(table, current.next().value),\n          row,",
  );
writeFileSync(join(base, "compare-c96.mjs"), driver);
const imports = 'import { cases, manifest } from "./fixture-sources.mjs";';
const cutoff = "\nawait before.initializeWorkspace(ripgrep);";
for (const text of [imports, cutoff]) {
  assert.equal(driver.split(text).length, 2, text);
}
const helperDriver = driver.replace(
  imports,
  `import { readFileSync } from "node:fs";
const inputs = JSON.parse(readFileSync(new URL("../../test/fixtures/graph-rust/recall-4.json", import.meta.url), "utf8"));
assert.equal(inputs.length, 64);
const manifest = () => '[package]\\nname="app"\\nedition="2024"\\n';
const cases = Object.fromEntries(inputs.map(({ files, manifests, replacements }, i) => {
  assert.equal(replacements, undefined);
  return ["recall-" + String(i + 1).padStart(2, "0"), { ...files, ...manifests }];
}));`,
);
writeFileSync(
  join(base, "compare-c96-helpers.mjs"),
  helperDriver.split(cutoff)[0] +
    "\nconsole.log(JSON.stringify({ fixtureComparisons, fixtures: receipts }, null, 2));\n",
);
