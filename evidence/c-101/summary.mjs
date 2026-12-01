// SPDX-License-Identifier: MIT
// Assemble the aggregate Arrow receipt written by run.sh. No corpus rows,
// source text or host paths are copied into the output.
//
// node summary.mjs <run-scratch> <tree> <graph> <scip> <scip-receipt> <arrow>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [out, tree, graph, scip, scipReceipt, arrow] = process.argv.slice(2);
const sha256 = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const json = (file) => JSON.parse(readFileSync(join(out, file), "utf8"));
const census = json("census.json");
const rows = readFileSync(join(out, "rows.jsonl"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const byTarget = {};
for (const { file } of rows) {
  const [pkg, dir, name] = file.split("/");
  const target =
    dir === "src" ? `${pkg} lib` : `${pkg} ${dir}/${name.replace(/\.rs$/, "")}`;
  byTarget[target] = (byTarget[target] ?? 0) + 1;
}
const facts = JSON.parse(
  readFileSync(join(out, "parquet-2", "parquet.json"), "utf8"),
);
// The first build of the target and a rebuild record the same compiler
// facts. The source map also lists external files it imported lazily while
// decoding spans, and that list depends on build state, so it is compared
// only for the selected package's own files.
const first = JSON.parse(
  readFileSync(join(out, "parquet-1", "parquet.json"), "utf8"),
);
const own = ({ files }) =>
  JSON.stringify(files.filter(({ file }) => file.startsWith("parquet/")));
for (const key of Object.keys(facts))
  if (key !== "files")
    assert.equal(JSON.stringify(first[key]), JSON.stringify(facts[key]), key);
assert.equal(own(first), own(facts));
const toolchainFile = readFileSync(join(arrow, "rust-toolchain.toml"), "utf8");
const pinnedChannel = /channel = "([^"]+)"/.exec(toolchainFile)[1];
const receipt = json("parquet-receipt.json");
const whole = json("all-receipt.json");
assert.equal(rows.length, census.nativeDirectCalls["checkout:unqualified"]);
assert.equal(
  receipt.candidates,
  rows.filter((r) => r.file.startsWith("parquet/src/")).length,
);
const { candidates, compiler, crate, ...decisions } = receipt;
console.log(
  JSON.stringify(
    {
      pin: {
        repository: "apache/arrow-rs",
        commit: "5e2595eac90f715c07ea602e46b1ae21b40b8891",
        cargoLockSha256: sha256(join(arrow, "Cargo.lock")),
      },
      inputs: {
        graphSha256: sha256(graph),
        scipSha256: sha256(scip),
        scipReceiptSha256: sha256(scipReceipt),
      },
      compiler: {
        version: compiler,
        verbose: execFileSync("rustc", ["-vV"], { encoding: "utf8" })
          .split("\n")
          .filter((line) => /^(commit-hash|host|release):/.test(line)),
        driverSourceSha256: sha256(
          join(tree, "evidence/c-101/driver/src/main.rs"),
        ),
        arrowToolchainFileChannel: pinnedChannel,
        selectedBy: "RUSTUP_TOOLCHAIN=1.98.1",
      },
      selection: {
        command: "cargo test --locked --offline --no-run -p parquet --lib",
        package: "parquet",
        target: "lib unit tests (--test)",
        features: "default",
        profile: "test",
        crate,
        compiledFiles: receipt.compiledFiles,
        hirCalls: receipt.hirCalls,
        expansions: receipt.expansions,
        rebuild: {
          identicalFacts: true,
          ownSourceFiles: JSON.parse(own(facts)).length,
          sourceMapFiles: [first.files.length, facts.files.length],
        },
        registrations: json("registrations.json"),
      },
      census: {
        totals: census.totals,
        openNativeTestCheckoutCalls:
          census.exclusiveNativeTests["checkout:calls"],
        bodyCalls: census.nativeDirectCalls,
        unqualifiedCheckoutCallsByTarget: Object.fromEntries(
          Object.entries(byTarget).sort((a, b) => b[1] - a[1]),
        ),
      },
      selectedTargetRows: { candidates, ...decisions },
      wholeCohortAgainstSelectedTarget: {
        candidates: whole.candidates,
        tiers: whole.tiers,
        firstFailure: whole.firstFailure,
      },
      facts: {
        files: facts.files.filter((f) => !f.file.startsWith("/")).length,
      },
    },
    null,
    2,
  ),
);
