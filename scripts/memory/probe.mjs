// SPDX-License-Identifier: MIT
// C-40: what a cold index holds in memory, phase by phase. Runs one cold
// index of <root> into <graph.sqlite> with the options `graph index` uses
// and records, after a full garbage collection, the live heap and RSS at
// every phase boundary: each module's analysis input, its returned results
// (with their count and serialized size), every 2,000 file writes, and
// before and after each resolution write. Needs --expose-gc. Counts and
// sizes are deterministic; heap figures are as V8 reports them.
// M0: a cold pass, then a warm pass over the same store (after appending a
// newline to <root>/<path> with --edit <path>); each sample's point names
// its pass, and the samples are printed as a table when both are done.
//   node --expose-gc [--max-old-space-size=N] scripts/memory/probe.mjs <dist> <root> <graph.sqlite> <out.json> [--edit <path>]
import "../isolated-home.mjs";
import { appendFileSync, writeFileSync } from "node:fs";
import { writeHeapSnapshot } from "node:v8";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, root, graph, out] = process.argv.slice(2);
if (!out || typeof globalThis.gc !== "function")
  throw Error(
    "usage: node --expose-gc probe.mjs <dist> <root> <graph.sqlite> <out.json>",
  );
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const graphStore = await load("graph/store.js");
const {
  discoverLanguages,
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
  storeHooks,
} = await load("graph/index.js");
const started = performance.now();
const samples = [];
const mib = (bytes) => Math.round(bytes / 1048576);
// --snapshot <point>: a heap snapshot (beside <out>) at the first sample
// whose point contains that text, to see what is retained there.
const snapshotAt = process.argv.indexOf("--snapshot");
const snapshotPoint = snapshotAt < 0 ? undefined : process.argv[snapshotAt + 1];
let snapshotTaken = false;
const editAt = process.argv.indexOf("--edit");
const edit = editAt < 0 ? undefined : process.argv[editAt + 1];
let pass = "cold";
function sample(stage, extra = {}) {
  const point = `${pass} ${stage}`;
  globalThis.gc();
  if (snapshotPoint && !snapshotTaken && point.includes(snapshotPoint)) {
    snapshotTaken = true;
    writeHeapSnapshot(`${out}.heapsnapshot`);
  }
  const memory = process.memoryUsage();
  samples.push({
    point,
    seconds: Math.round((performance.now() - started) / 1000),
    heapUsedMiB: mib(memory.heapUsed),
    externalMiB: mib(memory.external + memory.arrayBuffers),
    rssMiB: mib(memory.rss),
    ...extra,
  });
  writeFileSync(out, JSON.stringify({ samples }, null, 1));
}
const registry = await discoverLanguages();
const modules = registry.modules.map((module) => ({
  ...module,
  ...(module.analyze
    ? {
        async analyze(context) {
          sample(`${module.id} analyze input`, { files: context.files.length });
          const output = await module.analyze(context);
          const results = "resolutionFiles" in output ? output.files : output;
          let bytes = 0;
          let links = 0;
          let symbols = 0;
          for (const item of results) {
            bytes += JSON.stringify(item.result).length;
            links += item.result.links?.length ?? 0;
            symbols += item.result.symbols?.length ?? 0;
          }
          sample(`${module.id} analyze returned`, {
            results: results.length,
            resultJsonMiB: mib(bytes),
            links,
            symbols,
          });
          return output;
        },
      }
    : {}),
  ...(module.resolve
    ? {
        async resolve(context) {
          sample(`${module.id} resolve input`, {
            files: context.files.length,
            symbols: context.symbols.length,
            links: context.links.length,
          });
          const result = await module.resolve(context);
          sample(`${module.id} resolve returned`, {
            resolutions: result.resolutions.length,
            added: result.links.length,
          });
          return result;
        },
      }
    : {}),
}));
const proto = storeHooks;
let writes = 0;
const replaceFile = proto.replaceFile;
proto.replaceFile = function (...args) {
  const result = replaceFile(...args);
  if (++writes % 2000 === 0) sample("file writes", { writes });
  return result;
};
const replaceAnalysis = proto.replaceAnalysis;
proto.replaceAnalysis = function (store, module, ...rest) {
  sample(`${module} resolution write begins`);
  const result = replaceAnalysis(store, module, ...rest);
  sample(`${module} resolution write ended`);
  return result;
};
const store = openSqliteGraphStore(graph, "c40-probe");
try {
  for (pass of ["cold", "warm"]) {
    if (pass === "warm" && edit) appendFileSync(resolve(root, edit), "\n");
    writes = 0;
    sample("start");
    const report = await indexProject(
      root,
      new LanguageRegistry(modules),
      graphStore.graphStorage(store),
      {
        excludeDirectories: [".pymtheg"],
        signal: new AbortController().signal,
      },
    );
    sample("indexed", {
      symbols: report.symbols,
      links: report.links,
      failed: report.failedCount,
    });
  }
} finally {
  graphStore.close(store);
}
for (const { point, heapUsedMiB, externalMiB, rssMiB } of samples)
  console.log(
    `${point.padEnd(48)} heap ${String(heapUsedMiB).padStart(6)} MiB  external ${String(externalMiB).padStart(5)} MiB  rss ${String(rssMiB).padStart(6)} MiB`,
  );
writeFileSync(
  out,
  JSON.stringify(
    { samples, maxRssMiB: mib(process.resourceUsage().maxRSS * 1024) },
    null,
    1,
  ),
);
