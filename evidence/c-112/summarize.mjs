// SPDX-License-Identifier: MIT
// C-112: condense the scratch outputs into the committed receipts. Keeps
// repository-relative Bevy paths, counts and digests only.
//   node summarize.mjs <scratch> > receipts.json
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const [scratch] = process.argv.slice(2);
const read = (name) => JSON.parse(readFileSync(join(scratch, name), "utf8"));
const lines = (name) =>
  readFileSync(join(scratch, name), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const digest = (v) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

const controls = Object.fromEntries(
  ["stock", "candidate"].map((build) => {
    const j = read(`controls-${build}.json`);
    return [
      build,
      {
        grammarSha256: j.grammarSha256,
        cases: j.cases.map(({ resultSha256, ...rest }) => ({
          ...rest,
          resultSha256,
        })),
      },
    ];
  }),
);
const graph = read("graph-controls.json").map((row) => ({
  name: row.name,
  identicalSnapshot: row.identicalSnapshot,
  stock: row.stock,
  candidate: row.candidate,
}));
const corpus = read("corpus-compare.json");
const candidateCorpus = read("corpus-candidate.json");
corpus.stillFailing = Object.entries(candidateCorpus)
  .filter(([, r]) => r.status !== "clean")
  .map(([path, r]) => ({ path, diagnostic: r.diagnostic }));

function replay(name) {
  const file = `run-${name}.json`;
  if (!existsSync(join(scratch, file))) return { name, status: "missing" };
  const text = readFileSync(join(scratch, file), "utf8");
  if (!text.trim())
    return {
      name,
      status: "incomplete",
      exit: readFileSync(join(scratch, `run-${name}.exit`), "utf8").trim(),
    };
  const j = JSON.parse(text);
  return {
    name,
    input: j.input,
    limit: j.limit,
    status: j.status,
    entries: j.report.entries,
    stages: j.report.stages.map((s) => ({
      name: s.name,
      entries: s.entries,
      completedOuterLookups: s.completed,
      maxDepth: s.maxDepth,
      lookup: s.lookup,
    })),
    blocked: {
      query: j.report.blocked?.query,
      stack: j.report.blocked?.stack?.map((s) => ({
        file: s.file,
        scope: s.scope,
        raw: s.raw,
        ns: s.ns,
        ancestors: s.ancestors,
      })),
    },
    completedDigest: j.report.completedDigest,
    guardsWithDifferentAncestorSets: j.report.guardsWithDifferentAncestorSets,
    scoped: j.scoped?.map(({ examples, ...rest }) => rest),
    reportSha256: digest(j.report),
    scopedSha256: digest(j.scoped),
  };
}
const probes = Object.fromEntries(
  ["captured", "substituted"].map((r) => {
    const p = read(`probe-${r}.json`);
    return [
      r,
      {
        lookup: { root: p.root, file: p.file, scope: p.scope },
        closure: p.closure,
        aliases: p.aliases.map((a) => ({
          file: a.file,
          target: a.target,
          visibility: a.visibility,
          owners: a.owners,
        })),
      },
    ];
  }),
);
console.log(
  JSON.stringify(
    {
      pin: "ce95f3ce555058954f0f2c031ab3fbe117971010",
      grammarBuild: read("grammar-build.json"),
      rustc: lines("rustc.jsonl"),
      parserControls: controls,
      graphControls: graph,
      bevyCorpusParse: corpus,
      substitution: read("substitute.json"),
      placementProbe: probes,
      replays: [
        "captured-without",
        "captured-with",
        "substituted-without",
        "substituted-with",
        "substituted-with-64m",
      ].map(replay),
    },
    null,
    2,
  ),
);
