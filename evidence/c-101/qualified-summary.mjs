// SPDX-License-Identifier: MIT
// Assemble the aggregate qualified-call receipt written by run.sh. No corpus
// rows, source text or host paths are copied into the output.
//
// node qualified-summary.mjs <run-scratch> <arrow>
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [out] = process.argv.slice(2);
const json = (file) => JSON.parse(readFileSync(join(out, file), "utf8"));
const lines = (file) =>
  readFileSync(join(out, file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const bump = (counts, k) =>
  (counts[k] = (Object.hasOwn(counts, k) ? counts[k] : 0) + 1);
const targetOf = (file) => {
  const [pkg, dir, name] = file.split("/");
  return dir === "src"
    ? `${pkg} lib`
    : `${pkg} ${dir}/${name.replace(/\.rs$/, "")}`;
};

const census = json("census.json");
const qualified = lines("qualified-rows.jsonl");
const unqualified = lines("rows.jsonl");
assert.equal(qualified.length, census.nativeDirectCalls["checkout:qualified"]);
const byTarget = (rows) => {
  const counts = {};
  for (const { file } of rows) bump(counts, targetOf(file));
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
};
const selected = "parquet lib";
const remainder = (counts) =>
  Object.fromEntries(Object.entries(counts).filter(([k]) => k !== selected));
const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

// What the compiler resolved each selected written path to.
const details = lines("qualified-details.jsonl");
const resolved = {};
const freeFunctions = {};
for (const d of details) {
  const kind = d.target?.kind;
  const category = !d.target
    ? d.failures.includes("associated-call")
      ? "type-relative associated call"
      : "no direct call at the written path"
    : kind === "Fn"
      ? "free function"
      : kind === "AssocFn"
        ? "associated fn by resolved path"
        : kind.startsWith("Ctor")
          ? "constructor"
          : "other";
  bump(resolved, category);
  if (category === "free function")
    bump(freeFunctions, d.receipt ? "receipt" : d.failures.join(" + "));
}
const receipt = json("qualified-receipt.json");
assert.equal(receipt.candidates, details.length);
const retained = json("parquet-receipt.json");
const defined = json("parquet-receipt-defined.json");
const definitionFiles = readdirSync(join(out, "parquet-1")).filter((f) =>
  f.endsWith(".definitions.json"),
).length;
const strip = ({ compiler, crate, candidates, ...rest }) => ({
  candidates,
  ...rest,
});

console.log(
  JSON.stringify(
    {
      compiler: receipt.compiler,
      selection: {
        command: "cargo test --locked --offline --no-run -p parquet --lib",
        definitionFactsFromWorkspaceLibraries: definitionFiles,
      },
      census: {
        qualifiedCheckoutCalls: qualified.length,
        qualifiedByTarget: byTarget(qualified),
      },
      selectedQualifiedRows: {
        ...strip(receipt),
        compilerResolution: resolved,
        freeFunctionOutcomes: freeFunctions,
      },
      unqualifiedWithDefinitionFacts: {
        retainedTiers: retained.tiers,
        ...strip(defined),
      },
      unmeasured: {
        qualifiedRows: sum(remainder(byTarget(qualified))),
        qualifiedByTarget: remainder(byTarget(qualified)),
        unqualifiedRows: sum(remainder(byTarget(unqualified))),
      },
    },
    null,
    2,
  ),
);
