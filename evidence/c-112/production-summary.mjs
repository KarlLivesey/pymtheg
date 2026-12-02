// SPDX-License-Identifier: MIT
// C-112 production candidate: collect the receipts production.sh wrote under
// <scratch>/prod into one JSON document. Log lines that could carry machine
// paths are reduced to the facts they report.
//   node production-summary.mjs <scratch> > production-receipts.json
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.argv[2], "prod");
const text = (name) => readFileSync(join(dir, name), "utf8");
const json = (name) => JSON.parse(text(name));
const lines = (name) => text(name).split("\n").filter(Boolean);
const hashes = (name) =>
  Object.fromEntries(
    lines(name).map((line) => {
      const [hash, path] = line.split(/\s+/);
      const role = /\/base\/grammars\//.test(path) ? "base" : "candidate";
      return [
        path.includes("/patches/") ? path.replace(/^.*\/patches\//, "") : role,
        hash,
      ];
    }),
  );
const grammarLog = (name) =>
  lines(name).filter((l) =>
    /^(tree-sitter|wasi-sdk|binaryen|upstream|applied|built|committed|wrote)/.test(
      l,
    ),
  );
const testSummary = (name) =>
  lines(name).filter((l) =>
    /^(#|ℹ) (tests|pass|fail|cancelled|skipped)\b/.test(l),
  );
const failures = (name) =>
  lines(name)
    .filter((l) => /^(not ok\b|✖ )/.test(l.trim()))
    .map((l) => l.trim());

const steps = Object.fromEntries(
  lines("steps.jsonl")
    .map((l) => JSON.parse(l))
    .map((s) => [s.step, s.exit]),
);
const tuple = (r) => json(`tuple-${r}.json`);
const [base, cand] = ["base", "cand"].map(tuple);
const byName = (t) => new Map(t.cases.map((c) => [c.name, c]));
const [b, c] = [base, cand].map(byName);
const bevy = lines("bevy.txt");

console.log(
  JSON.stringify(
    {
      cli: text("cli-version.log").trim(),
      steps,
      patches: hashes("patches.sha256"),
      wasm: hashes("wasm.sha256"),
      grammarBuilds: {
        baseVerify: grammarLog("base-verify.log"),
        candidateWrite: grammarLog("candidate-write.log"),
        candidateVerify: grammarLog("candidate-verify.log"),
      },
      regression: {
        base: {
          summary: testSummary("regression-base.log"),
          failures: failures("regression-base.log"),
        },
        candidate: {
          summary: testSummary("regression-candidate.log"),
          failures: failures("regression-candidate.log"),
        },
      },
      bevy: {
        head: bevy[0],
        modifiedEntries: Number(bevy[1]),
        renderRootSha256: bevy[2]?.split(/\s+/)[0],
      },
      corpus: json("corpus-compare.json"),
      tupleControls: {
        grammar: { base: base.grammarSha256, candidate: cand.grammarSha256 },
        cases: [...b.keys()].map((name) => ({
          name,
          identicalResult:
            b.get(name).resultSha256 === c.get(name).resultSha256,
          base: {
            status: b.get(name).status,
            symbols: b.get(name).symbolCount,
            links: b.get(name).linkCount,
          },
          candidate: {
            status: c.get(name).status,
            symbols: c.get(name).symbolCount,
            links: c.get(name).linkCount,
            calls: c.get(name).calls,
            element: c.get(name).element,
            tupleAttributes: c.get(name).ast.tupleAttributes,
          },
        })),
      },
      graphControls: json("graph-controls.json").map((row) => ({
        name: row.name,
        identicalSnapshot: row.identicalSnapshot,
        base: {
          files: row.stock.files,
          symbols: row.stock.symbolCount,
          links: row.stock.linkCount,
        },
        candidate: {
          files: row.candidate.files,
          symbols: row.candidate.symbolCount,
          links: row.candidate.linkCount,
          plugin: row.candidate.plugin,
        },
      })),
      rustc: lines("rustc.jsonl").map((l) => JSON.parse(l)),
      checks: Object.fromEntries(
        ["focused", "full-test"].map((name) => [
          name,
          {
            summary: testSummary(`${name}.log`),
            failures: failures(`${name}.log`),
          },
        ]),
      ),
    },
    null,
    2,
  ),
);
