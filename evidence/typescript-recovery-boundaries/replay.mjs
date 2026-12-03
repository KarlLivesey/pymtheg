// SPDX-License-Identifier: MIT
// Replays stored compiler transcript inputs (JSON lines of [path, hash, text])
// through two builds' recoverCompilerBaseline and compares their outcomes.
// Usage: node replay.mjs <input.jsonl> <base build> <candidate build>
import { createInterface } from "node:readline";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
const [input, baseBuild, candidateBuild] = process.argv.slice(2);
const load = async (build) => (await import(pathToFileURL(join(build, "dist/graph/languages/typescript/compiler-baseline.js")))).recoverCompilerBaseline;
const base = await load(baseBuild), candidate = await load(candidateBuild);
const tally = () => ({ recovered: 0, clean: 0, partial: 0, symbols: 0, sites: 0, definite: 0, definiteNonContains: 0 });
const counts = { input: 0, base: tally(), candidate: tally() };
const reasons = {};
const declined = {}, gained = [], examples = {};
let identical = 0, changed = 0;
const digest = createHash("sha256");
const outcome = createHash("sha256");
const add = (t, r) => {
  if (!r) return;
  t.recovered++; t[r.status]++; t.symbols += r.symbols.length; t.sites += r.links.length;
  for (const l of r.links) if (!l.data?.reason && l.data?.targets?.length === 1) { t.definite++; if (l.kind !== "contains") t.definiteNonContains++; }
};
const shape = (text) => /^\uFEFF?currentDirectory::/.test(text) ? "command" : /^\uFEFF?\/\/\/\/ \[/.test(text) ? "header" : "filename";
for await (const line of createInterface({ input: createReadStream(input), crlfDelay: Infinity })) {
  const [path, hash, text] = JSON.parse(line);
  counts.input++;
  digest.update(JSON.stringify([path, hash]) + "\n");
  const a = base(path, text), b = candidate(path, text);
  add(counts.base, a); add(counts.candidate, b);
  outcome.update(JSON.stringify([path, b ?? "failed"]) + "\n");
  if (b) for (const l of b.links) if (l.data?.reason?.startsWith?.("compiler-baseline")) reasons[l.data.reason] = (reasons[l.data.reason] ?? 0) + 1;
  if (a && !b) {
    const key = shape(text);
    declined[key] = (declined[key] ?? 0) + 1;
    (examples[key] ??= []).length < 5 && examples[key].push(path);
  } else if (!a && b) gained.push(path);
  else if (a && b) JSON.stringify(a) === JSON.stringify(b) ? identical++ : changed++;
}
const { getHeapStatistics } = await import("node:v8");
console.log(JSON.stringify({ node: process.version, heapLimitBytes: getHeapStatistics().heap_size_limit, nodeOptions: process.env.NODE_OPTIONS ?? null, inputSha256: digest.digest("hex"), outcomeSha256: outcome.digest("hex"), counts, declined, examples, gained: gained.length, gainedExamples: gained.slice(0, 5), identical, changed, reasons }, null, 1));
