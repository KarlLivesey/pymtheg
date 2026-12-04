// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyseFile } from "../dist/analysis/index.js";
function check(source) {
  const root = mkdtempSync(join(tmpdir(), "pym-budget-proof-"));
  try {
    const file = join(root, "main.pym");
    writeFileSync(file, source);
    return analyseFile(file).report;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const main = (report) =>
  report.results.find((r) => r.propertyId.endsWith("#main/cost/calls"));
test("an unconstrained work variable cannot establish a constant budget", () => {
  const report = check(
    "op scan(n: Nat) -> Unit cost calls exact n; flow main(n: Nat) -> Unit budget calls <= 5 { call scan(n); }",
  );
  assert.notEqual(main(report).outcome, "established");
  assert.equal(main(report).completion, "incomplete");
  assert.ok(main(report).outstandingObligations.length);
});
test("the maximum of a variable budget is not a lower bound on that budget", () => {
  // n=0 is permitted: five calls violate a budget of zero.
  const report = check(
    "op five() -> Unit cost calls exact 5; flow main(n: Nat) -> Unit bound n <= 10 budget calls <= n { call five(); }",
  );
  assert.notEqual(main(report).outcome, "established");
});
test("a pointwise symbolic budget can be proved without a numeric population bound", () => {
  const report = check(
    "op scan(n: Nat) -> Unit cost calls exact 2 * n + 1; flow main(n: Nat) -> Unit budget calls <= 3 * n + 2 { call scan(n); }",
  );
  assert.equal(main(report).outcome, "established");
  assert.equal(main(report).completion, "complete");
});

test("an upper-bound budget excess is unresolved until its source path is validated", () => {
  const report = check(
    "op step() -> Unit cost calls exact 1; flow main(n: Nat) -> Unit bound n <= 10 budget calls <= 1 { for i in n { if i == 0 { return unit; } call step(); } return unit; }",
  );
  const result = main(report);
  assert.ok(result.diagnostics.some((d) => d.code === "K002"));
  assert.equal(result.outcome, "inconclusive");
  assert.equal(result.completion, "unsupported");
  assert.equal(result.witnessValidation, "unvalidated");
  assert.ok(
    result.outstandingObligations.some((o) =>
      o.includes("source-path feasibility"),
    ),
  );
});
