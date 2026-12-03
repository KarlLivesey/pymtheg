// probe.mjs BUILD ROOT LIMIT_SECONDS
// Unscored diagnostic. Captures ROOT with the production inventory and the
// TypeScript module only, then runs that module's analyze() directly on the
// captured snapshot at the default heap. Logs (to stdout, one JSON line per
// event) every compiler program created, the files and characters it was
// given, extraction progress, live heap and the module's own counters. At
// LIMIT_SECONDS it stops from inside the next counter update with
// process.exit(0), so --cpu-prof (if given) is written. A file count, a
// rate and a phase are observations of this run, never a graph result.
import { readFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
const [build, root, limitText] = process.argv.slice(2);
const limit = Number(limitText) * 1000;
const started = Date.now();
const t = () => Math.round((Date.now() - started) / 100) / 10;
const heap = () => Math.round(process.memoryUsage().heapUsed / 1048576);
// Written synchronously: a busy worker never flushes console output.
const log = (event, data = {}) =>
  writeSync(1, `${JSON.stringify({ t: t(), heapMiB: heap(), event, ...data })}\n`);

const require = createRequire(`${build}/package.json`);
const ts = require("typescript");
const { captureInventory } = await import(`${build}/dist/graph/command-snapshot.js`);
const { LanguageRegistry } = await import(`${build}/dist/graph/registry.js`);
const tsIndex = await import(`${build}/dist/graph/languages/typescript/index.js`);
const { judgeStatistics } = await import(`${build}/dist/graph/languages/typescript/judge.js`);
const { taintStatistics } = await import(`${build}/dist/graph/languages/typescript/taint.js`);
const tsModule = tsIndex.default;
const { statistics } = tsIndex;

const counters = () => ({
  programs: statistics.programs,
  extracted: statistics.extracted,
  judgements: judgeStatistics.judgements,
  graphQueries: judgeStatistics.graphQueries,
  judgeExhausted: judgeStatistics.exhausted,
  taintWalks: taintStatistics.walks,
  taintMaxSteps: taintStatistics.maxSteps,
  taintExhausted: taintStatistics.exhausted,
});
let lastTick = 0;
const tick = (why) => {
  if (Date.now() - started > limit) {
    log("limit", { why, ...counters() });
    process.exit(0);
  }
  if (why === "programs" || Date.now() - lastTick > 30000) {
    lastTick = Date.now();
    log("progress", { why, ...counters() });
  }
};
for (const [object, key] of [
  [statistics, "programs"],
  [statistics, "extracted"],
  [judgeStatistics, "judgements"],
  [taintStatistics, "walks"],
]) {
  let value = object[key];
  Object.defineProperty(object, key, {
    get: () => value,
    set(next) {
      value = next;
      tick(key);
    },
  });
}
const createProgram = ts.createProgram;
const wrapped = function (...args) {
  const options = args[0];
  const roots = Array.isArray(options) ? options : options.rootNames;
  const before = Date.now();
  log("createProgram.start", { roots: roots?.length });
  const program = createProgram.apply(this, args);
  const files = program.getSourceFiles();
  let characters = 0;
  for (const file of files) characters += file.text.length;
  log("createProgram.end", {
    roots: roots?.length,
    sourceFiles: files.length,
    characters,
    seconds: (Date.now() - before) / 1000,
  });
  tick("createProgram");
  return program;
};
// TypeScript 5 exports getter-only properties; when it cannot be wrapped,
// program creation shows only through the module's program counter.
try {
  Object.defineProperty(ts, "createProgram", { value: wrapped });
  log("hook", { createProgram: ts.createProgram === wrapped });
} catch (error) {
  log("hook", { createProgram: false, error: String(error) });
}

// The module keeps failed files in a private Map(path -> reason). Each
// string reason set on a Map is logged once per reason prefix with a count,
// so the log says why programs are rebuilt. Diagnostic only.
const reasonCounts = new Map();
const mapSet = Map.prototype.set;
Map.prototype.set = function (key, value) {
  if (
    typeof value === "string" &&
    typeof key === "string" &&
    value.length > 30 &&
    value.length < 2000 &&
    /^(The TypeScript|This file|The file|A file)/.test(value)
  ) {
    const reason = value.slice(0, 120);
    const count = (reasonCounts.get(reason) ?? 0) + 1;
    mapSet.call(reasonCounts, reason, count);
    if (count <= 3 || count % 1000 === 0)
      log("failure", { path: key, reason: value.slice(0, 300), count, programs: statistics.programs });
  }
  return mapSet.call(this, key, value);
};
const registry = new LanguageRegistry([tsModule]);
const inventory = await captureInventory(root, registry, new AbortController().signal);
const read = (path) => readFileSync(`${root}/${path}`);
const files = inventory
  .filter((entry) => entry.module === "typescript")
  .map((entry) => ({
    path: entry.path,
    text: read(entry.path).toString("utf8"),
    hash: entry.hash,
    module: "typescript",
    version: tsModule.version,
    result: { status: "clean", diagnostics: [], symbols: [], links: [] },
  }));
const contextFiles = inventory
  .filter((entry) => entry.context)
  .map((entry) => ({
    path: entry.path,
    text: read(entry.path).toString("utf8"),
    hash: entry.hash,
    status: "clean",
    diagnostics: [],
  }));
let characters = 0;
for (const file of files) characters += file.text.length;
log("inventory", { files: files.length, contextFiles: contextFiles.length, characters });
const results = await tsModule.analyze({
  projectId: "probe",
  files,
  contextFiles,
  changedFiles: files.map((file) => file.path),
  changedContextFiles: contextFiles.map((file) => file.path),
  firstIndex: true,
});
const list = Array.isArray(results) ? results : (results.files ?? []);
const reasons = new Map();
for (const { result } of list)
  if (result.status === "failed") {
    const key = (result.diagnostics[0]?.message ?? "").slice(0, 160);
    reasons.set(key, (reasons.get(key) ?? 0) + 1);
  }
log("finished", {
  results: list.length,
  failed: [...reasons.values()].reduce((a, b) => a + b, 0),
  reasons: Object.fromEntries([...reasons].sort((a, b) => b[1] - a[1]).slice(0, 10)),
  ...counters(),
});
