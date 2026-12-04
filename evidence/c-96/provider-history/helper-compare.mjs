// SPDX-License-Identifier: MIT
// Reuse the landed C-93 row comparator for the derive and macro-use fixtures.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [reference] = process.argv.slice(2);
const base = join(reference, "evidence/c-93");
const original = readFileSync(join(base, "compare.mjs"), "utf8");
const imports = 'import { cases, manifest } from "./fixture-sources.mjs";';
assert.equal(original.split(imports).length, 2);
const driver = original.replace(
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
const cutoff = "\nawait before.initializeWorkspace(ripgrep);";
assert.equal(driver.split(cutoff).length, 2);
writeFileSync(
  join(base, "compare-helper.mjs"),
  driver.split(cutoff)[0] +
    "\nconsole.log(JSON.stringify({ fixtureComparisons, fixtures: receipts }, null, 2));\n",
);
